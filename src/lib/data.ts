import "server-only";
import { clientInsights, staffAlerts } from "./alerts";
import { demoPlantViews, DEMO_PLANTS } from "./demo";
import { env, isDemoMode } from "./env";
import { expectedKw, performanceRatio, plantStatus, savingsPhp } from "./metrics";
import { supabaseServer } from "./supabase/server";
import { addDays, manilaDate, manilaHour, manilaMidnightUtc } from "./time";
import type { DashboardData, DayPoint, PlantView, SeriesPoint } from "./view";

/**
 * Loads everything the dashboard shows for the current viewer.
 * `selectedId` gets its full day curve and 30-day history; other plants only
 * carry the summary numbers, so the page stays small with hundreds of plants.
 */
export async function getDashboardData(opts: { selectedId?: string; demoAs?: string }): Promise<DashboardData> {
  const now = new Date();
  if (isDemoMode()) return demoData(now, opts.demoAs);
  return liveData(now, opts.selectedId);
}

function demoData(now: Date, demoAs?: string): DashboardData {
  const all = demoPlantViews(now, env.importRate, env.exportRate);
  const asClient = demoAs && DEMO_PLANTS.some((p) => p.clientId === demoAs) ? demoAs : undefined;
  const plants = asClient ? all.filter((p) => p.clientId === asClient) : all;
  return {
    mode: "demo",
    viewer: { name: asClient ? plants[0].clientName : "SoLight team", isStaff: !asClient, clientIds: asClient ? [asClient] : [] },
    generatedAt: now.toISOString(),
    nowHour: manilaHour(now),
    plants,
    alerts: asClient ? clientInsights(plants) : staffAlerts(plants),
  };
}

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function liveData(now: Date, selectedId?: string): Promise<DashboardData> {
  const sb = await supabaseServer();
  const { data: claims } = await sb.auth.getClaims();
  const userId = claims?.claims?.sub as string | undefined;
  const email = (claims?.claims?.email as string | undefined) ?? "";
  const today = manilaDate(now);
  const nowHour = manilaHour(now);
  const isDay = nowHour >= 5.5 && nowHour <= 18.5;

  const [{ data: mem }, { data: plantsRows }, { data: settings }] = await Promise.all([
    sb.from("memberships").select("role, client_id").eq("user_id", userId ?? ""),
    sb.from("plants").select("*, clients(name)").eq("active", true).order("name"),
    sb.from("settings").select("value").eq("key", "tariff").maybeSingle(),
  ]);
  const isStaff = (mem ?? []).some((m: Row) => String(m.role).startsWith("staff"));
  const clientIds = (mem ?? []).map((m: Row) => m.client_id).filter(Boolean);
  const tariff = (settings?.value ?? {}) as Row;
  const plants = (plantsRows ?? []) as Row[];
  const ids = plants.map((p) => p.id);
  const sel = selectedId && ids.includes(selectedId) ? selectedId : undefined;

  const [latest, daily, alarms, weather, lifetime, series, history] = await Promise.all([
    ids.length ? sb.from("plant_latest").select("*").in("plant_id", ids) : { data: [] },
    ids.length ? sb.from("energy_daily").select("*").in("plant_id", ids).eq("day", today) : { data: [] },
    ids.length ? sb.from("alarms").select("plant_id, severity").in("plant_id", ids).is("cleared_at", null) : { data: [] },
    ids.length ? sb.from("weather_now").select("*").in("plant_id", ids) : { data: [] },
    ids.length ? sb.from("plant_lifetime").select("*").in("plant_id", ids) : { data: [] },
    sel
      ? sb.from("readings").select("ts, pv_kw, load_kw, grid_kw, irradiance").eq("plant_id", sel)
          .gte("ts", manilaMidnightUtc(today).toISOString()).order("ts").limit(400)
      : { data: [] },
    sel
      ? sb.from("energy_daily").select("day, pv_kwh").eq("plant_id", sel).gte("day", addDays(today, -29)).order("day")
      : { data: [] },
  ]);

  const by = <T extends Row>(rows: T[] | null | undefined) => new Map((rows ?? []).map((r) => [r.plant_id as string, r]));
  const latestBy = by(latest.data as Row[]);
  const dailyBy = by(daily.data as Row[]);
  const weatherBy = by(weather.data as Row[]);
  const lifeBy = by(lifetime.data as Row[]);

  const views: PlantView[] = plants.map((p) => {
    const kwp = Number(p.capacity_kwp);
    const importRate = Number(p.import_rate_php ?? tariff.import_rate_php ?? env.importRate);
    const exportRate = Number(p.export_rate_php ?? tariff.export_rate_php ?? env.exportRate);
    const l = latestBy.get(p.id);
    const d = dailyBy.get(p.id);
    const w = weatherBy.get(p.id);
    const life = lifeBy.get(p.id);
    const split = {
      pvKwh: Number(d?.pv_kwh ?? 0),
      loadKwh: Number(d?.load_kwh ?? 0),
      importKwh: Number(d?.import_kwh ?? 0),
      exportKwh: Number(d?.export_kwh ?? 0),
      chargeKwh: Number(d?.charge_kwh ?? 0),
      dischargeKwh: Number(d?.discharge_kwh ?? 0),
    };
    const poa = Number(d?.poa_kwh_m2 ?? 0);
    const pr = performanceRatio(split.pvKwh, kwp, poa);
    const open = (alarms.data ?? []).filter((a: Row) => a.plant_id === p.id);
    const minutesSince = l ? (now.getTime() - new Date(l.fetched_at).getTime()) / 60000 : null;
    const status = plantStatus({
      online: !!l && (minutesSince ?? 999) < 60,
      activeCriticalAlarms: open.filter((a: Row) => a.severity === "critical").length,
      activeWarningAlarms: open.filter((a: Row) => a.severity === "warning").length,
      pr,
      minutesSinceData: minutesSince,
      isDaytime: isDay,
    });

    let s: SeriesPoint[] = [];
    let days: DayPoint[] = [];
    if (p.id === sel) {
      s = ((series.data ?? []) as Row[]).map((r) => {
        const t = (new Date(r.ts).getTime() - manilaMidnightUtc(today).getTime()) / 3_600_000;
        return { t, pvKw: r.pv_kw, loadKw: r.load_kw, gridKw: r.grid_kw, irradiance: r.irradiance ?? 0, expectedKw: expectedKw(kwp, r.irradiance ?? 0), measured: true };
      });
      days = ((history.data ?? []) as Row[]).map((r) => ({ date: r.day, pvKwh: Number(r.pv_kwh ?? 0), yieldPerKwp: Number(r.pv_kwh ?? 0) / kwp, today: r.day === today }));
    }
    const months = p.install_date ? Math.max(1, Math.round((now.getTime() - new Date(p.install_date).getTime()) / (30.4 * 86_400_000))) : null;
    const cloud = w?.cloud_pct ?? null;
    return {
      id: p.id,
      name: p.name,
      place: p.place ?? "",
      clientId: p.client_id ?? "",
      clientName: p.clients?.name ?? "Unassigned",
      brand: "solis",
      kwp,
      batteryKwh: p.battery_kwh ? Number(p.battery_kwh) : null,
      inverterCount: 0,
      pricephp: p.system_price_php ? Number(p.system_price_php) : null,
      installDate: p.install_date,
      importRate,
      exportRate,
      status,
      updatedAt: l?.fetched_at ?? null,
      now: { pvKw: Number(l?.pv_kw ?? 0), loadKw: l?.load_kw ?? null, gridKw: l?.grid_kw ?? null, batterySoc: l?.battery_soc ?? null },
      today: { ...split, expectedKwh: (kwp * poa * 0.8), poaKwhM2: poa, pr, savingsPhp: savingsPhp(split, importRate, exportRate) },
      weather: w
        ? { sky: !isDay ? "Night" : cloud > 60 ? "Overcast" : cloud > 35 ? "Partly cloudy" : "Mostly sunny", tempC: w.temp_c, cloudPct: cloud, irradiance: w.gti_wm2 }
        : null,
      series: s,
      days30: days,
      lifetime: life && months ? { months, pvKwh: Number(life.pv_kwh ?? 0), savingsPhp: Number(life.savings_php ?? 0) } : null,
    };
  });

  return {
    mode: "live",
    viewer: { name: email, isStaff, clientIds },
    generatedAt: now.toISOString(),
    nowHour,
    plants: views,
    alerts: isStaff ? staffAlerts(views) : clientInsights(views),
  };
}
