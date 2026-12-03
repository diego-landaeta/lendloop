import { describe, expect, it } from "vitest";
import { canonicalString, sign, signedHeaders, verify } from "../convex/lib/signing";

const SECRET = "test-secret-that-is-long-enough-0123456789";
const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);
const req = { method: "POST", path: "/n8n/automation-events", body: '{"a":1}' };

async function signed(overrides: Partial<typeof req> = {}, nowMs = NOW) {
  const { timestamp, signature } = await sign(SECRET, { ...req, ...overrides }, nowMs);
  return { ...req, timestamp, signature };
}

describe("HMAC signing", () => {
  it("builds the documented canonical string", () => {
    expect(canonicalString({ timestamp: 1, method: "get", path: "/x?y=1", body: "" })).toBe(
      "1.GET./x?y=1.",
    );
  });

  it("accepts a valid signature", async () => {
    expect(await verify(SECRET, await signed(), { nowMs: NOW })).toEqual({ ok: true });
  });

  it("produces headers with the expected names and format", async () => {
    const h = await signedHeaders(SECRET, req, NOW);
    expect(h["x-lendloop-timestamp"]).toBe(String(NOW / 1000));
    expect(h["x-lendloop-signature"]).toMatch(/^v1=[0-9a-f]{64}$/);
  });

  it("rejects a tampered body", async () => {
    const s = await signed();
    const res = await verify(SECRET, { ...s, body: '{"a":2}' }, { nowMs: NOW });
    expect(res).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects a signature replayed against another endpoint or method", async () => {
    const s = await signed();
    expect((await verify(SECRET, { ...s, path: "/other" }, { nowMs: NOW })).ok).toBe(false);
    expect((await verify(SECRET, { ...s, method: "PUT" }, { nowMs: NOW })).ok).toBe(false);
  });

  it("rejects the wrong secret", async () => {
    const s = await signed();
    const res = await verify("another-secret-that-is-long-enough-xxxxxxx", s, { nowMs: NOW });
    expect(res).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects stale or future timestamps (replay window)", async () => {
    const s = await signed();
    expect(await verify(SECRET, s, { nowMs: NOW + 301_000 })).toEqual({
      ok: false,
      reason: "stale_timestamp",
    });
    expect(await verify(SECRET, s, { nowMs: NOW - 301_000 })).toEqual({
      ok: false,
      reason: "stale_timestamp",
    });
    expect((await verify(SECRET, s, { nowMs: NOW + 299_000 })).ok).toBe(true);
  });

  it("rejects missing or malformed headers", async () => {
    const s = await signed();
    expect(await verify(SECRET, { ...s, signature: null }, { nowMs: NOW })).toEqual({
      ok: false,
      reason: "missing_headers",
    });
    for (const signature of ["abc", "v1=zz", "v0=" + "a".repeat(64), "v1=" + "a".repeat(10)]) {
      expect(await verify(SECRET, { ...s, signature }, { nowMs: NOW })).toEqual({
        ok: false,
        reason: "malformed_signature",
      });
    }
    expect((await verify(SECRET, { ...s, timestamp: "12abc" }, { nowMs: NOW })).ok).toBe(false);
  });

  it("refuses weak secrets", async () => {
    await expect(sign("short", req)).rejects.toThrow(/at least 32/);
  });
});
