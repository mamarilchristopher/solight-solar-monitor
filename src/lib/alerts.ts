import { CO2_KG_PER_KWH } from "./metrics";
import type { AlertView, PlantView } from "./view";

const php = (n: number) => "₱" + Math.round(n).toLocaleString("en-PH");
const kwh = (n: number) => `${Math.round(n).toLocaleString("en-PH")} kWh`;

/** O&M alerts for SoLight staff: most urgent first, each with a next step. */
export function staffAlerts(plants: PlantView[]): AlertView[] {
  const out: AlertView[] = [];
  for (const p of plants) {
    const lost = Math.max(0, p.today.expectedKwh - p.today.pvKwh);
    if (p.status.level === "crit") {
      out.push({ level: "crit", plantId: p.id, title: `${p.name}: ${p.status.label.toLowerCase()}`, detail: `About ${kwh(lost)} (${php(lost * p.importRate)}) below expected so far today. Dispatch a technician.` });
    } else if (p.status.level === "warn") {
      const d = p.days30.filter((x) => !x.today);
      const first = avg(d.slice(0, 5).map((x) => x.yieldPerKwp));
      const last = avg(d.slice(-5).map((x) => x.yieldPerKwp));
      if (d.length >= 10 && first - last > 0.4) {
        const weekly = p.kwp * (first - last) * 7;
        out.push({ level: "warn", plantId: p.id, title: `${p.name}: panels likely dirty`, detail: `Daily yield slid from ${first.toFixed(1)} to ${last.toFixed(1)} kWh/kWp over 3 weeks. Cleaning should recover about ${kwh(weekly)} (${php(weekly * p.importRate)}) a week.` });
      } else {
        out.push({ level: "warn", plantId: p.id, title: `${p.name}: ${p.status.label.toLowerCase()}`, detail: `Performance ratio ${p.today.pr ? Math.round(p.today.pr * 100) + "%" : "unknown"} today. Check for shading, a tripped string or inverter warnings.` });
      }
    } else if ((p.weather?.cloudPct ?? 0) > 60 && p.today.pr !== null) {
      out.push({ level: "good", plantId: p.id, title: `${p.name}: low output is weather`, detail: `Heavy cloud over ${p.place.split(",")[0]}; performance ratio is normal, so no action needed.` });
    }
  }
  const rank = { crit: 0, warn: 1, good: 2 } as const;
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

/** Client-facing insights: savings, payback, impact, and a calm note if something is wrong. */
export function clientInsights(plants: PlantView[]): AlertView[] {
  const out: AlertView[] = [];
  for (const p of plants) {
    if (p.status.level === "crit") {
      out.push({ level: "crit", title: "We spotted an issue with your system", detail: "A SoLight technician has been notified and will contact you. Any working inverters are still producing." });
    }
    if (p.lifetime) {
      const { months, pvKwh, savingsPhp } = p.lifetime;
      out.push({ level: "good", title: `About ${php(savingsPhp)} saved`, detail: `${months} months of solar, ${(pvKwh / 1000).toFixed(1)} MWh generated.` });
      if (p.pricephp) {
        const pct = (savingsPhp / p.pricephp) * 100;
        const perMonth = savingsPhp / Math.max(1, months);
        const left = Math.max(0, (p.pricephp - savingsPhp) / perMonth);
        const when = new Date();
        when.setMonth(when.getMonth() + Math.round(left));
        out.push({
          level: "good",
          title: `Payback ${Math.min(100, Math.round(pct))}% complete`,
          detail: pct >= 100 ? "Your system has paid for itself." : `At this pace it pays for itself around ${when.toLocaleDateString("en-PH", { month: "long", year: "numeric" })}.`,
        });
      }
      const t = (pvKwh * CO2_KG_PER_KWH) / 1000;
      out.push({ level: "good", title: `${t.toFixed(1)} tonnes of CO₂ avoided`, detail: `About what ${Math.round((t * 1000) / 22).toLocaleString("en-PH")} trees absorb in a year.` });
    }
  }
  return out;
}

function avg(a: number[]): number {
  return a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0;
}
