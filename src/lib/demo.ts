/**
 * Demo mode: simulated plants used when Supabase is not configured, and by the
 * mock brand adapter. Deterministic per plant and day, so screenshots are stable.
 * The showcase home uses SoLight's published system specs; everything else is sample data.
 */
import { expectedKw, performanceRatio, savingsPhp, TARGET_PR } from "./metrics";
import { addDays, manilaDate, manilaHour } from "./time";
import type { DayPoint, PlantView, SeriesPoint } from "./view";

export interface DemoPlant {
  id: string;
  name: string;
  place: string;
  lat: number;
  lon: number;
  kwp: number;
  kind: "bighome" | "home" | "school" | "com" | "factory";
  seed: number;
  pr: number;
  inverters: number;
  batteryKwh?: number;
  price: number;
  clientId: string;
  clientName: string;
  soiled?: boolean;
  cloudy?: boolean;
  fault?: boolean;
  ageMonths: number;
}

export const DEMO_PLANTS: DemoPlant[] = [
  { id: "showcase", name: "SoLight showcase home", place: "Metro Manila", lat: 14.6, lon: 121.05, kwp: 32.24, kind: "bighome", seed: 11, pr: 0.83, inverters: 2, batteryKwh: 80, price: 2_400_000, clientId: "c-solight", clientName: "SoLight (own home)", ageMonths: 6 },
  { id: "antipolo", name: "Dela Cruz residence", place: "Antipolo, Rizal", lat: 14.59, lon: 121.18, kwp: 8.2, kind: "home", seed: 19, pr: 0.82, inverters: 1, price: 420_000, clientId: "c-delacruz", clientName: "Dela Cruz family", ageMonths: 14 },
  { id: "batangas", name: "Batangas cold storage", place: "Lipa, Batangas", lat: 13.94, lon: 121.16, kwp: 120, kind: "com", seed: 23, pr: 0.81, inverters: 3, price: 4_800_000, clientId: "c-batangas", clientName: "Batangas Cold Chain Inc.", soiled: true, ageMonths: 20 },
  { id: "cebu", name: "St. Catherine school", place: "Cebu City", lat: 10.32, lon: 123.89, kwp: 50, kind: "school", seed: 37, pr: 0.83, inverters: 1, price: 2_100_000, clientId: "c-stcatherine", clientName: "St. Catherine school", ageMonths: 9 },
  { id: "qc", name: "Reyes residence", place: "Quezon City", lat: 14.68, lon: 121.04, kwp: 6.1, kind: "home", seed: 41, pr: 0.8, inverters: 1, price: 330_000, clientId: "c-reyes", clientName: "Reyes family", ageMonths: 27 },
  { id: "palawan", name: "Lagoon resort", place: "Puerto Princesa, Palawan", lat: 9.74, lon: 118.74, kwp: 30, kind: "com", seed: 53, pr: 0.79, inverters: 1, price: 1_350_000, clientId: "c-lagoon", clientName: "Lagoon resort", cloudy: true, ageMonths: 11 },
  { id: "laguna", name: "Laguna packaging plant", place: "Sta. Rosa, Laguna", lat: 14.31, lon: 121.11, kwp: 200, kind: "factory", seed: 67, pr: 0.82, inverters: 4, price: 7_800_000, clientId: "c-laguna", clientName: "Laguna Packaging Corp.", fault: true, ageMonths: 16 },
];

const STEP = 5 / 60;
const FAULT_AT = 11 + 5 / 60;
const rng = (s: number) => () => (s = (s * 16807) % 2147483647) / 2147483647;
const clearSky = (t: number) => (t < 6 || t > 18.2 ? 0 : 1000 * Math.pow(Math.sin((Math.PI * (t - 6)) / 12.2), 1.25));
export function demoCloud(p: DemoPlant, t: number): number {
  const k = p.seed;
  const b = p.cloudy ? 0.55 : 0.22;
  return Math.min(0.95, Math.max(0, b + 0.18 * Math.sin(t * 1.7 + k) + 0.12 * Math.sin(t * 4.3 + k * 2) + 0.08 * Math.sin(t * 9.1 + k * 3)));
}
function load(p: DemoPlant, t: number): number {
  if (p.kind === "bighome") return 1.1 + 3.2 * Math.exp(-((t - 20) ** 2) / 3) + 2.4 * Math.exp(-((t - 13.5) ** 2) / 7) + 0.8 * Math.exp(-((t - 7) ** 2) / 1.5);
  if (p.kind === "home") return 0.35 + 0.9 * Math.exp(-((t - 19.5) ** 2) / 3) + 0.4 * Math.exp(-((t - 7) ** 2) / 1.5) + 0.3 * Math.exp(-((t - 13) ** 2) / 6);
  const on = 1 / (1 + Math.exp(-(t - 7.2) * 4)) - 1 / (1 + Math.exp(-(t - 17.3) * 4));
  const w = 0.03 * Math.sin(t * 3.1 + p.seed);
  return p.kind === "school" ? p.kwp * (0.06 + 0.4 * on + w * on) : p.kwp * (0.25 + 0.37 * on + w) * (p.kind === "factory" ? 1.1 : 0.7);
}

export function simulateDay(p: DemoPlant, nowHour: number) {
  const series: SeriesPoint[] = [];
  let pv = 0, exp = 0, poa = 0, ld = 0, imp = 0, ex = 0, ch = 0, dis = 0;
  let soc = p.batteryKwh ? p.batteryKwh * 0.35 : 0;
  for (let t = 5; t <= 19.0001; t += STEP) {
    const c = demoCloud(p, t);
    const g = clearSky(t) * (1 - 0.72 * c);
    let pr = p.soiled ? 0.66 : p.pr;
    if (p.fault && t >= FAULT_AT) pr = (p.pr * (p.inverters - 1)) / p.inverters;
    const pvKw = (p.kwp * g * pr) / 1000;
    const loadKw = load(p, t);
    const measured = t <= nowHour + 1e-9;
    let grid = loadKw - pvKw;
    if (p.batteryKwh && measured) {
      let bf = 0;
      if (grid < 0 && soc < p.batteryKwh * 0.95) bf = -Math.min(-grid, 12, (p.batteryKwh * 0.95 - soc) / STEP);
      else if (grid > 0 && soc > p.batteryKwh * 0.1) bf = Math.min(grid, 12, (soc - p.batteryKwh * 0.1) / STEP);
      soc -= bf * STEP;
      grid -= bf;
      if (bf > 0) dis += bf * STEP;
      else ch += -bf * STEP;
    }
    series.push({ t, pvKw: measured ? pvKw : null, loadKw: measured ? loadKw : null, gridKw: measured ? grid : null, expectedKw: expectedKw(p.kwp, g), irradiance: g, measured });
    if (measured) {
      pv += pvKw * STEP;
      exp += expectedKw(p.kwp, g) * STEP;
      poa += (g * STEP) / 1000;
      ld += loadKw * STEP;
      if (grid > 0) imp += grid * STEP;
      else ex += -grid * STEP;
    }
  }
  return { series, pvKwh: pv, expectedKwh: exp, poaKwhM2: poa, loadKwh: ld, importKwh: imp, exportKwh: ex, chargeKwh: ch, dischargeKwh: dis, soc };
}

function days30(p: DemoPlant, today: string, todayKwh: number): DayPoint[] {
  const r = rng(p.seed * 97);
  const out: DayPoint[] = [];
  for (let i = 29; i >= 1; i--) {
    const h = 3.6 + 2.2 * r() - (p.cloudy ? 0.8 : 0);
    let pr = p.pr - 0.03 * r();
    if (p.soiled) pr = p.pr - (p.pr - 0.66) * (1 - i / 29);
    const y = h * pr;
    out.push({ date: addDays(today, -i), pvKwh: y * p.kwp, yieldPerKwp: y });
  }
  out.push({ date: today, pvKwh: todayKwh, yieldPerKwp: todayKwh / p.kwp, today: true });
  return out;
}

export function demoPlantViews(now = new Date(), importRate = 13, exportRate = 6.5): PlantView[] {
  const hour = manilaHour(now);
  const today = manilaDate(now);
  return DEMO_PLANTS.map((p) => {
    const d = simulateDay(p, hour);
    const last = [...d.series].reverse().find((s) => s.measured);
    const pr = performanceRatio(d.pvKwh, p.kwp, d.poaKwhM2);
    const split = { pvKwh: d.pvKwh, loadKwh: d.loadKwh, importKwh: d.importKwh, exportKwh: d.exportKwh, chargeKwh: d.chargeKwh, dischargeKwh: d.dischargeKwh };
    const tw = Math.min(Math.max(hour, 6), 18);
    const cc = demoCloud(p, tw);
    const isDay = hour >= 5.9 && hour <= 18.3;
    const status = p.fault && hour >= FAULT_AT
      ? { level: "crit" as const, label: "Inverter offline" }
      : pr !== null && pr < 0.7
        ? { level: "warn" as const, label: "Low output" }
        : { level: "good" as const, label: "Normal" };
    const lifeKwh = p.kwp * 4.0 * 30.4 * p.ageMonths;
    return {
      id: p.id,
      name: p.name,
      place: p.place,
      clientId: p.clientId,
      clientName: p.clientName,
      brand: "solis",
      kwp: p.kwp,
      batteryKwh: p.batteryKwh ?? null,
      inverterCount: p.inverters,
      pricephp: p.price,
      installDate: addDays(today, -Math.round(p.ageMonths * 30.4)),
      importRate,
      exportRate,
      status,
      updatedAt: now.toISOString(),
      now: {
        pvKw: last?.pvKw ?? 0,
        loadKw: last?.loadKw ?? null,
        gridKw: last?.gridKw ?? null,
        batterySoc: p.batteryKwh ? (d.soc / p.batteryKwh) * 100 : null,
      },
      today: { ...split, expectedKwh: d.expectedKwh, poaKwhM2: d.poaKwhM2, pr, savingsPhp: savingsPhp(split, importRate, exportRate) },
      weather: {
        sky: !isDay ? "Night" : cc > 0.6 ? "Overcast" : cc > 0.35 ? "Partly cloudy" : "Mostly sunny",
        tempC: 26 + 5 * Math.sin((Math.PI * (tw - 8)) / 12) - cc * 2,
        cloudPct: cc * 100,
        irradiance: last?.irradiance ?? 0,
      },
      series: d.series,
      days30: days30(p, today, d.pvKwh),
      lifetime: { months: p.ageMonths, pvKwh: lifeKwh, savingsPhp: lifeKwh * 0.72 * importRate + lifeKwh * 0.28 * exportRate },
    } satisfies PlantView;
  });
}

export { TARGET_PR };
