import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { contentMd5, gmtDate, signSolisRequest } from "@/lib/adapters/solis/sign";
import { pickEnergy, pickPower, toKw, toKwh } from "@/lib/adapters/solis/units";
import { SolisApiError, SolisClient } from "@/lib/adapters/solis/client";
import { toSnapshot } from "@/lib/adapters/solis/adapter";

describe("Solis signing", () => {
  it("matches the published Content-MD5 test vector", () => {
    expect(contentMd5('{"pageNo":1,"pageSize":10}')).toBe("kxdxk7rbAsrzSIWgEwhH4w==");
  });

  it("builds the exact string to sign and headers", () => {
    const now = new Date("2026-12-03T06:00:00Z");
    const r = signSolisRequest("TEST_KEY_ID", "test-secret-not-real", "/v1/api/userStationList", { pageNo: 1, pageSize: 10 }, now);
    expect(r.body).toBe('{"pageNo":1,"pageSize":10}');
    expect(r.headers["Content-Type"]).toBe("application/json");
    expect(r.headers.Date).toBe("Thu, 03 Dec 2026 06:00:00 GMT");
    const expected = createHmac("sha1", "test-secret-not-real")
      .update(`POST\nkxdxk7rbAsrzSIWgEwhH4w==\napplication/json\nThu, 03 Dec 2026 06:00:00 GMT\n/v1/api/userStationList`)
      .digest("base64");
    expect(r.headers.Authorization).toBe(`API TEST_KEY_ID:${expected}`);
    expect(gmtDate(now)).toMatch(/GMT$/);
  });
});

describe("Solis units", () => {
  it("converts power and energy units", () => {
    expect(toKw(3200, "W")).toBeCloseTo(3.2);
    expect(toKw(1.5, "MW")).toBe(1500);
    expect(toKwh(0.85, "MWh")).toBe(850);
    expect(toKwh(12, undefined)).toBe(12);
    expect(toKw("", "kW")).toBeNull();
  });
  it("picks the first present field with its unit", () => {
    const rec = { pac: 4100, pacStr: "W", dayEnergy: 1.2, dayEnergyStr: "MWh" };
    expect(pickPower(rec, "power", "pac")).toBeCloseTo(4.1);
    expect(pickEnergy(rec, "dayEnergy")).toBe(1200);
    expect(pickEnergy(rec, "missing")).toBeNull();
  });
});

describe("Solis snapshot mapping", () => {
  it("stores grid import as positive", () => {
    const s = toSnapshot("1", { power: 10, powerStr: "kW", psum: -2, psumStr: "kW", familyLoadPower: 12, familyLoadPowerStr: "kW", dayEnergy: 30, dayEnergyStr: "kWh", dataTimestamp: Date.parse("2026-12-03T04:00:00Z") });
    expect(s.gridKw).toBe(2);
    expect(s.loadKw).toBe(12);
    expect(s.today.pvKwh).toBe(30);
    expect(s.today.date).toBe("2026-12-03");
  });
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("SolisClient", () => {
  it("retries 502s with backoff, then unwraps data", async () => {
    const sleeps: number[] = [];
    let n = 0;
    const c = new SolisClient({
      apiUrl: "https://example.test",
      keyId: "k",
      keySecret: "s",
      minIntervalMs: 0,
      sleep: async (ms) => void sleeps.push(ms),
      fetchImpl: (async () => (++n < 3 ? json(502, {}) : json(200, { success: true, code: "0", data: { ok: 1 } }))) as typeof fetch,
    });
    await expect(c.post("/v1/api/x")).resolves.toEqual({ ok: 1 });
    expect(n).toBe(3);
    expect(sleeps).toEqual([2000, 4000]);
  });

  it("throws on an API error code without retrying", async () => {
    let n = 0;
    const c = new SolisClient({ apiUrl: "https://e.test", keyId: "k", keySecret: "s", minIntervalMs: 0, sleep: async () => {}, fetchImpl: (async () => (n++, json(200, { success: false, code: "Z0001", msg: "sign error" }))) as typeof fetch });
    await expect(c.post("/v1/api/x")).rejects.toBeInstanceOf(SolisApiError);
    expect(n).toBe(1);
  });

  it("runs calls one at a time with the minimum gap", async () => {
    const starts: number[] = [];
    let active = 0;
    let maxActive = 0;
    const c = new SolisClient({
      apiUrl: "https://e.test",
      keyId: "k",
      keySecret: "s",
      minIntervalMs: 30,
      fetchImpl: (async () => {
        starts.push(Date.now());
        maxActive = Math.max(maxActive, ++active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        return json(200, { success: true, data: 1 });
      }) as typeof fetch,
    });
    await Promise.all([c.post("/a"), c.post("/b"), c.post("/c")]);
    expect(maxActive).toBe(1);
    expect(starts[2] - starts[0]).toBeGreaterThanOrEqual(55);
    expect(c.calls).toBe(3);
  });

  it("pages through list endpoints", async () => {
    const pages: number[] = [];
    const c = new SolisClient({
      apiUrl: "https://e.test", keyId: "k", keySecret: "s", minIntervalMs: 0,
      fetchImpl: (async (_u: string, init: RequestInit) => {
        const { pageNo } = JSON.parse(String(init.body));
        pages.push(pageNo);
        const records = Array.from({ length: pageNo < 3 ? 100 : 20 }, (_, i) => ({ id: `${pageNo}-${i}` }));
        return json(200, { success: true, data: { page: { records, total: 220 } } });
      }) as unknown as typeof fetch,
    });
    const all = await c.pageAll("/v1/api/userStationList");
    expect(all).toHaveLength(220);
    expect(pages).toEqual([1, 2, 3]);
  });
});

describe("Solis snapshots resilience", () => {
  it("skips a plant whose detail fails and keeps the rest", async () => {
    const { SolisAdapter } = await import("@/lib/adapters/solis/adapter");
    const client = {
      pageAll: async () => [{ id: "a" }, { id: "b" }],
      post: async (_p: string, body: { id: string }) => {
        if (body.id === "a") throw new Error("502");
        return { power: 5, powerStr: "kW", dayEnergy: 10, dayEnergyStr: "kWh" };
      },
    } as unknown as SolisClient;
    const errors: string[] = [];
    const snaps = await new SolisAdapter({ accountId: "x", brand: "solis" }, client).getSnapshots({ onError: (id) => void errors.push(id) });
    expect(snaps.map((s) => s.brandPlantId)).toEqual(["b"]);
    expect(errors).toEqual(["a"]);
  });

  it("times out a hung request", async () => {
    const c = new SolisClient({
      apiUrl: "https://e.test", keyId: "k", keySecret: "s", minIntervalMs: 0, maxRetries: 0, timeoutMs: 20, sleep: async () => {},
      fetchImpl: ((_u: string, init: RequestInit) => new Promise((_r, rej) => init.signal?.addEventListener("abort", () => rej(new Error("aborted"))))) as unknown as typeof fetch,
    });
    await expect(c.post("/x")).rejects.toThrow(/Network error/);
  });
});
