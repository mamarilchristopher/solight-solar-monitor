import type { BrandAdapter, BrandCredentials } from "./types";
import { SolisAdapter } from "./solis/adapter";
import { MockAdapter } from "./mock";

/**
 * Brand registry. To add a brand (Huawei FusionSolar, Growatt, Sungrow
 * iSolarCloud, Deye/Solarman): implement BrandAdapter in ./<brand>/adapter.ts
 * and add one case here. Nothing else in the app changes.
 */
export function createAdapter(creds: BrandCredentials): BrandAdapter {
  switch (creds.brand) {
    case "solis":
      return new SolisAdapter(creds);
    case "mock":
      return new MockAdapter();
    default:
      throw new Error(`No adapter yet for brand "${creds.brand}"`);
  }
}

export type * from "./types";
