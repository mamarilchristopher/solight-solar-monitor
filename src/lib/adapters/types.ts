/**
 * Brand-neutral data model. Every inverter brand adapter converts its own API
 * responses into these shapes, so the poller, database and dashboard never
 * need to know which brand a plant uses.
 *
 * Units are fixed: power in kW, energy in kWh, percentages 0-100.
 */

export type Brand = "solis" | "mock" | "huawei" | "growatt" | "sungrow" | "deye";

export interface BrandCredentials {
  /** Row id in brand_accounts. */
  accountId: string;
  brand: Brand;
  apiUrl?: string;
  keyId?: string;
  keySecret?: string;
}

export interface PlantInfo {
  brandPlantId: string;
  name: string;
  capacityKwp: number;
  batteryKwh?: number;
  latitude?: number;
  longitude?: number;
  address?: string;
  timezone?: string;
}

/** One live snapshot of a plant. Null means the brand did not report it. */
export interface PlantSnapshot {
  brandPlantId: string;
  /** When the brand says the data was measured (ISO). */
  measuredAt: string;
  online: boolean;
  pvKw: number | null;
  loadKw: number | null;
  /** Positive = importing from grid, negative = exporting. */
  gridKw: number | null;
  /** Positive = discharging, negative = charging. */
  batteryKw: number | null;
  batterySoc: number | null;
  today: DailyEnergy;
}

export interface DailyEnergy {
  /** Local calendar date YYYY-MM-DD (Asia/Manila). */
  date: string;
  pvKwh: number | null;
  loadKwh: number | null;
  importKwh: number | null;
  exportKwh: number | null;
  chargeKwh: number | null;
  dischargeKwh: number | null;
}

export interface DeviceInfo {
  brandDeviceId: string;
  brandPlantId: string;
  kind: "inverter" | "datalogger" | "meter" | "battery";
  serial: string;
  model?: string;
  online: boolean;
  warrantyEnd?: string;
}

export interface AlarmInfo {
  brandAlarmId: string;
  brandPlantId: string;
  deviceSerial?: string;
  code?: string;
  message: string;
  severity: "critical" | "warning" | "info";
  startedAt: string;
  clearedAt?: string;
}

export interface SnapshotOptions {
  deadline?: number;
  onError?: (brandPlantId: string, error: unknown) => void;
}

export interface BrandAdapter {
  readonly brand: Brand;
  listPlants(): Promise<PlantInfo[]>;
  /**
   * Bulk live data for all plants on the account, in as few calls as possible.
   * A plant that fails, or is not reached before `deadline` (epoch ms), is left out
   * (reported through `onError`) so the rest of the fleet is still written.
   */
  getSnapshots(opts?: SnapshotOptions): Promise<PlantSnapshot[]>;
  /** Daily totals for one plant over a date range (inclusive, YYYY-MM-DD). */
  getDailyHistory(brandPlantId: string, from: string, to: string): Promise<DailyEnergy[]>;
  listDevices(brandPlantId: string): Promise<DeviceInfo[]>;
  /** Alarms active now or started within the last `sinceHours`. */
  listAlarms(sinceHours: number): Promise<AlarmInfo[]>;
}
