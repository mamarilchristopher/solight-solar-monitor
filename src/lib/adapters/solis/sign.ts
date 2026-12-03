import { createHash, createHmac } from "node:crypto";

/**
 * SolisCloud Platform API request signing.
 *
 * Authorization: "API <KeyID>:<base64(HMAC-SHA1(KeySecret, stringToSign))>"
 * stringToSign = "POST\n" + Content-MD5 + "\n" + Content-Type + "\n" + Date + "\n" + path
 *
 * Content-Type must be exactly "application/json"; adding ";charset=UTF-8"
 * makes Solis reject the signature. Date must be RFC 1123 in GMT and within
 * 15 minutes of Solis's clock.
 */
export const SOLIS_CONTENT_TYPE = "application/json";

export function contentMd5(body: string): string {
  return createHash("md5").update(body, "utf8").digest("base64");
}

export function gmtDate(now: Date = new Date()): string {
  // toUTCString gives "Wed, 03 Dec 2026 06:00:00 GMT", the RFC 1123 form Solis expects.
  return now.toUTCString();
}

export interface SignedRequest {
  body: string;
  headers: Record<string, string>;
}

export function signSolisRequest(
  keyId: string,
  keySecret: string,
  path: string,
  payload: unknown,
  now: Date = new Date(),
): SignedRequest {
  const body = JSON.stringify(payload ?? {});
  const md5 = contentMd5(body);
  const date = gmtDate(now);
  const toSign = ["POST", md5, SOLIS_CONTENT_TYPE, date, path].join("\n");
  const sign = createHmac("sha1", keySecret).update(toSign, "utf8").digest("base64");
  return {
    body,
    headers: {
      "Content-MD5": md5,
      "Content-Type": SOLIS_CONTENT_TYPE,
      Date: date,
      Authorization: `API ${keyId}:${sign}`,
    },
  };
}
