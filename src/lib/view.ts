/** What the dashboard renders. Built from the database (live) or the simulator (demo). */

import type { StatusLevel } from "./metrics";

export interface SeriesPoint {
  /** Hours since Manila midnight, e.g. 13.5 */
  t: number;
  pvKw: number | null;
  loadKw: number | null;
  gridKw: number | null;
  expectedKw: number;
  irradiance: number;
  /** false for future points that only carry the forecast */
  measured: boolean;
}

export interface DayPoint {
  date: string;
  pvKwh: number;
  yieldPerKwp: number;
  today?: boolean;
}

export interface AlertView {
  level: StatusLevel;
  title: string;
  detail: string;
  plantId?: string;
}

export interface PlantView {
  id: string;
  name: string;
  place: string;
  clientId: string;
  clientName: string;
  brand: string;
  kwp: number;
  batteryKwh: number | null;
  inverterCount: number;
  pricephp: number | null;
  installDate: string | null;
  importRate: number;
  exportRate: number;
  status: { level: StatusLevel; label: string };
  updatedAt: string | null;
  now: { pvKw: number; loadKw: number | null; gridKw: number | null; batterySoc: number | null };
  today: {
    pvKwh: number;
    expectedKwh: number;
    loadKwh: number;
    importKwh: number;
    exportKwh: number;
    chargeKwh: number;
    dischargeKwh: number;
    poaKwhM2: number;
    pr: number | null;
    savingsPhp: number;
  };
  weather: { sky: string; tempC: number | null; cloudPct: number | null; irradiance: number | null } | null;
  series: SeriesPoint[];
  days30: DayPoint[];
  lifetime: { months: number; pvKwh: number; savingsPhp: number } | null;
}

export interface DashboardData {
  mode: "demo" | "live";
  viewer: { name: string; isStaff: boolean; clientIds: string[] };
  /** Plant shown in detail (the only one with series and days30 filled in live mode). */
  selectedId: string;
  generatedAt: string;
  nowHour: number;
  plants: PlantView[];
  alerts: AlertView[];
}
