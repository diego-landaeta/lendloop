/**
 * HMAC-SHA256 request signing shared by both directions of the n8n integration.
 *
 * Wire format (Stripe-style, plus method and path binding):
 *
 *   X-LendLoop-Timestamp: <unix seconds>
 *   X-LendLoop-Signature: v1=<hex(HMAC_SHA256(secret, canonical))>
 *
 *   canonical = `${timestamp}.${METHOD}.${path}.${rawBody}`
 *
 * - The timestamp is part of the signed message and must be within
 *   `toleranceSeconds` of the verifier's clock, which bounds replay attacks.
 * - Method and path are signed so a captured signature cannot be replayed
 *   against a different endpoint.
 * - Verification uses `crypto.subtle.verify`, which compares in constant time.
 *
 * Only Web Crypto is used, so this runs unchanged in the Convex runtime,
 * in Node (tests) and mirrors the n8n Code node implementation.
 */

export const SIGNATURE_HEADER = "x-lendloop-signature";
export const TIMESTAMP_HEADER = "x-lendloop-timestamp";
export const SIGNATURE_VERSION = "v1";
export const DEFAULT_TOLERANCE_SECONDS = 300;

const encoder = new TextEncoder();

export function canonicalString(parts: {
  timestamp: number | string;
  method: string;
  path: string;
  body: string;
}): string {
  return `${parts.timestamp}.${parts.method.toUpperCase()}.${parts.path}.${parts.body}`;
}

async function importKey(secret: string, usage: "sign" | "verify") {
  if (!secret || secret.length < 32) {
    // Refuse weak or missing secrets instead of silently signing with them.
    throw new Error("HMAC secret must be at least 32 characters long");
  }
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage],
  );
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export async function sign(
  secret: string,
  input: { method: string; path: string; body: string },
  nowMs: number = Date.now(),
): Promise<{ timestamp: string; signature: string }> {
  const timestamp = Math.floor(nowMs / 1000).toString();
  const key = await importKey(secret, "sign");
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(canonicalString({ timestamp, ...input })),
  );
  return { timestamp, signature: `${SIGNATURE_VERSION}=${toHex(mac)}` };
}

/** Headers to attach to an outgoing signed request. */
export async function signedHeaders(
  secret: string,
  input: { method: string; path: string; body: string },
  nowMs?: number,
): Promise<Record<string, string>> {
  const { timestamp, signature } = await sign(secret, input, nowMs);
  return { [TIMESTAMP_HEADER]: timestamp, [SIGNATURE_HEADER]: signature };
}

export type VerifyResult =
  | { ok: true }
  | {
      ok: false;
      reason:
        | "missing_headers"
        | "malformed_signature"
        | "stale_timestamp"
        | "bad_signature";
    };

export async function verify(
  secret: string,
  input: {
    method: string;
    path: string;
    body: string;
    timestamp: string | null | undefined;
    signature: string | null | undefined;
  },
  options: { nowMs?: number; toleranceSeconds?: number } = {},
): Promise<VerifyResult> {
  const { timestamp, signature } = input;
  if (!timestamp || !signature) return { ok: false, reason: "missing_headers" };

  const ts = Number(timestamp);
  if (!/^\d+$/.test(timestamp) || !Number.isSafeInteger(ts)) {
    return { ok: false, reason: "malformed_signature" };
  }
  const nowSeconds = Math.floor((options.nowMs ?? Date.now()) / 1000);
  const tolerance = options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  if (Math.abs(nowSeconds - ts) > tolerance) {
    return { ok: false, reason: "stale_timestamp" };
  }

  const prefix = `${SIGNATURE_VERSION}=`;
  if (!signature.startsWith(prefix)) {
    return { ok: false, reason: "malformed_signature" };
  }
  const mac = fromHex(signature.slice(prefix.length));
  if (!mac || mac.length !== 32) {
    return { ok: false, reason: "malformed_signature" };
  }

  const key = await importKey(secret, "verify");
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    mac,
    encoder.encode(
      canonicalString({
        timestamp,
        method: input.method,
        path: input.path,
        body: input.body,
      }),
    ),
  );
  return valid ? { ok: true } : { ok: false, reason: "bad_signature" };
}
