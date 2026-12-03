"use client";
import { useEffect, useRef, useState } from "react";
import type { SeriesPoint } from "@/lib/view";
import { fmt, hhmm } from "./ui";

function niceStep(v: number) {
  const e = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / e;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * e;
}

/** Today's power: solar vs expected-from-sunlight vs building load, with a crosshair readout. */
export function DayChart({ series, nowHour }: { series: SeriesPoint[]; nowHour: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 640, h: 300 });
  const [hover, setHover] = useState<SeriesPoint | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { w: W, h: H } = size;
  const narrow = W < 520;
  const m = { l: 40, r: narrow ? 12 : 64, t: 22, b: 26 };
  if (!series.length) {
    return <div className="fig empty" ref={ref}>No readings yet today. Data appears within 5 minutes of the first poll after sunrise.</div>;
  }
  const raw = Math.max(1, ...series.map((x) => Math.max(x.expectedKw, x.loadKw ?? 0, x.pvKw ?? 0))) * 1.05;
  const stp = niceStep(raw / 4);
  const max = Math.ceil(raw / stp) * stp;
  const X = (t: number) => m.l + ((t - 5) / 14) * (W - m.l - m.r);
  const Y = (v: number) => H - m.b - (v / max) * (H - m.t - m.b);
  const done = series.filter((x) => x.measured && x.pvKw !== null);
  const last = done.at(-1);
  const path = (arr: SeriesPoint[], f: (p: SeriesPoint) => number) => arr.map((p, i) => `${i ? "L" : "M"}${X(p.t).toFixed(1)} ${Y(f(p)).toFixed(1)}`).join("");
  const area = done.length > 1 ? `${path(done, (p) => p.pvKw ?? 0)}L${X(last!.t)} ${Y(0)}L${X(done[0].t)} ${Y(0)}Z` : "";
  const ticks = Array.from({ length: Math.round(max / stp) + 1 }, (_, i) => i * stp);
  const hours = narrow ? [6, 9, 12, 15, 18] : [6, 8, 10, 12, 14, 16, 18];
  const loadDone = series.filter((x) => x.measured && x.loadKw !== null);

  // End labels, nudged apart when they would collide.
  let ySolar = last ? Y(last.pvKw ?? 0) : 0;
  let yLoad = loadDone.at(-1) ? Y(loadDone.at(-1)!.loadKw ?? 0) : 0;
  if (Math.abs(ySolar - yLoad) < 14) {
    if (ySolar <= yLoad) yLoad = ySolar + 14;
    else ySolar = yLoad + 14;
  }

  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    const box = ref.current!.getBoundingClientRect();
    const t = 5 + ((e.clientX - box.left - m.l) / (W - m.l - m.r)) * 14;
    setHover(series.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a)));
  };
  const tipLeft = hover ? Math.min(Math.max(0, X(hover.t) + (X(hover.t) + 190 > W ? -186 : 12)), W - 176) : 0;

  return (
    <div className="fig" ref={ref} role="img" aria-label="Today's solar output, expected output and building load">
      <svg aria-hidden="true">
        {ticks.map((v) => (
          <g key={v}>
            <line x1={m.l} x2={W - m.r} y1={Y(v)} y2={Y(v)} stroke="var(--rule)" />
            <text x={m.l - 6} y={Y(v) + 4} textAnchor="end">{fmt(v, stp < 1 ? 1 : 0)}</text>
          </g>
        ))}
        <text x={m.l - 6} y={8} textAnchor="end">kW</text>
        {hours.map((h) => (
          <text key={h} x={X(h)} y={H - 6} textAnchor="middle">{h > 12 ? `${h - 12} PM` : h === 12 ? "12 PM" : `${h} AM`}</text>
        ))}
        <path d={area} fill="var(--solar)" fillOpacity={0.14} />
        <path d={path(series, (p) => p.expectedKw)} fill="none" stroke="var(--ref)" strokeWidth={1.5} strokeDasharray="4 4" />
        <path d={path(loadDone, (p) => p.loadKw ?? 0)} fill="none" stroke="var(--load)" strokeWidth={2} strokeLinejoin="round" />
        <path d={path(done, (p) => p.pvKw ?? 0)} fill="none" stroke="var(--solar)" strokeWidth={2} strokeLinejoin="round" />
        {!narrow && last && <text className="lab" x={X(last.t) + 6} y={ySolar + 4} style={{ fill: "var(--solar)" }}>Solar</text>}
        {!narrow && loadDone.length > 0 && <text className="lab" x={X(loadDone.at(-1)!.t) + 6} y={yLoad + 4} style={{ fill: "var(--load)" }}>Load</text>}
        {nowHour > 5 && nowHour < 19 && <line x1={X(nowHour)} x2={X(nowHour)} y1={m.t} y2={H - m.b} stroke="var(--ink)" strokeOpacity={0.25} strokeDasharray="2 3" />}
        {hover && (
          <g>
            <line x1={X(hover.t)} x2={X(hover.t)} y1={m.t} y2={H - m.b} stroke="var(--ink)" strokeOpacity={0.5} />
            {hover.pvKw !== null && <circle cx={X(hover.t)} cy={Y(hover.pvKw)} r={4} fill="var(--solar)" stroke="var(--card)" strokeWidth={2} />}
            {hover.loadKw !== null && <circle cx={X(hover.t)} cy={Y(hover.loadKw)} r={4} fill="var(--load)" stroke="var(--card)" strokeWidth={2} />}
          </g>
        )}
        <rect x={m.l} y={m.t} width={Math.max(0, W - m.l - m.r)} height={Math.max(0, H - m.t - m.b)} fill="transparent" onPointerMove={onMove} onPointerLeave={() => setHover(null)} />
      </svg>
      {hover && (
        <div className="tip" style={{ left: tipLeft, top: m.t }}>
          <h4>{hhmm(hover.t)}{hover.measured ? "" : " (forecast)"}</h4>
          {hover.pvKw !== null && <div><span><i style={{ borderColor: "var(--solar)" }} />Solar</span><b>{fmt(hover.pvKw, 1)} kW</b></div>}
          <div><span><i style={{ borderColor: "var(--ref)", borderTopStyle: "dashed" }} />Expected</span><b>{fmt(hover.expectedKw, 1)} kW</b></div>
          {hover.loadKw !== null && <div><span><i style={{ borderColor: "var(--load)" }} />Load</span><b>{fmt(hover.loadKw, 1)} kW</b></div>}
          {hover.gridKw !== null && <div><span><i style={{ borderColor: "var(--grid)" }} />{hover.gridKw > 0 ? "From grid" : "To grid"}</span><b>{fmt(Math.abs(hover.gridKw), 1)} kW</b></div>}
          <div><span>Sunlight</span><b>{fmt(hover.irradiance)} W/m²</b></div>
        </div>
      )}
    </div>
  );
}
