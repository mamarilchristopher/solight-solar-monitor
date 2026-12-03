import { redirect } from "next/navigation";
import { BrandBar } from "@/components/BrandBar";
import { isDemoMode } from "@/lib/env";
import { supabaseAdmin, supabaseServer } from "@/lib/supabase/server";
import { addBrandAccount, assignPlant, createClientAction, invite, removeMember, saveTariff } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin · SoLight Solar Monitor" };

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const { ok, err } = await searchParams;
  if (isDemoMode()) {
    return (
      <>
        <BrandBar mode="demo" updatedAt={null} isStaff />
        <main className="wrap pad">
          <h1>Admin</h1>
          <p className="msg err" style={{ marginTop: 12 }}>Admin needs the Supabase database. The app is running in demo mode because the Supabase settings are not set yet.</p>
        </main>
      </>
    );
  }
  const sb = await supabaseServer();
  const { data: isAdmin } = await sb.rpc("is_staff_admin");
  if (isAdmin !== true) redirect("/");

  const [{ data: clients }, { data: plants }, { data: accounts }, { data: tariff }, { data: members }] = await Promise.all([
    sb.from("clients").select("*").order("name"),
    sb.from("plants").select("*, clients(name), brand_accounts(label, brand)").order("name"),
    sb.from("brand_accounts").select("id, label, brand, api_url, key_id, secret_env, enabled, last_polled_at, last_error").order("label"),
    sb.from("settings").select("value").eq("key", "tariff").maybeSingle(),
    sb.from("memberships").select("user_id, client_id, role, created_at, clients(name)").order("created_at"),
  ]);
  // Emails live in auth.users, which only the service role can read.
  const { data: users } = await supabaseAdmin().auth.admin.listUsers({ perPage: 1000 });
  const emailOf = new Map((users?.users ?? []).map((u) => [u.id, u.email ?? u.id]));
  const t = (tariff?.value ?? {}) as Row;
  const cl = (clients ?? []) as Row[];

  return (
    <>
      <BrandBar mode="live" updatedAt={null} isStaff isAdmin />
      <main className="wrap pad admin">
        <h1>Admin</h1>
        {ok && <p className="msg ok">{ok}</p>}
        {err && <p className="msg err">{err}</p>}

        <section className="card">
          <h2>Plants</h2>
          <p className="sub">New plants appear here automatically after the first poll of a linked brand account. Assign each one to a client so they can see it.</p>
          <div className="tbl">
            <table>
              <thead><tr><th>Plant</th><th>Source</th><th>kWp</th><th>Client</th><th>Panel tilt / facing</th><th>Rates ₱/kWh (import, export)</th><th>Price ₱ / installed</th><th /></tr></thead>
              <tbody>
                {((plants ?? []) as Row[]).map((p) => (
                  <tr key={p.id}>
                    <td><b>{p.name}</b><div className="sub">{p.place}</div></td>
                    <td>{p.brand_accounts?.label}<div className="sub">ID {p.brand_plant_id}</div></td>
                    <td>{Number(p.capacity_kwp).toFixed(2)}</td>
                    <td colSpan={5}>
                      <form action={assignPlant} className="inline">
                        <input type="hidden" name="id" value={p.id} />
                        <select name="client_id" defaultValue={p.client_id ?? ""} aria-label="Client">
                          <option value="">Unassigned (staff only)</option>
                          {cl.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select>
                        <input name="tilt_deg" type="number" step="1" min="0" max="90" defaultValue={p.tilt_deg ?? 10} aria-label="Tilt degrees" title="Tilt in degrees" />
                        <select name="azimuth_deg" defaultValue={String(p.azimuth_deg ?? 0)} aria-label="Facing">
                          <option value="0">South</option><option value="-45">South-east</option><option value="45">South-west</option>
                          <option value="-90">East</option><option value="90">West</option><option value="180">North</option>
                        </select>
                        <input name="import_rate_php" type="number" step="0.01" placeholder={String(t.import_rate_php ?? 13)} defaultValue={p.import_rate_php ?? ""} aria-label="Import rate" />
                        <input name="export_rate_php" type="number" step="0.01" placeholder={String(t.export_rate_php ?? 6.5)} defaultValue={p.export_rate_php ?? ""} aria-label="Export rate" />
                        <input name="system_price_php" type="number" step="1000" placeholder="System price" defaultValue={p.system_price_php ?? ""} aria-label="System price" />
                        <input name="install_date" type="date" defaultValue={p.install_date ?? ""} aria-label="Install date" />
                        <button className="btn ghost" type="submit">Save</button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <div className="grid2">
          <section className="card">
            <h2>Clients</h2>
            <ul className="list">{cl.map((c) => <li key={c.id}><b>{c.name}</b> <span className="sub">{c.contact_email}</span></li>)}</ul>
            <form action={createClientAction} className="form">
              <label>Client name<input name="name" required placeholder="e.g. Dela Cruz Residence" /></label>
              <label>Contact email (optional)<input name="contact_email" type="email" /></label>
              <button className="btn" type="submit">Add client</button>
            </form>
          </section>

          <section className="card">
            <h2>People with access</h2>
            <ul className="list">
              {((members ?? []) as Row[]).map((m) => (
                <li key={`${m.user_id}-${m.client_id}`}>
                  <b>{emailOf.get(m.user_id)}</b> <span className="sub">{label(m.role)}{m.clients?.name ? ` · ${m.clients.name}` : ""}</span>
                  <form action={removeMember} style={{ display: "inline" }}>
                    <input type="hidden" name="user_id" value={m.user_id} />
                    <input type="hidden" name="client_id" value={m.client_id ?? ""} />
                    <button className="link" type="submit">Remove</button>
                  </form>
                </li>
              ))}
            </ul>
            <form action={invite} className="form">
              <label>Email<input name="email" type="email" required /></label>
              <label>Access
                <select name="role" defaultValue="client_owner">
                  <option value="client_owner">Client owner (sees their systems, can invite family)</option>
                  <option value="client_viewer">Client viewer (sees their systems)</option>
                  <option value="staff_tech">SoLight technician (sees all systems)</option>
                  <option value="staff_admin">SoLight admin (everything, including this page)</option>
                </select>
              </label>
              <label>Client (for client roles)
                <select name="client_id" defaultValue="">
                  <option value="">None (staff)</option>
                  {cl.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
              <button className="btn" type="submit">Send invite</button>
            </form>
          </section>
        </div>

        <div className="grid2">
          <section className="card">
            <h2>Electricity rates</h2>
            <p className="sub">Default rates for savings. A plant&apos;s own rates (above) win. Update monthly from the Meralco rate schedule.</p>
            <form action={saveTariff} className="form">
              <label>Import rate, ₱ per kWh<input name="import_rate_php" type="number" step="0.01" required defaultValue={t.import_rate_php ?? 13} /></label>
              <label>Export (net-metering) rate, ₱ per kWh<input name="export_rate_php" type="number" step="0.01" required defaultValue={t.export_rate_php ?? 6.5} /></label>
              <button className="btn" type="submit">Save rates</button>
            </form>
          </section>

          <section className="card">
            <h2>Inverter cloud accounts</h2>
            <p className="sub">The API secret is never stored here. Put it in Vercel as an environment variable and enter that variable&apos;s name.</p>
            <ul className="list">
              {((accounts ?? []) as Row[]).map((a) => (
                <li key={a.id}>
                  <b>{a.label}</b> <span className="sub">{a.brand} · key {a.key_id ? `${String(a.key_id).slice(0, 4)}…` : "none"} · secret in {a.secret_env ?? "n/a"}</span>
                  <div className={a.last_error ? "msg err" : "sub"}>{a.last_error ? `Last error: ${a.last_error}` : a.last_polled_at ? `Last poll ${new Date(a.last_polled_at).toLocaleString("en-PH", { timeZone: "Asia/Manila" })}` : "Not polled yet"}</div>
                </li>
              ))}
            </ul>
            <form action={addBrandAccount} className="form">
              <label>Label<input name="label" required placeholder="SoLight SolisCloud" /></label>
              <label>Brand
                <select name="brand" defaultValue="solis"><option value="solis">Solis (SolisCloud)</option><option value="mock">Mock (test data)</option></select>
              </label>
              <label>API URL<input name="api_url" defaultValue="https://www.soliscloud.com:13333" /></label>
              <label>KeyID<input name="key_id" autoComplete="off" /></label>
              <label>Secret env var name<input name="secret_env" defaultValue="SOLIS_KEY_SECRET" pattern="[A-Z][A-Z0-9_]*" /></label>
              <button className="btn" type="submit">Add account</button>
            </form>
          </section>
        </div>
      </main>
    </>
  );
}

function label(role: string) {
  return ({ staff_admin: "SoLight admin", staff_tech: "SoLight technician", client_owner: "Client owner", client_viewer: "Client viewer" } as Record<string, string>)[role] ?? role;
}
