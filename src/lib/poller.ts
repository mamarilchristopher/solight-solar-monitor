import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdapter } from "./adapters";
import type { AlarmInfo, Brand, BrandAdapter, PlantSnapshot } from "./adapters/types";
import { performanceRatio, savingsPhp } from "./metrics";
import { addDays, isNight, manilaDate, manilaHour, manilaMidnightUtc } from "./time";
import { dailyPoaKwhM2, fetchWeather, irradianceAt, type WeatherHour } from "./weather";

/**
 * One poll of every enabled brand account. Runs from the Vercel cron every 5 minutes.
 *
 * Day (5 AM to 7 PM Manila): plant list, live snapshots, today's totals, weather, alarms.
 * Night: alarms only, at most every 15 minutes. Completed days are marked final.
 * Browsers never call a brand API; pages read only what this writes.
 */

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface PollResult {
  account: string;
  mode: "day" | "night" | "skipped";
  plants: number;
  readings: number;
  alarms: number;
  weatherFetched: number;
  apiCalls?: number;
  error?: string;
}

/** Only brand secret variables may be read, never e.g. the Supabase service key. */
export function secretFor(name: string | null | undefined, env: Record<string, string | undefined>): string | undefined {
  if (!name) return undefined;
  if (!/^(SOLIS|HUAWEI|GROWATT|SUNGROW|DEYE)_[A-Z0-9_]*SECRET$/.test(name)) throw new Error(`Secret env var name "${name}" is not allowed`);
  return env[name];
}

const WEATHER_TTL_MS = 60 * 60 * 1000;
const NIGHT_INTERVAL_MS = 15 * 60 * 1000;

export async function pollAll(db: SupabaseClient, now = new Date(), env: Record<string, string | undefined> = process.env): Promise<PollResult[]> {
  const { data: accounts, error } = await db.from("brand_accounts").select("*").eq("enabled", true);
  if (error) throw error;
  const { data: tariffRow } = await db.from("settings").select("value").eq("key", "tariff").maybeSingle();
  const tariff = (tariffRow?.value ?? {}) as Row;

  const results: PollResult[] = [];
  // Accounts run one after another so the whole fleet shares one ~1 req/s budget per brand.
  for (const acc of (accounts ?? []) as Row[]) {
    const res: PollResult = { account: acc.label, mode: isNight(now) ? "night" : "day", plants: 0, readings: 0, alarms: 0, weatherFetched: 0 };
    try {
      if (res.mode === "night" && acc.last_polled_at && now.getTime() - new Date(acc.last_polled_at).getTime() < NIGHT_INTERVAL_MS) {
        res.mode = "skipped";
        results.push(res);
        continue;
      }
      const adapter = createAdapter({
        accountId: acc.id,
        brand: acc.brand as Brand,
        apiUrl: acc.api_url ?? undefined,
        keyId: acc.key_id ?? undefined,
        keySecret: secretFor(acc.secret_env, env),
      });
      await pollAccount(db, adapter, acc, tariff, now, res);
      res.apiCalls = (adapter as { client?: { calls?: number } }).client?.calls;
      await db.from("brand_accounts").update({ last_polled_at: now.toISOString(), last_error: null }).eq("id", acc.id);
    } catch (e) {
      res.error = e instanceof Error ? e.message : String(e);
      await db.from("brand_accounts").update({ last_error: res.error.slice(0, 500) }).eq("id", acc.id);
    }
    results.push(res);
  }

  // Close out yesterday and earlier: completed days are final and never re-fetched.
  await db.from("energy_daily").update({ final: true }).lt("day", manilaDate(now)).eq("final", false);
  // Once a night (the 1:00 AM run), fold 5-minute readings older than 90 days into hourly averages.
  const h = manilaHour(now);
  if (h >= 1 && h < 1 + 5 / 60) await db.rpc("rollup_old_readings");
  return results;
}

async function pollAccount(db: SupabaseClient, adapter: BrandAdapter, acc: Row, tariff: Row, now: Date, res: PollResult) {
  const today = manilaDate(now);

  if (res.mode === "day") {
    // New plants on the brand account appear automatically (unassigned until staff link them to a client).
    const found = await adapter.listPlants();
    if (found.length) {
      await db.from("plants").upsert(
        found.map((p) => ({
          brand_account_id: acc.id,
          brand_plant_id: p.brandPlantId,
          name: p.name,
          place: p.address ?? null,
          capacity_kwp: p.capacityKwp > 0 ? p.capacityKwp : 1,
          battery_kwh: p.batteryKwh ?? null,
          latitude: p.latitude ?? null,
          longitude: p.longitude ?? null,
        })),
        { onConflict: "brand_account_id,brand_plant_id", ignoreDuplicates: true },
      );
    }
  }

  const { data: plantRows } = await db.from("plants").select("*").eq("brand_account_id", acc.id).eq("active", true);
  const plants = new Map(((plantRows ?? []) as Row[]).map((p) => [String(p.brand_plant_id), p]));
  res.plants = plants.size;

  if (res.mode === "day") {
    const weather = await refreshWeather(db, [...plants.values()], now, res);
    const snaps = await adapter.getSnapshots();
    await writeSnapshots(db, snaps, plants, weather, tariff, today, now, res);
  }

  const alarms = await adapter.listAlarms(res.mode === "day" ? 24 : 2);
  await writeAlarms(db, alarms, plants, now, res);
}

/** Fetches Open-Meteo for plants whose cache is older than 1 hour; returns today's hours per plant id. */
async function refreshWeather(db: SupabaseClient, plants: Row[], now: Date, res: PollResult): Promise<Map<string, WeatherHour[]>> {
  const ids = plants.map((p) => p.id);
  const dayStart = manilaMidnightUtc(manilaDate(now));
  const out = new Map<string, WeatherHour[]>();
  if (!ids.length) return out;

  const { data: cached } = await db
    .from("weather_hourly")
    .select("plant_id, ts, temp_c, cloud_pct, gti_wm2, rain_mm, weather_code, fetched_at")
    .in("plant_id", ids)
    .gte("ts", dayStart.toISOString())
    .lt("ts", new Date(dayStart.getTime() + 2 * 86_400_000).toISOString());
  const fresh = new Map<string, number>();
  for (const r of (cached ?? []) as Row[]) {
    const list = out.get(r.plant_id) ?? [];
    list.push({ ts: new Date(r.ts).toISOString(), tempC: r.temp_c, cloudPct: r.cloud_pct, gtiWm2: r.gti_wm2, rainMm: r.rain_mm, code: r.weather_code });
    out.set(r.plant_id, list);
    fresh.set(r.plant_id, Math.max(fresh.get(r.plant_id) ?? 0, new Date(r.fetched_at).getTime()));
  }

  for (const p of plants) {
    if (p.latitude == null || p.longitude == null) continue;
    if (now.getTime() - (fresh.get(p.id) ?? 0) < WEATHER_TTL_MS) continue;
    try {
      const hours = await fetchWeather(p.latitude, p.longitude, Number(p.tilt_deg ?? 10), Number(p.azimuth_deg ?? 0));
      res.weatherFetched++;
      out.set(p.id, hours);
      await db.from("weather_hourly").upsert(
        hours.map((h) => ({ plant_id: p.id, ts: h.ts, temp_c: h.tempC, cloud_pct: h.cloudPct, gti_wm2: h.gtiWm2, rain_mm: h.rainMm, weather_code: h.code, fetched_at: now.toISOString() })),
        { onConflict: "plant_id,ts" },
      );
    } catch {
      // Weather is nice to have; a failed fetch keeps the cached hours.
    }
  }
  return out;
}

/** Five-minute bucket so repeated polls of the same Solis update don't create duplicate rows. */
export function bucket5(iso: string): string {
  const t = new Date(iso).getTime();
  return new Date(Math.floor(t / 300_000) * 300_000).toISOString();
}

export function dailyRow(plant: Row, s: PlantSnapshot, hours: WeatherHour[], tariff: Row, now: Date, fallback = { importRate: 13, exportRate: 6.5 }) {
  const kwp = Number(plant.capacity_kwp);
  const day = s.today.date;
  const poa = dailyPoaKwhM2(hours, manilaMidnightUtc(day), now);
  const split = {
    pvKwh: s.today.pvKwh ?? 0,
    loadKwh: s.today.loadKwh ?? 0,
    importKwh: s.today.importKwh ?? 0,
    exportKwh: s.today.exportKwh ?? 0,
    chargeKwh: s.today.chargeKwh ?? 0,
    dischargeKwh: s.today.dischargeKwh ?? 0,
  };
  const importRate = Number(plant.import_rate_php ?? tariff.import_rate_php ?? fallback.importRate);
  const exportRate = Number(plant.export_rate_php ?? tariff.export_rate_php ?? fallback.exportRate);
  const rain = hours.filter((h) => manilaDate(new Date(new Date(h.ts).getTime() - 1)) === day && new Date(h.ts) <= now).reduce((a, h) => a + (h.rainMm ?? 0), 0);
  return {
    plant_id: plant.id,
    day,
    pv_kwh: s.today.pvKwh,
    load_kwh: s.today.loadKwh,
    import_kwh: s.today.importKwh,
    export_kwh: s.today.exportKwh,
    charge_kwh: s.today.chargeKwh,
    discharge_kwh: s.today.dischargeKwh,
    poa_kwh_m2: hours.length ? poa : null,
    pr: performanceRatio(split.pvKwh, kwp, poa),
    savings_php: savingsPhp(split, importRate, exportRate),
    rain_mm: hours.length ? rain : null,
    final: false,
    fetched_at: now.toISOString(),
  };
}

async function writeSnapshots(db: SupabaseClient, snaps: PlantSnapshot[], plants: Map<string, Row>, weather: Map<string, WeatherHour[]>, tariff: Row, today: string, now: Date, res: PollResult) {
  const readings: Row[] = [];
  const daily: Row[] = [];
  for (const s of snaps) {
    const p = plants.get(s.brandPlantId);
    if (!p) continue;
    const hours = weather.get(p.id) ?? [];
    readings.push({
      plant_id: p.id,
      ts: bucket5(s.measuredAt),
      pv_kw: s.pvKw,
      load_kw: s.loadKw,
      grid_kw: s.gridKw,
      battery_kw: s.batteryKw,
      battery_soc: s.batterySoc,
      irradiance: irradianceAt(hours, new Date(s.measuredAt)),
      fetched_at: now.toISOString(),
    });
    // Only write today's row; a stale snapshot from yesterday must not reopen a final day.
    if (s.today.date === today) daily.push(dailyRow(p, s, hours, tariff, now));
  }
  if (readings.length) {
    const { error } = await db.from("readings").upsert(readings, { onConflict: "plant_id,ts" });
    if (error) throw error;
  }
  if (daily.length) {
    const { error } = await db.from("energy_daily").upsert(daily, { onConflict: "plant_id,day" });
    if (error) throw error;
  }
  res.readings = readings.length;
}

async function writeAlarms(db: SupabaseClient, alarms: AlarmInfo[], plants: Map<string, Row>, now: Date, res: PollResult) {
  const rows = alarms
    .filter((a) => plants.has(a.brandPlantId))
    .map((a) => ({
      plant_id: plants.get(a.brandPlantId)!.id,
      brand_alarm_id: a.brandAlarmId,
      device_serial: a.deviceSerial ?? null,
      code: a.code ?? null,
      message: a.message,
      severity: a.severity,
      started_at: a.startedAt,
      cleared_at: a.clearedAt ?? null,
    }));
  if (rows.length) {
    const { error } = await db.from("alarms").upsert(rows, { onConflict: "plant_id,brand_alarm_id" });
    if (error) throw error;
  }
  // Alarms still open in our table but no longer reported by the brand are cleared.
  const ids = [...plants.values()].map((p) => p.id);
  if (ids.length) {
    const reported = new Set(rows.filter((r) => !r.cleared_at).map((r) => `${r.plant_id}|${r.brand_alarm_id}`));
    const { data: open } = await db.from("alarms").select("id, plant_id, brand_alarm_id").in("plant_id", ids).is("cleared_at", null);
    const gone = ((open ?? []) as Row[]).filter((a) => !reported.has(`${a.plant_id}|${a.brand_alarm_id}`)).map((a) => a.id);
    if (gone.length) await db.from("alarms").update({ cleared_at: now.toISOString() }).in("id", gone);
  }
  res.alarms = rows.length;
}

/** Back-fills completed days from the brand's monthly history (used when a plant is first linked). */
export async function backfillHistory(db: SupabaseClient, adapter: BrandAdapter, plant: Row, days = 30, now = new Date()) {
  const to = addDays(manilaDate(now), -1);
  const from = addDays(to, -(days - 1));
  const hist = await adapter.getDailyHistory(String(plant.brand_plant_id), from, to);
  if (!hist.length) return 0;
  await db.from("energy_daily").upsert(
    hist.map((d) => ({
      plant_id: plant.id, day: d.date, pv_kwh: d.pvKwh, load_kwh: d.loadKwh, import_kwh: d.importKwh,
      export_kwh: d.exportKwh, charge_kwh: d.chargeKwh, discharge_kwh: d.dischargeKwh, final: true,
    })),
    { onConflict: "plant_id,day", ignoreDuplicates: true },
  );
  return hist.length;
}
