/**
 * Solis returns each number with a companion unit string, e.g. pac=3.2 and
 * pacStr="kW", or dayEnergy=850 and dayEnergyStr="kWh" / "MWh". These helpers
 * convert to the fixed units of our data model (kW, kWh).
 */

const POWER: Record<string, number> = { w: 0.001, kw: 1, mw: 1000, gw: 1_000_000 };
const ENERGY: Record<string, number> = { wh: 0.001, kwh: 1, mwh: 1000, gwh: 1_000_000 };

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

export function toKw(value: unknown, unit: unknown, fallbackUnit = "kW"): number | null {
  const n = num(value);
  if (n === null) return null;
  const u = String(unit ?? fallbackUnit).trim().toLowerCase();
  const f = POWER[u];
  return f === undefined ? n : n * f;
}

export function toKwh(value: unknown, unit: unknown, fallbackUnit = "kWh"): number | null {
  const n = num(value);
  if (n === null) return null;
  const u = String(unit ?? fallbackUnit).trim().toLowerCase();
  const f = ENERGY[u];
  return f === undefined ? n : n * f;
}

/**
 * Read `field` with its `fieldStr` unit from a Solis record, trying several
 * field names because Solis names vary between account types and API versions.
 */
export function pickPower(rec: Record<string, unknown>, ...fields: string[]): number | null {
  for (const f of fields) {
    if (rec[f] !== undefined && rec[f] !== null) return toKw(rec[f], rec[`${f}Str`]);
  }
  return null;
}

export function pickEnergy(rec: Record<string, unknown>, ...fields: string[]): number | null {
  for (const f of fields) {
    if (rec[f] !== undefined && rec[f] !== null) return toKwh(rec[f], rec[`${f}Str`]);
  }
  return null;
}

export { num };
