"use client";
import { useEffect, useRef, useState } from "react";
import type { DayPoint } from "@/lib/view";
import { fmt, kwh } from "./ui";

const label = (date: string) => new Date(`${date}T12:00:00+08:00`).toLocaleDateString("en-PH", { month: "short", day: "numeric", timeZone: "Asia/Manila" });

/** Last 30 days of specific yield with the 4.0 kWh/kWp reference line. */
export function MonthChart({ days, target = 4 }: { days: DayPoint[]; target?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 640, h: 180 });
  const [hi, setHi] = useState<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  if (!days.length) return <div className="fig sm empty" ref={ref}>History builds up from the first day of polling.</div>;

  const { w: W, h: H } = size;
  const m = { l: 30, r: 8, t: 10, b: 22 };
  const max = Math.max(6, Math.ceil(Math.max(...days.map((d) => d.yieldPerKwp))));
  const bw = Math.max(0, W - m.l - m.r) / days.length;
  const Y = (v: number) => H - m.b - (v / max) * (H - m.t - m.b);
  const ticks = Array.from({ length: Math.floor(max / 2) + 1 }, (_, i) => i * 2);
  const d = hi !== null ? days[hi] : null;
  const cx = hi !== null ? m.l + (hi + 0.5) * bw : 0;

  return (
    <div className="fig sm" ref={ref} role="img" aria-label="Daily specific yield for the last 30 days">
      <svg aria-hidden="true">
        {ticks.map((v) => (
          <g key={v}>
            <line x1={m.l} x2={W - m.r} y1={Y(v)} y2={Y(v)} stroke="var(--rule)" />
            <text x={m.l - 6} y={Y(v) + 4} textAnchor="end">{v}</text>
          </g>
        ))}
        {days.map((x, i) => {
          const h = Y(0) - Y(x.yieldPerKwp);
          const r = Math.max(0, Math.min(3, bw / 4, h));
          const x0 = m.l + i * bw + 1;
          const x1 = m.l + (i + 1) * bw - 1;
          return (
            <path
              key={x.date}
              d={`M${x0} ${Y(0)}V${Y(x.yieldPerKwp) + r}q0 ${-r} ${r} ${-r}H${x1 - r}q${r} 0 ${r} ${r}V${Y(0)}Z`}
              fill="var(--solar)"
              fillOpacity={x.today ? 0.45 : 1}
              opacity={hi === null || hi === i ? 1 : 0.55}
            />
          );
        })}
        <line x1={m.l} x2={W - m.r} y1={Y(target)} y2={Y(target)} stroke="var(--ink)" strokeOpacity={0.6} strokeDasharray="4 3" />
        <text x={m.l} y={H - 6}>{label(days[0].date)}</text>
        <text x={W - m.r} y={H - 6} textAnchor="end">{days.at(-1)?.today ? "Today (so far)" : label(days.at(-1)!.date)}</text>
        {days.map((x, i) => (
          <rect key={x.date} x={m.l + i * bw} y={m.t} width={bw} height={Math.max(0, H - m.t - m.b)} fill="transparent" onPointerEnter={() => setHi(i)} onPointerLeave={() => setHi(null)} />
        ))}
      </svg>
      {d && (
        <div className="tip" style={{ left: Math.min(Math.max(0, cx - 80), W - 170), top: -8 }}>
          <h4>{d.today ? "Today so far" : label(d.date)}</h4>
          <div><span>Yield</span><b>{fmt(d.yieldPerKwp, 2)} kWh/kWp</b></div>
          <div><span>Energy</span><b>{kwh(d.pvKwh)}</b></div>
        </div>
      )}
    </div>
  );
}
