export const TZ = "Asia/Manila";

/** YYYY-MM-DD for the given instant in Manila. */
export function manilaDate(d: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** Hour of day in Manila as a decimal (13.5 = 1:30 PM). */
export function manilaHour(d: Date = new Date()): number {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(d);
  const g = (t: string) => Number(p.find((x) => x.type === t)?.value ?? 0);
  return (g("hour") % 24) + g("minute") / 60;
}

/** Manila has no daylight saving: UTC+8 all year. */
export function manilaMidnightUtc(date: string): Date {
  return new Date(`${date}T00:00:00+08:00`);
}

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00+08:00`);
  d.setUTCDate(d.getUTCDate() + n);
  return manilaDate(d);
}

/** True between 7 PM and 5 AM Manila, when only alarms are polled. */
export function isNight(d: Date = new Date()): boolean {
  const h = manilaHour(d);
  return h >= 19 || h < 5;
}
