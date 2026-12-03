/**
 * Business metrics shared by the poller, dashboard and reports.
 * Pure functions, unit tested in tests/metrics.test.ts.
 */

export const CO2_KG_PER_KWH = 0.7; // approximate Philippine grid emission factor (DOE)
export const TARGET_PR = 0.8; // used for the "expected output" line
export const HEALTHY_PR = { low: 0.75, high: 0.85 };
export const UNDERPERFORM_PR = 0.7;
export const STALE_MINUTES = 15;

/** Performance ratio: actual energy / (kWp x plane-of-array irradiation in kWh/m2). */
export function performanceRatio(pvKwh: number, kwp: number, poaKwhM2: number): number | null {
  if (kwp <= 0 || poaKwhM2 < 0.3) return null; // too little sun to judge
  return pvKwh / (kwp * poaKwhM2);
}

export function specificYield(pvKwh: number, kwp: number): number {
  return kwp > 0 ? pvKwh / kwp : 0;
}

export function expectedKw(kwp: number, irradianceWm2: number, pr = TARGET_PR): number {
  return (kwp * Math.max(0, irradianceWm2) * pr) / 1000;
}

export interface EnergySplit {
  pvKwh: number;
  loadKwh: number;
  importKwh: number;
  exportKwh: number;
  chargeKwh: number;
  dischargeKwh: number;
}

/** Solar used straight away by the building (not exported, not stored). */
export function directSelfUse(e: EnergySplit): number {
  return Math.max(0, e.pvKwh - e.exportKwh - e.chargeKwh);
}

/** Peso savings: every kWh not bought from the utility at the import rate, plus export credits. */
export function savingsPhp(e: EnergySplit, importRate: number, exportRate: number): number {
  const avoided = directSelfUse(e) + e.dischargeKwh;
  return avoided * importRate + e.exportKwh * exportRate;
}

export function selfConsumptionPct(e: EnergySplit): number {
  return e.pvKwh > 0 ? ((e.pvKwh - e.exportKwh) / e.pvKwh) * 100 : 0;
}

/** Share of the building's use covered without buying from the grid. */
export function solarCoveragePct(e: EnergySplit): number {
  return e.loadKwh > 0 ? Math.min(100, ((e.loadKwh - e.importKwh) / e.loadKwh) * 100) : 0;
}

export function co2AvoidedKg(pvKwh: number): number {
  return pvKwh * CO2_KG_PER_KWH;
}

export type StatusLevel = "good" | "warn" | "crit";
export interface PlantStatus {
  level: StatusLevel;
  label: string;
}

export function plantStatus(input: {
  online: boolean;
  activeCriticalAlarms: number;
  activeWarningAlarms: number;
  pr: number | null;
  minutesSinceData: number | null;
  isDaytime: boolean;
}): PlantStatus {
  if (input.activeCriticalAlarms > 0) return { level: "crit", label: "Fault" };
  if (!input.online && input.isDaytime) return { level: "crit", label: "Offline" };
  if (input.minutesSinceData !== null && input.minutesSinceData > STALE_MINUTES && input.isDaytime)
    return { level: "warn", label: "No recent data" };
  if (input.pr !== null && input.pr < UNDERPERFORM_PR) return { level: "warn", label: "Low output" };
  if (input.activeWarningAlarms > 0) return { level: "warn", label: "Warning" };
  return { level: "good", label: "Normal" };
}

/**
 * Soiling check: PR drifting down over recent days with no rain day to wash
 * the panels. Returns the estimated weekly kWh recoverable by cleaning, or null.
 */
export function soilingLoss(daily: { pr: number | null; rainMm: number }[], kwp: number, typicalYield = 4.0): number | null {
  const days = daily.filter((d) => d.pr !== null) as { pr: number; rainMm: number }[];
  if (days.length < 10) return null;
  const firstWeek = avg(days.slice(0, 5).map((d) => d.pr));
  const lastWeek = avg(days.slice(-5).map((d) => d.pr));
  const rained = days.slice(-10).some((d) => d.rainMm >= 5);
  const drop = firstWeek - lastWeek;
  if (rained || drop < 0.06) return null;
  return kwp * typicalYield * drop * 7;
}

function avg(a: number[]): number {
  return a.reduce((s, x) => s + x, 0) / a.length;
}
