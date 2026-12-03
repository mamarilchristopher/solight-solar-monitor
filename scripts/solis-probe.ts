/**
 * Prints the raw SolisCloud field names and units for your plants, so the
 * adapter's field choices can be checked against a real account.
 *
 *   SOLIS_KEY_ID=... SOLIS_KEY_SECRET=... npm run solis:probe
 *
 * Reads the secret from the environment only and never prints it.
 */
import { SolisClient } from "../src/lib/adapters/solis/client";
import { toSnapshot } from "../src/lib/adapters/solis/adapter";

async function main() {
  const keyId = process.env.SOLIS_KEY_ID;
  const keySecret = process.env.SOLIS_KEY_SECRET;
  if (!keyId || !keySecret) throw new Error("Set SOLIS_KEY_ID and SOLIS_KEY_SECRET in your shell first.");
  const c = new SolisClient({ apiUrl: process.env.SOLIS_API_URL || "https://www.soliscloud.com:13333", keyId, keySecret });

  const list = await c.pageAll<Record<string, unknown>>("/v1/api/userStationList", {});
  console.log(`\n${list.length} plant(s) on this account\n`);
  for (const r of list.slice(0, 3)) {
    console.log(`--- userStationList: ${r.stationName} (id ${r.id})`);
    console.log(Object.keys(r).sort().join(", "));
    const d = (await c.post<Record<string, unknown>>("/v1/api/stationDetail", { id: r.id })) ?? {};
    const keys = Object.keys(d).filter((k) => /power|energy|psum|load|grid|battery|capacity/i.test(k) && !k.endsWith("Str")).sort();
    console.log("--- stationDetail power/energy fields:");
    for (const k of keys) console.log(`  ${k} = ${JSON.stringify(d[k])} ${d[`${k}Str`] ?? ""}`);
    console.log("--- as the app reads it:");
    console.log(toSnapshot(String(r.id), { ...r, ...d }));
  }
  console.log(`\n${c.calls} API calls made.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
