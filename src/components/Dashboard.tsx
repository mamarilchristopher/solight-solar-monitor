"use client";
import { useEffect, useMemo, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { DashboardData, PlantView } from "@/lib/view";
import { CO2_KG_PER_KWH, directSelfUse, solarCoveragePct, specificYield } from "@/lib/metrics";
import { DayChart } from "./DayChart";
import { MonthChart } from "./MonthChart";
import { Chip, StatusIcon, fmt, hhmm, kwh, php } from "./ui";

const RANK = { crit: 0, warn: 1, good: 2 } as const;

export function Dashboard({ data, selectedId }: { data: DashboardData; selectedId: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [, startTransition] = useTransition();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"all" | "att" | "ok">("all");
  const team = data.viewer.isStaff;
  const plants = data.plants;
  const sel = plants.find((p) => p.id === selectedId) ?? plants[0];

  // The poller writes every 5 minutes, so refresh on that cadence, never while the tab
  // is hidden (saves mobile data), and once when it becomes visible again if data is old.
  useEffect(() => {
    let last = Date.now();
    const refresh = () => {
      last = Date.now();
      startTransition(() => router.refresh());
    };
    const id = setInterval(() => {
      if (!document.hidden) refresh();
    }, 5 * 60_000);
    const onVisible = () => {
      if (!document.hidden && Date.now() - last > 60_000) refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [router]);

  const pick = (id: string) => {
    const next = new URLSearchParams(params.toString());
    next.set("plant", id);
    startTransition(() => router.replace(`${pathname}?${next}`, { scroll: false }));
    if (window.innerWidth < 1020) document.getElementById("plant")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const totals = useMemo(() => {
    const sum = (f: (p: PlantView) => number) => plants.reduce((a, p) => a + f(p), 0);
    const kwp = sum((p) => p.kwp);
    const E = sum((p) => p.today.pvKwh);
    const EE = sum((p) => p.today.expectedKwh);
    return {
      kwp,
      nowKw: sum((p) => p.now.pvKw),
      E,
      EE,
      save: sum((p) => p.today.savingsPhp),
      poa: sum((p) => p.kwp * p.today.poaKwhM2),
      imp: sum((p) => p.today.importKwh),
      load: sum((p) => p.today.loadKwh),
      d30: sum((p) => p.days30.reduce((a, d) => a + d.pvKwh, 0)),
    };
  }, [plants]);

  if (!sel) {
    return (
      <main className="wrap">
        <div className="card empty">
          <h2>No systems yet</h2>
          <p className="sub">{team ? "Add a brand account and link plants on the Admin page." : "Your SoLight systems will appear here once they are linked to your account."}</p>
        </div>
      </main>
    );
  }

  const att = plants.filter((p) => p.status.level !== "good");
  const vsExp = totals.EE > 0 ? (totals.E / totals.EE - 1) * 100 : 0;
  const fleetPr = totals.poa > 0 ? totals.E / totals.poa : null;
  const delta = (v: number, t: string) => (
    <small className={v < 0 ? "down" : "up"}>
      {v < 0 ? "▼" : "▲"} {fmt(Math.abs(v))}% {t}
    </small>
  );

  const finding = team
    ? att.length
      ? `${att.length} of ${plants.length} plants need attention; the fleet is ${fmt(Math.abs(vsExp))}% ${vsExp < 0 ? "below" : "above"} expected today`
      : `All ${plants.length} plants are running normally`
    : `Your system has saved you ${php(totals.save)} so far today`;
  const findSub = team
    ? `${fmt(totals.kwp, 1)} kWp across ${plants.length} plants · fleet performance ratio ${fleetPr ? fmt(fleetPr * 100) + "%" : "–"} · times in Asia/Manila`
    : `${fmt(totals.kwp, 1)} kWp${sel.batteryKwh ? ` with ${sel.batteryKwh} kWh battery` : ""} · ${sel.place}`;

  const kpis: [string, string, React.ReactNode][] = team
    ? [
        ["Output now", `${fmt(totals.nowKw, 1)} kW`, <small key="a">{fmt((totals.nowKw / totals.kwp) * 100)}% of {fmt(totals.kwp)} kWp capacity</small>],
        ["Generated today", kwh(totals.E), delta(vsExp, "vs expected from sunlight")],
        ["Last 30 days", kwh(totals.d30), <small key="c">All plants, including today</small>],
        ["Saved for clients today", php(totals.save), <small key="d">at ₱{fmt(sel.importRate, 2)}/kWh</small>],
        ["CO₂ avoided today", `${fmt(totals.E * CO2_KG_PER_KWH)} kg`, <small key="e">about {fmt((totals.E * CO2_KG_PER_KWH) / 60)} trees for a year</small>],
      ]
    : [
        ["Making now", `${fmt(totals.nowKw, 1)} kW`, <small key="a">{fmt((totals.nowKw / totals.kwp) * 100)}% of capacity</small>],
        ["Generated today", kwh(totals.E), delta(vsExp, "vs expected from sunlight")],
        ["Saved today", php(totals.save), <small key="c">at ₱{fmt(sel.importRate, 2)}/kWh</small>],
        ["Bought from the grid", kwh(totals.imp), <small key="d">{fmt(totals.load > 0 ? (totals.imp / totals.load) * 100 : 0)}% of today&apos;s use</small>],
        ["CO₂ avoided today", `${fmt(totals.E * CO2_KG_PER_KWH)} kg`, <small key="e">about {fmt((totals.E * CO2_KG_PER_KWH) / 60, 1)} trees for a year</small>],
      ];

  const rows = plants
    .filter((p) => (filter === "all" || (filter === "att") === (p.status.level !== "good")) && (!q || `${p.name} ${p.place}`.toLowerCase().includes(q.toLowerCase())))
    .sort((a, b) => RANK[a.status.level] - RANK[b.status.level] || (a.today.pr ?? 1) - (b.today.pr ?? 1));

  return (
    <main className="wrap">
      <div className="head">
        <h1>{finding}</h1>
        <p className="sub">{findSub}</p>
      </div>
      <section className="kpis" aria-label="Key figures">
        {kpis.map(([l, v, c]) => (
          <div className="card kpi" key={l}>
            <span>{l}</span>
            <b>{v}</b>
            {c}
          </div>
        ))}
      </section>

      <div className="grid">
        <div className="col">
          <section className="card">
            <h2>{team ? "Needs attention" : "Your savings and impact"}</h2>
            <p className="sub">{team ? (data.alerts.length ? "Most urgent first. Each alert says what to do next." : "Nothing needs action right now.") : "Since your system was installed."}</p>
            <div className="att">
              {data.alerts.map((a, i) => (
                <div className="alert" key={i}>
                  <StatusIcon level={a.level} className={`ic ${a.level}`} />
                  <b>{a.title}</b>
                  <p>
                    {a.detail}{" "}
                    {a.plantId && a.plantId !== sel.id && (
                      <button className="linkbtn" onClick={() => pick(a.plantId!)}>Open plant</button>
                    )}
                  </p>
                </div>
              ))}
            </div>
          </section>

          <section className="card">
            <h2>{team ? "All plants" : "Your solar systems"}</h2>
            {team && plants.length > 3 && (
              <div className="filters">
                <input type="search" placeholder="Search plant or city" aria-label="Search plants" value={q} onChange={(e) => setQ(e.target.value)} />
                <div className="seg" role="group" aria-label="Filter by status">
                  {(["all", "att", "ok"] as const).map((f) => (
                    <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                      {f === "all" ? "All" : f === "att" ? "Needs attention" : "Normal"}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="scroll">
              <table className="fleet">
                <thead>
                  <tr>
                    <th scope="col">Plant</th>
                    <th scope="col">Now (kW)</th>
                    <th scope="col">Today (kWh)</th>
                    <th scope="col" title="Performance ratio: output ÷ what today's sunlight allowed. Healthy is 75 to 85%.">PR today</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.length ? (
                    rows.map((p) => (
                      <tr key={p.id} data-id={p.id} tabIndex={0} aria-selected={p.id === sel.id} onClick={() => pick(p.id)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), pick(p.id))}>
                        <td>
                          <span className="nm">{p.name}</span>
                          <small>{p.place} · {fmt(p.kwp, 1)} kWp</small>
                          <div style={{ marginTop: 4 }}><Chip level={p.status.level} label={p.status.label} /></div>
                        </td>
                        <td>{fmt(p.now.pvKw, 1)}</td>
                        <td>{fmt(p.today.pvKwh, p.today.pvKwh < 100 ? 1 : 0)}</td>
                        <td>
                          <span className="prv">
                            {p.today.pr === null ? "–" : `${fmt(p.today.pr * 100)}%`}
                            <span className="prbar" aria-hidden="true"><i style={{ width: `${Math.min(100, (p.today.pr ?? 0) * 100)}%` }} /><u /></span>
                          </span>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={4} className="empty">
                        No plants match.{" "}
                        <button className="linkbtn" onClick={() => { setQ(""); setFilter("all"); }}>Clear filters</button>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <p className="sub" style={{ marginTop: 8 }}>PR (performance ratio) = output ÷ what today&apos;s sunlight allowed. Healthy plants run 75 to 85%; the tick marks 75%.</p>
          </section>
        </div>

        <PlantDetail p={sel} nowHour={data.nowHour} />
      </div>

      <div className="foot">
        <span>
          {data.mode === "demo"
            ? "Demo mode: sample plants and simulated readings. Connect Supabase and the SolisCloud key to show live data."
            : "Energy, grid and alarms from SolisCloud every 5 minutes; weather and irradiance from Open-Meteo."}{" "}
          Savings use ₱{fmt(sel.importRate, 2)}/kWh and ₱{fmt(sel.exportRate, 2)}/kWh export credit. CO₂ at {CO2_KG_PER_KWH} kg/kWh.{" "}
          <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Weather data by Open-Meteo.com</a>{" "}
          (<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>).
        </span>
        <strong>Life is SoLight with Solar.</strong>
      </div>
    </main>
  );
}

function PlantDetail({ p, nowHour }: { p: PlantView; nowHour: number }) {
  const t = p.today;
  const split = { pvKwh: t.pvKwh, loadKwh: t.loadKwh, importKwh: t.importKwh, exportKwh: t.exportKwh, chargeKwh: t.chargeKwh, dischargeKwh: t.dischargeKwh };
  const direct = directSelfUse(split);
  const src: [string, number, string][] = [["Used directly", direct, "var(--solar)"]];
  if (p.batteryKwh) src.push(["Stored in battery", t.chargeKwh, "var(--load)"]);
  src.push(["Sent to grid", t.exportKwh, "var(--grid)"]);
  const use: [string, number, string][] = [["From solar", direct, "var(--solar)"]];
  if (p.batteryKwh) use.push(["From battery", t.dischargeKwh, "var(--load)"]);
  use.push(["From grid", t.importKwh, "var(--grid)"]);
  const stats: [string, string][] = [
    [php(t.savingsPhp), "Saved today"],
    [`${fmt(specificYield(t.pvKwh, p.kwp), 2)} kWh/kWp`, "Specific yield today"],
    [`${fmt(solarCoveragePct(split))}%`, "Load covered by solar"],
    [`${fmt(t.pvKwh * CO2_KG_PER_KWH)} kg`, "CO₂ avoided today"],
  ];
  if (p.now.batterySoc !== null) stats.splice(1, 0, [`${fmt(p.now.batterySoc)}%`, "Battery charge now"]);
  const hourly = p.series.filter((x) => x.measured && Math.abs(x.t - Math.round(x.t)) < 0.01 && x.t >= 6);

  return (
    <section className="card" id="plant" aria-live="polite">
      <div className="ph">
        <div>
          <h2>{p.name}</h2>
          <p className="sub">
            {p.place} · {fmt(p.kwp, 1)} kWp{p.batteryKwh ? ` + ${p.batteryKwh} kWh battery` : ""}
            {p.inverterCount ? ` · ${p.inverterCount} Solis inverter${p.inverterCount > 1 ? "s" : ""}` : ""}
          </p>
        </div>
        <Chip level={p.status.level} label={p.status.label} />
      </div>
      {p.weather && (
        <div className="wx">
          <div><b>{p.weather.sky}</b><span>Sky now</span></div>
          <div><b>{p.weather.tempC !== null ? `${fmt(p.weather.tempC, 1)} °C` : "–"}</b><span>Air temperature</span></div>
          <div><b>{p.weather.cloudPct !== null ? `${fmt(p.weather.cloudPct)}%` : "–"}</b><span>Cloud cover</span></div>
          <div><b>{p.weather.irradiance !== null ? `${fmt(p.weather.irradiance)} W/m²` : "–"}</b><span>Sunlight on panels</span></div>
          <div><b>{fmt(t.poaKwhM2, 2)} kWh/m²</b><span>Sunlight so far today</span></div>
        </div>
      )}

      <div className="sect">
        <h3>{t.pr === null ? "Today's power: waiting for enough sunlight" : `Today's power: ${fmt(t.pr * 100)}% of what the sunlight allowed`}</h3>
        <div className="legend">
          <span><i style={{ borderColor: "var(--solar)" }} />Solar output</span>
          <span><i className="dash" style={{ borderColor: "var(--ref)" }} />Expected from sunlight</span>
          <span><i style={{ borderColor: "var(--load)" }} />Building load</span>
        </div>
        <DayChart series={p.series} nowHour={nowHour} />
        {hourly.length > 0 && (
          <details>
            <summary>Show today&apos;s power as a table</summary>
            <div className="scroll">
              <table>
                <thead><tr><th>Time</th><th>Solar (kW)</th><th>Expected (kW)</th><th>Load (kW)</th><th>Grid (kW)</th></tr></thead>
                <tbody>
                  {hourly.map((x) => (
                    <tr key={x.t}>
                      <td>{hhmm(x.t)}</td>
                      <td>{fmt(x.pvKw ?? 0, 1)}</td>
                      <td>{fmt(x.expectedKw, 1)}</td>
                      <td>{x.loadKw === null ? "–" : fmt(x.loadKw, 1)}</td>
                      <td>{x.gridKw === null ? "–" : x.gridKw > 0 ? `+${fmt(x.gridKw, 1)} in` : `${fmt(-x.gridKw, 1)} out`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        )}
      </div>

      <div className="sect">
        <h3>Where today&apos;s energy went</h3>
        <div className="split">
          <SplitRow label={`Solar made ${kwh(t.pvKwh)}`} parts={src} total={t.pvKwh} />
          <SplitRow label={`Building used ${kwh(t.loadKwh)}`} parts={use} total={t.loadKwh} />
        </div>
      </div>

      <div className="stats">
        {stats.map(([a, b]) => (
          <div key={b}><b>{a}</b><span>{b}</span></div>
        ))}
      </div>

      <div className="sect">
        <h3>Last 30 days</h3>
        <p className="sub">Daily energy per kWp installed. The dashed line is the 4.0 kWh/kWp a healthy PH system averages.</p>
        <MonthChart days={p.days30} />
      </div>
    </section>
  );
}

function SplitRow({ label, parts, total }: { label: string; parts: [string, number, string][]; total: number }) {
  const tot = total || 1;
  const shown = parts.filter(([, v]) => v > 0.05);
  return (
    <div className="row">
      <span>{label}</span>
      <div>
        <div className="stack">
          {shown.length ? (
            shown.map(([l, v, c]) => (
              <div key={l} style={{ flex: v, background: c }} title={`${l}: ${kwh(v)}`}>{v / tot > 0.14 ? `${fmt((v / tot) * 100)}%` : ""}</div>
            ))
          ) : (
            <div style={{ flex: 1, background: "var(--rule)" }} />
          )}
        </div>
        <div className="keys">
          {parts.map(([l, v, c]) => (
            <span key={l}><i style={{ background: c }} />{l} <b>{kwh(v)}</b></span>
          ))}
        </div>
      </div>
    </div>
  );
}
