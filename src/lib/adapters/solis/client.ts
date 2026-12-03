import { signSolisRequest } from "./sign";

/**
 * Low-level SolisCloud client.
 *
 * - One shared queue per process, at most 1 request per second, because Solis
 *   answers 502 when called faster and limits each key per endpoint.
 * - Retries 408/429/5xx with exponential backoff.
 * - Unwraps Solis's { success, code, msg, data } envelope and throws on errors.
 *
 * The browser never calls this. Only the server-side poller does.
 */

export class SolisApiError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "SolisApiError";
  }
}

type FetchLike = typeof fetch;

export interface SolisClientOptions {
  apiUrl: string;
  keyId: string;
  keySecret: string;
  minIntervalMs?: number;
  maxRetries?: number;
  /** Per-request timeout; a hung connection must not hold the poll. */
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class SolisClient {
  private readonly apiUrl: string;
  private readonly keyId: string;
  private readonly keySecret: string;
  private readonly minIntervalMs: number;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => Date;
  private queue: Promise<unknown> = Promise.resolve();
  private lastCallAt = 0;
  public calls = 0;

  constructor(opts: SolisClientOptions) {
    this.apiUrl = opts.apiUrl.replace(/\/+$/, "");
    this.keyId = opts.keyId;
    this.keySecret = opts.keySecret;
    this.minIntervalMs = opts.minIntervalMs ?? 1000;
    this.maxRetries = opts.maxRetries ?? 3;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? defaultSleep;
    this.now = opts.now ?? (() => new Date());
  }

  /** POST a signed request to a /v1/api/... path and return `data`. Calls run one at a time. */
  post<T = unknown>(path: string, payload: Record<string, unknown> = {}): Promise<T> {
    const run = this.queue.then(() => this.postNow<T>(path, payload));
    // Keep the chain alive even if this call fails.
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async postNow<T>(path: string, payload: Record<string, unknown>): Promise<T> {
    let attempt = 0;
    for (;;) {
      const wait = this.lastCallAt + this.minIntervalMs - Date.now();
      if (wait > 0) await this.sleep(wait);
      this.lastCallAt = Date.now();
      this.calls++;

      const { body, headers } = signSolisRequest(this.keyId, this.keySecret, path, payload, this.now());
      let res: Response;
      try {
        res = await this.fetchImpl(this.apiUrl + path, { method: "POST", headers, body, cache: "no-store", signal: AbortSignal.timeout(this.timeoutMs) });
      } catch (err) {
        if (attempt++ < this.maxRetries) {
          await this.sleep(1000 * 2 ** attempt);
          continue;
        }
        throw new SolisApiError(`Network error calling ${path}: ${(err as Error).message}`);
      }

      if (res.status === 408 || res.status === 429 || res.status >= 500) {
        if (attempt++ < this.maxRetries) {
          await this.sleep(1000 * 2 ** attempt);
          continue;
        }
        throw new SolisApiError(`Solis ${path} failed with HTTP ${res.status}`, res.status);
      }
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new SolisApiError(`Solis ${path} HTTP ${res.status}: ${text.slice(0, 200)}`, res.status);
      }

      const json = (await res.json()) as { success?: boolean; code?: string | number; msg?: string; data?: T };
      const ok = json.success === true || String(json.code) === "0";
      if (!ok) {
        throw new SolisApiError(`Solis ${path}: ${json.msg ?? "unknown error"} (code ${json.code})`, res.status, String(json.code));
      }
      return json.data as T;
    }
  }

  /** Fetch every page of a paged list endpoint (Solis pages hold at most 100 records). */
  async pageAll<R = Record<string, unknown>>(
    path: string,
    payload: Record<string, unknown> = {},
    pick: (data: unknown) => { records: R[]; total: number } = defaultPick as never,
    maxPages = 50,
  ): Promise<R[]> {
    const out: R[] = [];
    for (let pageNo = 1; pageNo <= maxPages; pageNo++) {
      const data = await this.post(path, { ...payload, pageNo, pageSize: 100 });
      const { records, total } = pick(data);
      out.push(...records);
      if (records.length < 100 || out.length >= total) break;
    }
    return out;
  }
}

function defaultPick(data: unknown): { records: Record<string, unknown>[]; total: number } {
  const d = (data ?? {}) as Record<string, unknown>;
  const page = (d.page ?? d) as Record<string, unknown>;
  const records = (page.records ?? d.records ?? []) as Record<string, unknown>[];
  const total = Number(page.total ?? d.total ?? records.length);
  return { records, total };
}
