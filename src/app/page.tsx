import { Suspense } from "react";
import { BrandBar } from "@/components/BrandBar";
import { Dashboard } from "@/components/Dashboard";
import { getDashboardData } from "@/lib/data";
import { DEMO_PLANTS } from "@/lib/demo";
import { isDemoMode } from "@/lib/env";
import { supabaseServer } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

type Search = Promise<{ plant?: string; as?: string }>;

export default async function Home({ searchParams }: { searchParams: Search }) {
  const { plant, as } = await searchParams;
  const data = await getDashboardData({ selectedId: plant, demoAs: as });
  const demo = data.mode === "demo";

  // Most recent fetch across the plants this viewer can see.
  const updatedAt = data.plants.reduce<string | null>((a, p) => (p.updatedAt && (!a || p.updatedAt > a) ? p.updatedAt : a), null);

  const viewAs = demo
    ? {
        value: as ?? "",
        options: [
          { value: "", label: "SoLight team (all clients)" },
          ...Array.from(new Map(DEMO_PLANTS.map((p) => [p.clientId, p.clientName]))).map(([value, label]) => ({ value, label: `Client: ${label}` })),
        ],
      }
    : undefined;

  let isAdmin = false;
  if (!isDemoMode() && data.viewer.isStaff) {
    const sb = await supabaseServer();
    const { data: admin } = await sb.rpc("is_staff_admin");
    isAdmin = admin === true;
  }

  // Default selection: the first plant needing attention for staff, else the first plant.
  const first = data.plants.find((p) => p.status.level !== "good") ?? data.plants[0];
  const selectedId = plant && data.plants.some((p) => p.id === plant) ? plant : first?.id ?? "";

  // Live mode loads the full day curve only for the selected plant, so fetch again if the default changed.
  const final = !demo && !plant && selectedId ? await getDashboardData({ selectedId }) : data;

  return (
    <>
      <BrandBar mode={data.mode} updatedAt={updatedAt} isStaff={data.viewer.isStaff} isAdmin={isAdmin} viewAs={viewAs} />
      {final.plants.length ? (
        <Suspense>
          <Dashboard data={final} selectedId={selectedId} />
        </Suspense>
      ) : (
        <main className="center">
          <div className="card" style={{ maxWidth: 460 }}>
            <h2>No systems linked yet</h2>
            <p className="sub">Your SoLight account is active, but no solar systems have been assigned to it. SoLight will link your system shortly. Questions? Message your SoLight project contact.</p>
          </div>
        </main>
      )}
    </>
  );
}
