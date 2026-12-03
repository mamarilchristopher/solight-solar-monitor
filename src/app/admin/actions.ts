"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { env } from "@/lib/env";
import { supabaseAdmin, supabaseServer } from "@/lib/supabase/server";

/** Every action re-checks admin rights on the server; the page check alone is not enough. */
async function requireAdmin() {
  const sb = await supabaseServer();
  const { data: claims } = await sb.auth.getClaims();
  const { data: isAdmin } = await sb.rpc("is_staff_admin");
  if (isAdmin !== true || !claims?.claims?.sub) redirect("/");
  return { sb, actor: claims.claims.sub as string };
}

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const numOrNull = (f: FormData, k: string) => (str(f, k) === "" ? null : Number(str(f, k)));
const done = (ok: string): never => {
  revalidatePath("/admin");
  redirect(`/admin?ok=${encodeURIComponent(ok)}`);
};
const fail = (err: string): never => redirect(`/admin?err=${encodeURIComponent(err)}`);

async function audit(actor: string, action: string, detail: object) {
  await supabaseAdmin().from("audit_log").insert({ actor, action, detail });
}

export async function createClientAction(f: FormData) {
  const { sb, actor } = await requireAdmin();
  const name = str(f, "name");
  if (!name) fail("Client name is required.");
  const { error } = await sb.from("clients").insert({ name, contact_email: str(f, "contact_email") || null });
  if (error) fail(error.message);
  await audit(actor, "client.create", { name });
  done(`Added client ${name}.`);
}

export async function assignPlant(f: FormData) {
  const { sb, actor } = await requireAdmin();
  const id = str(f, "id");
  const patch = {
    client_id: str(f, "client_id") || null,
    tilt_deg: numOrNull(f, "tilt_deg") ?? 10,
    azimuth_deg: numOrNull(f, "azimuth_deg") ?? 0,
    import_rate_php: numOrNull(f, "import_rate_php"),
    export_rate_php: numOrNull(f, "export_rate_php"),
    system_price_php: numOrNull(f, "system_price_php"),
    install_date: str(f, "install_date") || null,
  };
  const { error } = await sb.from("plants").update(patch).eq("id", id);
  if (error) fail(error.message);
  await audit(actor, "plant.update", { id, ...patch });
  done("Plant saved.");
}

export async function invite(f: FormData) {
  const { actor } = await requireAdmin();
  const email = str(f, "email").toLowerCase();
  const role = str(f, "role");
  const clientId = str(f, "client_id") || null;
  const staff = role.startsWith("staff");
  if (!email) fail("Email is required.");
  if (!["staff_admin", "staff_tech", "client_owner", "client_viewer"].includes(role)) fail("Pick an access level.");
  if (!staff && !clientId) fail("Pick the client this person belongs to.");

  const admin = supabaseAdmin();
  // Existing users get the new membership; new users get an invite email with a sign-in link.
  const { data: list } = await admin.auth.admin.listUsers({ perPage: 1000 });
  let user = list?.users.find((u) => u.email?.toLowerCase() === email);
  if (!user) {
    const { data, error } = await admin.auth.admin.inviteUserByEmail(email, { redirectTo: `${env.siteUrl}/auth/callback` });
    if (error) fail(error.message);
    user = data?.user ?? undefined;
    if (!user) fail("Invite failed. Try again.");
  }
  const { error } = await admin.from("memberships").insert({ user_id: user!.id, client_id: staff ? null : clientId, role, invited_by: actor });
  if (error) fail(error.code === "23505" ? "That person already has this access." : error.message);
  await audit(actor, "member.invite", { email, role, clientId });
  done(`Invited ${email}.`);
}

export async function removeMember(f: FormData) {
  const { actor } = await requireAdmin();
  const userId = str(f, "user_id");
  const clientId = str(f, "client_id") || null;
  if (userId === actor && !clientId) fail("You can't remove your own admin access.");
  let q = supabaseAdmin().from("memberships").delete().eq("user_id", userId);
  q = clientId ? q.eq("client_id", clientId) : q.is("client_id", null);
  const { error } = await q;
  if (error) fail(error.message);
  await audit(actor, "member.remove", { userId, clientId });
  done("Access removed.");
}

export async function saveTariff(f: FormData) {
  const { sb, actor } = await requireAdmin();
  const value = { import_rate_php: Number(str(f, "import_rate_php")), export_rate_php: Number(str(f, "export_rate_php")), source: "set in admin" };
  if (!(value.import_rate_php > 0) || !(value.export_rate_php >= 0)) fail("Enter valid rates.");
  const { error } = await sb.from("settings").upsert({ key: "tariff", value, updated_at: new Date().toISOString() });
  if (error) fail(error.message);
  await audit(actor, "tariff.update", value);
  done("Rates saved.");
}

export async function addBrandAccount(f: FormData) {
  const { sb, actor } = await requireAdmin();
  const row = {
    label: str(f, "label"),
    brand: str(f, "brand"),
    api_url: str(f, "api_url") || null,
    key_id: str(f, "key_id") || null,
    secret_env: str(f, "secret_env") || null,
  };
  if (row.secret_env && !/^(SOLIS|HUAWEI|GROWATT|SUNGROW|DEYE)_[A-Z0-9_]*SECRET$/.test(row.secret_env)) fail("The secret env var name must start with the brand and end in SECRET, like SOLIS_KEY_SECRET.");
  const { error } = await sb.from("brand_accounts").insert(row);
  if (error) fail(error.message);
  await audit(actor, "brand_account.create", { label: row.label, brand: row.brand });
  done(`Added ${row.label}. Plants appear after the next poll (within 5 minutes, daytime).`);
}
