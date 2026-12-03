/** Central env access. Demo mode = no Supabase configured: simulated plants, no login. */
export const env = {
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
  supabaseAnonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
  siteUrl: process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000",
  importRate: Number(process.env.DEFAULT_IMPORT_RATE ?? 13),
  exportRate: Number(process.env.DEFAULT_EXPORT_RATE ?? 6.5),
};

export const isDemoMode = () => !env.supabaseUrl || !env.supabaseAnonKey;

/** Server-only values. Never import this from a client component. */
export function serverEnv() {
  return {
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY ?? "",
    cronSecret: process.env.CRON_SECRET ?? "",
  };
}
