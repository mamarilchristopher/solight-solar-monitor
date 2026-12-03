"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Logo } from "./ui";

interface Props {
  mode: "demo" | "live";
  updatedAt: string | null;
  isStaff: boolean;
  isAdmin?: boolean;
  viewAs?: { value: string; options: { value: string; label: string }[] };
}

/** Sticky SoLight header: logo, data freshness, demo "view as" switch, admin and sign-out. */
export function BrandBar({ mode, updatedAt, isStaff, isAdmin, viewAs }: Props) {
  const router = useRouter();
  const mins = updatedAt ? Math.round((Date.now() - new Date(updatedAt).getTime()) / 60000) : null;
  const stale = mins !== null && mins > 15;
  const when = updatedAt
    ? new Date(updatedAt).toLocaleTimeString("en-PH", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" })
    : null;

  return (
    <header className="bar">
      <div className="wrap">
        <Link className="logo" href="/" aria-label="SoLight Solar Monitor home">
          <Logo />
          <div><b>SoLight</b><small>SOLAR PH</small></div>
          <span className="sep" />
          <em>Solar Monitor</em>
        </Link>
        {mode === "demo" && <span className="demo-badge">Demo data</span>}
        <span className={`fresh${stale ? " stale" : ""}`} title="SolisCloud data refreshes every 5 minutes">
          <i />
          {when ? `${stale ? "Last data" : "Updated"} ${when} Manila` : "Waiting for first data"}
        </span>
        {viewAs && (
          <>
            <label htmlFor="viewas">Viewing as</label>
            <select id="viewas" value={viewAs.value} onChange={(e) => router.push(e.target.value ? `/?as=${encodeURIComponent(e.target.value)}` : "/")}>
              {viewAs.options.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </>
        )}
        {mode === "live" && isStaff && isAdmin && <Link className="nav" href="/admin">Admin</Link>}
        {mode === "live" && (
          <form action="/auth/signout" method="post">
            <button className="nav" type="submit">Sign out</button>
          </form>
        )}
      </div>
    </header>
  );
}
