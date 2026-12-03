import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdapter } from "./adapters";
import type { AlarmInfo, Brand, BrandAdapter, DailyEnergy, PlantSnapshot } from "./adapters/types";
import { performanceRatio, savingsPhp } from "./metrics";
import { addDays, isNight, manilaDate, manilaMidnightUtc } from "./time";
import { dailyPoaKwhM2, fetchWeather, irradianceAt, type WeatherHour } from "./weather";

/**
 * One poll of every enabled brand account. Runs from the Vercel cron every 5 minutes.
 *
 * Day (5 AM to 7 PM Manila): plant list, live snapshots, today's totals, alarms, then weather.
 * Night: the same snapshots and alarms every 15 minutes (load, grid and battery keep
 * moving after sunset), no plant list or weather.
 * A finished day is closed once, after midnight, from the brand's own daily totals.
 * Each account is locked while it polls, and the whole run stops starting new work
 * after a time budget, so slow runs never overlap or double the request rate.
 * Browsers never call a brand API; pages read only what this writes.
 */

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface PollResult {
  account: string;
  mode: "day" | "night" | "skipped" | "locked";
  plants: number;
  readings: number;
  alarms: number;
  daysClosed: number;
  weatherFetched: number;
  skippedPlants: number;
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
/** Stop starting new work after this, well inside the function's 300 s limit. */
const BUDGET_MS = 240 * 1000;
/** A lock older than this belongs to a run that died; it may be taken over. */
const LOCK_STALE_MS = 6 * 60 * 1000;
/** Alarms are fetched for this window; only open alarms that began inside it can be auto-cleared. */
const ALARM_WINDOW_HOURS = 48;

export async function pollAll(db: SupabaseClient, now = new Date(), env: Record<string, string | undefined> = process.env): Promise<PollResult[]> {
  const deadline = Date.now() + BUDGET_MS;
  const { data: accounts, error } = await db.from("brand_accounts").select("*").eq("enabled", true);
  if (error) throw error;
  const { data: tariffRow } = await db.from("settings").select("value").eq("key", "tariff").maybeSingle();
  const tariff = (tariffRow?.value ?? {}) as Row;

  const results: PollResult[] = [];
  // Accounts run one after another so the whole fleet shares one ~1 req/s budget per brand.
  for (const acc of (accounts ?? []) as Row[]) {
    const res: PollResult = { account: acc.label, mode: isNight(now) ? "night" : "day", plants: 0, readings: 0, alarms: 0, daysClosed: 0, weatherFetched: 0, skippedPlants: 0 };
    results.push(res);
    if (res.mode === "night" && acc.last_polled_at && now.getTime() - new Date(acc.last_polled_at).getTime() < NIGHT_INTERVAL_MS - 30_000) {
      res.mode = "skipped";
      continue;
    }
    if (Date.now() > deadline || !(await claimLock(db, acc.id, now))) {
      res.mode = "locked";
      continue;
    }
    try {
      const adapter = createAdapter({
        accountId: acc.id,
        brand: acc.brand as Brand,
        apiUrl: acc.api_url ?? undefined,
        keyId: acc.key_id ?? undefined,
        keySecret: secretFor(acc.secret_env, env),
      });
      await pollAccount(db, adapter, acc, tariff, now, deadline, res);
      res.apiCalls = (adapter as { client?: { calls?: number } }).client?.calls;
      await db.from("brand_accounts").update({ last_polled_at: now.toISOString(), last_error: null, poll_started_at: null }).eq("id", acc.id);
    } catch (e) {
      res.error = e instanceof Error ? e.message : String(e);
      await db.from("brand_accounts").update({ last_error: res.error.slice(0, 500), poll_started_at: null }).eq("id", acc.id);
    }
  }
  return results;
}

/** Takes the account's poll lock unless another run holds a fresh one. */
async function claimLock(db: SupabaseClient, accountId: string, now: Date): Promise<boolean> {
  const stale = new Date(now.getTime() - LOCK_STALE_MS).toISOString();
  const { data, error } = await db
    .from("brand_accounts")
    .update({ poll_started_at: now.toISOString() })
    .eq("id", accountId)
    .or(`poll_started_at.is.null,poll_started_at.lt.${stale}`)
    .select("id");
  if (error) throw error;
  return (data ?? []).length > 0;
}

async function pollAccount(db: SupabaseClient, adapter: BrandAdapter, acc: Row, tariff: Row, now: Date, deadline: number, res: PollResult) {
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
  const plantList = (plantRows ?? []) as Row[];
  const plants = new Map(plantList.map((p) => [String(p.brand_plant_id), p]));
  res.plants = plants.size;

  // Live data first: it is what people look at. Weather comes from the cache here.
  const weather = await cachedWeather(db, plantList, now);
  const snaps = await adapter.getSnapshots({ deadline, onError: () => void res.skippedPlants++ });
  await writeSnapshots(db, snaps, plants, weather.hours, tariff, today, now, res);

  const alarms = await adapter.listAlarms(ALARM_WINDOW_HOURS);
  await writeAlarms(db, alarms, plants, now, res);

  await closeFinishedDays(db, adapter, plantList, tariff, today, deadline, res, now);

  if (res.mode === "day" && Date.now() < deadline) await refreshWeather(db, plantList, weather.fetchedAt, now, deadline, res);
}

/** Today's and tomorrow's cached weather hours per plant, plus when each plant's cache was filled. */
async function cachedWeather(db: SupabaseClient, plants: Row[], now: Date) {
  const hours = new Map<string, WeatherHour[]>();
  const fetchedAt = new Map<string, number>();
  const ids = plants.map((p) => p.id);
  if (!ids.length) return { hours, fetchedAt };
  const dayStart = manilaMidnightUtc(manilaDate(now));
  const { data: cached } = await db
    .from("weather_hourly")
    .select("plant_id, ts, temp_c, cloud_pct, gti_wm2, rain_mm, weather_code, fetched_at")
    .in("plant_id", ids)
    .gte("ts", dayStart.toISOString())
    .lt("ts", new Date(dayStart.getTime() + 2 * 86_400_000).toISOString());
  for (const r of (cached ?? []) as Row[]) {
    const list = hours.get(r.plant_id) ?? [];
    list.push({ ts: new Date(r.ts).toISOString(), tempC: r.temp_c, cloudPct: r.cloud_pct, gtiWm2: r.gti_wm2, rainMm: r.rain_mm, code: r.weather_code });
    hours.set(r.plant_id, list);
    fetchedAt.set(r.plant_id, Math.max(fetchedAt.get(r.plant_id) ?? 0, new Date(r.fetched_at).getTime()));
  }
  return { hours, fetchedAt };
}

/** Plants at about the same spot with the same panel angle share one weather call (~1 km grid). */
export function weatherKey(p: Row): string | null {
  if (p.latitude == null || p.longitude == null) return null;
  return [Number(p.latitude).toFixed(2), Number(p.longitude).toFixed(2), Number(p.tilt_deg ?? 10), Number(p.azimuth_deg ?? 0)].join("|");
}

/** Refreshes Open-Meteo for plants whose cache is older than 1 hour, one call per location. */
async function refreshWeather(db: SupabaseClient, plants: Row[], fetchedAt: Map<string, number>, now: Date, deadline: number, res: PollResult) {
  const groups = new Map<string, Row[]>();
  for (const p of plants) {
    const k = weatherKey(p);
    if (!k || now.getTime() - (fetchedAt.get(p.id) ?? 0) < WEATHER_TTL_MS) continue;
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  for (const group of groups.values()) {
    if (Date.now() > deadline) break;
    const p = group[0];
    try {
      const hours = await fetchWeather(p.latitude, p.longitude, Number(p.tilt_deg ?? 10), Number(p.azimuth_deg ?? 0));
      res.weatherFetched++;
      await db.from("weather_hourly").upsert(
        group.flatMap((g) => hours.map((h) => ({ plant_id: g.id, ts: h.ts, temp_c: h.tempC, cloud_pct: h.cloudPct, gti_wm2: h.gtiWm2, rain_mm: h.rainMm, weather_code: h.code, fetched_at: now.toISOString() }))),
        { onConflict: "plant_id,ts" },
      );
    } catch {
      // Weather is nice to have; a failed fetch keeps the cached hours.
    }
  }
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
  // An open alarm that began inside the fetched window but is no longer reported has cleared.
  // Older open alarms are left alone: the brand may filter by start time, so absence proves nothing.
  const ids = [...plants.values()].map((p) => p.id);
  if (ids.length) {
    const windowStart = new Date(now.getTime() - ALARM_WINDOW_HOURS * 3_600_000).toISOString();
    const reported = new Set(rows.filter((r) => !r.cleared_at).map((r) => `${r.plant_id}|${r.brand_alarm_id}`));
    const { data: open } = await db
      .from("alarms")
      .select("id, plant_id, brand_alarm_id")
      .in("plant_id", ids)
      .is("cleared_at", null)
      .gte("started_at", windowStart);
    const gone = ((open ?? []) as Row[]).filter((a) => !reported.has(`${a.plant_id}|${a.brand_alarm_id}`)).map((a) => a.id);
    if (gone.length) await db.from("alarms").update({ cleared_at: now.toISOString() }).in("id", gone);
  }
  res.alarms = rows.length;
}

/**
 * Closes finished days. The last snapshot of a day can be up to 15 minutes before
 * midnight, so the brand's own daily totals (Solis stationMonth: 1 call per plant
 * per month) replace them, then the day is marked final and never fetched again.
 */
async function closeFinishedDays(db: SupabaseClient, adapter: BrandAdapter, plants: Row[], tariff: Row, today: string, deadline: number, res: PollResult, now = new Date()) {
  const ids = plants.map((p) => p.id);
  if (!ids.length) return;
  const { data: open } = await db.from("energy_daily").select("*").in("plant_id", ids).lt("day", today).eq("final", false).order("day").limit(500);
  const byPlant = new Map<string, Row[]>();
  for (const r of (open ?? []) as Row[]) {
    if (recentlyTried(r, now)) continue;
    byPlant.set(r.plant_id, [...(byPlant.get(r.plant_id) ?? []), r]);
  }

  for (const p of plants) {
    const rows = byPlant.get(p.id);
    if (!rows?.length) continue;
    if (Date.now() > deadline) break;
    let brand: DailyEnergy[] = [];
    try {
      brand = await adapter.getDailyHistory(String(p.brand_plant_id), rows[0].day, rows.at(-1)!.day);
    } catch {
      // Try again next poll; days older than 3 days are closed with what we have.
    }
    const byDay = new Map(brand.map((d) => [d.date, d]));
    const updates = rows
      .map((r) => {
        const d = byDay.get(r.day);
        if (!d && r.day >= addDays(today, -3)) return null;
        return closeDayRow(p, r, d, tariff);
      })
      .filter(Boolean) as Row[];
    if (updates.length) {
      const { error } = await db.from("energy_daily").upsert(updates, { onConflict: "plant_id,day" });
      if (error) throw error;
      res.daysClosed += updates.length;
    }
    // Days still open get their attempt time recorded, so the next try is an hour away.
    const pending = rows.filter((r) => !updates.some((u) => u.day === r.day)).map((r) => r.day);
    if (pending.length) await db.from("energy_daily").update({ fetched_at: now.toISOString() }).eq("plant_id", p.id).in("day", pending);
  }
}

/** True if a closing attempt for this past day already happened within the last hour. */
export function recentlyTried(r: Row, now: Date): boolean {
  const dayEnd = manilaMidnightUtc(addDays(r.day, 1)).getTime();
  const at = new Date(r.fetched_at).getTime();
  return at >= dayEnd && now.getTime() - at < 60 * 60 * 1000;
}

/** Merges the brand's daily totals over our last snapshot (brand values win where present). */
export function closeDayRow(plant: Row, r: Row, d: DailyEnergy | undefined, tariff: Row, fallback = { importRate: 13, exportRate: 6.5 }): Row {
  const pick = (ours: unknown, theirs: number | null | undefined) => (theirs ?? ours ?? null) as number | null;
  const merged = {
    pv_kwh: pick(r.pv_kwh, d?.pvKwh),
    load_kwh: pick(r.load_kwh, d?.loadKwh),
    import_kwh: pick(r.import_kwh, d?.importKwh),
    export_kwh: pick(r.export_kwh, d?.exportKwh),
    charge_kwh: pick(r.charge_kwh, d?.chargeKwh),
    discharge_kwh: pick(r.discharge_kwh, d?.dischargeKwh),
  };
  const split = {
    pvKwh: merged.pv_kwh ?? 0, loadKwh: merged.load_kwh ?? 0, importKwh: merged.import_kwh ?? 0,
    exportKwh: merged.export_kwh ?? 0, chargeKwh: merged.charge_kwh ?? 0, dischargeKwh: merged.discharge_kwh ?? 0,
  };
  const importRate = Number(plant.import_rate_php ?? tariff.import_rate_php ?? fallback.importRate);
  const exportRate = Number(plant.export_rate_php ?? tariff.export_rate_php ?? fallback.exportRate);
  return {
    ...r,
    ...merged,
    pr: r.poa_kwh_m2 != null ? performanceRatio(split.pvKwh, Number(plant.capacity_kwp), Number(r.poa_kwh_m2)) : r.pr,
    savings_php: savingsPhp(split, importRate, exportRate),
    final: true,
  };
}
