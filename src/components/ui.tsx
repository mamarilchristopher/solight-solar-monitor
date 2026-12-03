import type { StatusLevel } from "@/lib/metrics";

export const fmt = (n: number, d = 0) => (Number.isFinite(n) ? n : 0).toLocaleString("en-PH", { minimumFractionDigits: d, maximumFractionDigits: d });
export const kwh = (n: number) => (n >= 1000 ? `${fmt(n / 1000, 2)} MWh` : `${fmt(n, n < 100 ? 1 : 0)} kWh`);
export const php = (n: number) => `₱${fmt(n)}`;
export const hhmm = (t: number) => {
  const h = Math.floor(t);
  const m = Math.round((t - h) * 60) % 60;
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

export function StatusIcon({ level, className = "" }: { level: StatusLevel; className?: string }) {
  const label = level === "crit" ? "Fault" : level === "warn" ? "Warning" : "OK";
  return (
    <svg viewBox="0 0 16 16" className={className} role="img" aria-label={label}>
      {level === "good" && <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />}
      {level === "warn" && (
        <>
          <path d="M8 1.5l7 12.5H1z" fill="currentColor" />
          <path d="M8 6v4M8 12v.5" stroke="var(--card)" strokeWidth="1.6" strokeLinecap="round" />
        </>
      )}
      {level === "crit" && (
        <>
          <circle cx="8" cy="8" r="7" fill="currentColor" />
          <path d="M5.5 5.5l5 5M10.5 5.5l-5 5" stroke="var(--card)" strokeWidth="1.6" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

export function Chip({ level, label }: { level: StatusLevel; label: string }) {
  return (
    <span className={`chip ${level}`}>
      <StatusIcon level={level} />
      {label}
    </span>
  );
}

export function Logo() {
  return (
    <svg width="34" height="30" viewBox="0 0 40 34" aria-hidden="true">
      <g fill="#fff">
        {[6, 16, 26].flatMap((y) => [0, 10, 20].map((x) => <rect key={`${x}-${y}`} x={x} y={y} width="8" height="8" rx="1.5" />))}
      </g>
      <circle cx="33" cy="7" r="5" fill="#f5a300" />
    </svg>
  );
}
