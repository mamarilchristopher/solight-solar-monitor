import type {
  AlarmInfo,
  BrandAdapter,
  BrandCredentials,
  DailyEnergy,
  DeviceInfo,
  PlantInfo,
  PlantSnapshot,
  SnapshotOptions,
} from "../types";
import { SolisClient } from "./client";
import { num, pickEnergy, pickPower } from "./units";
import { manilaDate } from "@/lib/time";

/**
 * SolisCloud adapter.
 *
 * Field names follow the SolisCloud Platform API V2 docs and the open-source
 * clients (hultenvp/solis-sensor, jouwdan/soliscloud). Solis varies some names
 * by account type, so each value tries a few candidates.
 * VERIFY: when the real key arrives, run `npm run solis:probe` and confirm the
 * grid, load and battery fields below against a known plant.
 */

type Rec = Record<string, unknown>;

const P = {
  stationList: "/v1/api/userStationList",
  stationDetail: "/v1/api/stationDetail",
  stationMonth: "/v1/api/stationMonth",
  inverterList: "/v1/api/inverterList",
  collectorList: "/v1/api/collectorList",
  alarmList: "/v1/api/alarmList",
} as const;

export class SolisAdapter implements BrandAdapter {
  readonly brand = "solis" as const;
  readonly client: SolisClient;

  constructor(creds: BrandCredentials, client?: SolisClient) {
    if (!client && (!creds.keyId || !creds.keySecret)) {
      throw new Error("SolisAdapter needs a KeyID and KeySecret");
    }
    this.client =
      client ??
      new SolisClient({
        apiUrl: creds.apiUrl || "https://www.soliscloud.com:13333",
        keyId: creds.keyId!,
        keySecret: creds.keySecret!,
      });
  }

  private stations?: Promise<Rec[]>;
  private stationList(): Promise<Rec[]> {
    // One poll reuses the same list for plants and snapshots.
    this.stations ??= this.client.pageAll<Rec>(P.stationList, {});
    return this.stations;
  }

  async listPlants(): Promise<PlantInfo[]> {
    const rows = await this.stationList();
    return rows.map((r) => ({
      brandPlantId: String(r.id),
      name: String(r.stationName ?? r.sno ?? r.id),
      capacityKwp: capacityKwp(r),
      batteryKwh: num(r.batteryCapacity) ?? undefined,
      latitude: num(r.latitude) ?? undefined,
      longitude: num(r.longitude) ?? undefined,
      address: [r.addr, r.cityStr, r.regionStr].filter(Boolean).join(", ") || undefined,
      timezone: "Asia/Manila",
    }));
  }

  async getSnapshots(opts: SnapshotOptions = {}): Promise<PlantSnapshot[]> {
    const rows = await this.stationList();
    const out: PlantSnapshot[] = [];
    for (const r of rows) {
      const id = String(r.id);
      // The list carries PV power and today's yield. Grid, load and battery
      // usually need stationDetail, fetched only when the list lacks them.
      const needDetail = r.gridPurchasedTodayEnergy === undefined && r.homeLoadTodayEnergy === undefined;
      if (!needDetail) {
        out.push(toSnapshot(id, r));
        continue;
      }
      if (opts.deadline && Date.now() > opts.deadline) {
        opts.onError?.(id, new Error("skipped: poll time budget used up"));
        continue;
      }
      try {
        const d = (await this.client.post<Rec>(P.stationDetail, { id: r.id })) ?? {};
        out.push(toSnapshot(id, { ...r, ...d }));
      } catch (e) {
        // Skip this plant rather than write partial totals; the others still go through.
        opts.onError?.(id, e);
      }
    }
    return out;
  }

  async getDailyHistory(brandPlantId: string, from: string, to: string): Promise<DailyEnergy[]> {
    const months = monthsBetween(from, to);
    const out: DailyEnergy[] = [];
    for (const month of months) {
      const data = await this.client.post<Rec[] | Rec>(P.stationMonth, {
        id: brandPlantId,
        money: "PHP",
        month,
        timeZone: 8,
      });
      const rows = (Array.isArray(data) ? data : ((data?.records as Rec[]) ?? [])) as Rec[];
      for (const r of rows) {
        const date = String(r.dateStr ?? r.date ?? "").slice(0, 10);
        if (!date || date < from || date > to) continue;
        out.push({
          date,
          pvKwh: pickEnergy(r, "energy", "produceEnergy"),
          loadKwh: pickEnergy(r, "homeLoadEnergy", "consumeEnergy"),
          importKwh: pickEnergy(r, "gridPurchasedEnergy", "buyEnergy"),
          exportKwh: pickEnergy(r, "gridSellEnergy", "sellEnergy"),
          chargeKwh: pickEnergy(r, "batteryChargeEnergy"),
          dischargeKwh: pickEnergy(r, "batteryDischargeEnergy"),
        });
      }
    }
    return out;
  }

  async listDevices(brandPlantId: string): Promise<DeviceInfo[]> {
    const inv = await this.client.pageAll<Rec>(P.inverterList, { stationId: brandPlantId });
    const col = await this.client.pageAll<Rec>(P.collectorList, { stationId: brandPlantId });
    return [
      ...inv.map((r) => ({
        brandDeviceId: String(r.id),
        brandPlantId,
        kind: "inverter" as const,
        serial: String(r.sn ?? r.id),
        model: (r.machine ?? r.productModel) as string | undefined,
        online: Number(r.state) === 1,
      })),
      ...col.map((r) => ({
        brandDeviceId: String(r.id),
        brandPlantId,
        kind: "datalogger" as const,
        serial: String(r.sn ?? r.id),
        model: r.model as string | undefined,
        online: Number(r.state) === 1,
      })),
    ];
  }

  async listAlarms(sinceHours: number): Promise<AlarmInfo[]> {
    const end = Date.now();
    const begin = end - sinceHours * 3_600_000;
    const rows = await this.client.pageAll<Rec>(P.alarmList, {
      alarmBeginTime: manilaDate(new Date(begin)),
      alarmEndTime: manilaDate(new Date(end)),
    });
    return rows.map((r) => ({
      brandAlarmId: String(r.id),
      brandPlantId: String(r.stationId),
      deviceSerial: (r.alarmDeviceSn as string) ?? undefined,
      code: r.alarmCode !== undefined ? String(r.alarmCode) : undefined,
      message: String(r.alarmMsg ?? r.alarmCode ?? "Alarm"),
      severity: Number(r.alarmLevel) >= 3 ? "critical" : Number(r.alarmLevel) === 2 ? "warning" : "info",
      startedAt: msToIso(r.alarmBeginTime) ?? new Date().toISOString(),
      clearedAt: Number(r.state) === 2 ? (msToIso(r.alarmEndTime) ?? undefined) : undefined,
    }));
  }
}

function capacityKwp(r: Rec): number {
  const v = num(r.capacity) ?? 0;
  const u = String(r.capacityStr ?? "kWp").toLowerCase();
  return u.startsWith("mw") ? v * 1000 : u === "wp" || u === "w" ? v / 1000 : v;
}

function msToIso(v: unknown): string | null {
  const n = num(v);
  return n ? new Date(n).toISOString() : null;
}

export function toSnapshot(id: string, r: Rec): PlantSnapshot {
  const ts = num(r.dataTimestamp);
  // Solis grid power "psum": positive when exporting on most accounts; we store import as positive.
  const psum = pickPower(r, "psum", "gridPower");
  const batt = pickPower(r, "batteryPower");
  return {
    brandPlantId: id,
    measuredAt: ts ? new Date(ts).toISOString() : new Date().toISOString(),
    online: Number(r.state ?? 1) !== 2,
    pvKw: pickPower(r, "power", "pac"),
    loadKw: pickPower(r, "familyLoadPower", "totalLoadPower", "loadPower"),
    gridKw: psum === null ? null : -psum,
    batteryKw: batt,
    batterySoc: num(r.batteryPercent) ?? num(r.batteryCapacitySoc),
    today: {
      date: manilaDate(ts ? new Date(ts) : new Date()),
      pvKwh: pickEnergy(r, "dayEnergy", "eToday"),
      loadKwh: pickEnergy(r, "homeLoadTodayEnergy", "homeLoadEnergy"),
      importKwh: pickEnergy(r, "gridPurchasedTodayEnergy", "gridPurchasedDayEnergy"),
      exportKwh: pickEnergy(r, "gridSellTodayEnergy", "gridSellDayEnergy"),
      chargeKwh: pickEnergy(r, "batteryTodayChargeEnergy", "batteryChargeTodayEnergy"),
      dischargeKwh: pickEnergy(r, "batteryTodayDischargeEnergy", "batteryDischargeTodayEnergy"),
    },
  };
}

function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  const ey = Number(to.slice(0, 4));
  const em = Number(to.slice(5, 7));
  while (y < ey || (y === ey && m <= em)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}
