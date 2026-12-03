/**
 * Open-Meteo (free, no key). Hourly sunlight on the tilted panel plane (GTI),
 * cloud cover, temperature and rain for each plant location, in Manila time.
 * The poller caches it per plant for 1 hour, so this runs ~24 times a day per site.
 */
export interface WeatherHour {
  ts: string; // ISO UTC
  tempC: number | null;
  cloudPct: number | null;
  gtiWm2: number | null;
  rainMm: number | null;
  code: number | null;
}

/**
 * The free api.open-meteo.com is for non-commercial use. For commercial use set
 * OPEN_METEO_API_KEY (and OPEN_METEO_BASE_URL if needed); the key is sent as `apikey`
 * to customer-api.open-meteo.com. Weather data: Open-Meteo.com, CC BY 4.0.
 */
export function openMeteoBase(env: Record<string, string | undefined> = process.env): { base: string; apiKey?: string } {
  const apiKey = env.OPEN_METEO_API_KEY || undefined;
  const base = (env.OPEN_METEO_BASE_URL || (apiKey ? "https://customer-api.open-meteo.com" : "https://api.open-meteo.com")).replace(/\/+$/, "");
  return { base, apiKey };
}

export function openMeteoUrl(lat: number, lon: number, tilt = 10, azimuth = 0, cfg = openMeteoBase()): string {
  const q = new URLSearchParams({
    latitude: lat.toFixed(4),
    longitude: lon.toFixed(4),
    hourly: "temperature_2m,cloud_cover,global_tilted_irradiance,precipitation,weather_code",
    tilt: String(tilt),
    azimuth: String(azimuth),
    timezone: "Asia/Manila",
    past_days: "1",
    forecast_days: "2",
  });
  if (cfg.apiKey) q.set("apikey", cfg.apiKey);
  return `${cfg.base}/v1/forecast?${q}`;
}

type Hourly = { time: string[]; [k: string]: (number | null)[] | string[] };

/** Open-Meteo returns local times without offset ("2026-12-03T13:00"); Manila is always +08:00. */
export function parseOpenMeteo(json: { hourly?: Hourly }): WeatherHour[] {
  const h = json.hourly;
  if (!h?.time) return [];
  const col = (k: string, i: number) => {
    const v = (h[k] as (number | null)[] | undefined)?.[i];
    return typeof v === "number" ? v : null;
  };
  return h.time.map((t, i) => ({
    ts: new Date(`${t}:00+08:00`).toISOString(),
    tempC: col("temperature_2m", i),
    cloudPct: col("cloud_cover", i),
    gtiWm2: col("global_tilted_irradiance", i),
    rainMm: col("precipitation", i),
    code: col("weather_code", i),
  }));
}

export async function fetchWeather(lat: number, lon: number, tilt?: number, azimuth?: number, fetchImpl: typeof fetch = fetch): Promise<WeatherHour[]> {
  const res = await fetchImpl(openMeteoUrl(lat, lon, tilt, azimuth), { cache: "no-store", signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
  return parseOpenMeteo(await res.json());
}

/** Plane-of-array insolation (kWh/m²) for one Manila day from hourly GTI (W/m², hour-average). */
export function dailyPoaKwhM2(hours: WeatherHour[], dayStartUtc: Date, upTo: Date): number {
  const start = dayStartUtc.getTime();
  const end = Math.min(start + 86_400_000, upTo.getTime());
  let wh = 0;
  for (const h of hours) {
    // Open-Meteo GTI at ts is the average over the hour ending at ts.
    const t = new Date(h.ts).getTime();
    const from = t - 3_600_000;
    if (t <= start || from >= end) continue;
    const frac = (Math.min(t, end) - Math.max(from, start)) / 3_600_000;
    wh += (h.gtiWm2 ?? 0) * frac;
  }
  return wh / 1000;
}

/** Irradiance at a moment, linearly interpolated between hourly values. */
export function irradianceAt(hours: WeatherHour[], at: Date): number | null {
  const t = at.getTime();
  // Treat each hourly average as the value at the middle of its hour.
  const pts = hours.filter((h) => h.gtiWm2 !== null).map((h) => [new Date(h.ts).getTime() - 1_800_000, h.gtiWm2 as number] as const);
  for (let i = 1; i < pts.length; i++) {
    const [t0, v0] = pts[i - 1];
    const [t1, v1] = pts[i];
    if (t >= t0 && t <= t1) return v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
  }
  return null;
}
