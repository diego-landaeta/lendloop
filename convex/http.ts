/**
 * Inbound HTTP endpoints for n8n. Every request must carry a valid HMAC
 * signature made with N8N_TO_LENDLOOP_SECRET (see lib/signing.ts); anything
 * else gets a 401 without touching the database.
 */
import { httpRouter } from "convex/server";
import { internal } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, verify } from "./lib/signing";
import { isIsoDate } from "./lib/dates";

const MAX_BODY_BYTES = 16 * 1024;

const json = (status: number, data: unknown) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

/** Read the raw body and verify the signature. Returns the body or a Response. */
async function authenticate(request: Request): Promise<string | Response> {
  const secret = process.env.N8N_TO_LENDLOOP_SECRET;
  if (!secret) {
    console.error("[http] N8N_TO_LENDLOOP_SECRET is not configured");
    return json(503, { error: "integration_not_configured" });
  }
  const body = await request.text();
  if (body.length > MAX_BODY_BYTES) return json(413, { error: "payload_too_large" });

  const url = new URL(request.url);
  const result = await verify(secret, {
    method: request.method,
    path: url.pathname + url.search, // query string is signed too
    body,
    timestamp: request.headers.get(TIMESTAMP_HEADER),
    signature: request.headers.get(SIGNATURE_HEADER),
  });
  if (!result.ok) {
    console.warn(`[http] rejected ${request.method} ${url.pathname}: ${result.reason}`);
    return json(401, { error: "invalid_signature" });
  }
  return body;
}

const http = httpRouter();

/** Workflow 2, step 1: list overdue loans (minimal fields). */
http.route({
  path: "/n8n/overdue-loans",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticate(request);
    if (auth instanceof Response) return auth;
    const asOf = new URL(request.url).searchParams.get("asOf") ?? undefined;
    if (asOf !== undefined && !isIsoDate(asOf)) {
      return json(400, { error: "asOf must be YYYY-MM-DD" });
    }
    const data = await ctx.runQuery(internal.automation.listOverdue, { today: asOf });
    return json(200, data);
  }),
});

/** Workflows 1 and 2: idempotent write-back of notification/reminder status. */
http.route({
  path: "/n8n/automation-events",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const auth = await authenticate(request);
    if (auth instanceof Response) return auth;

    let parsed: unknown;
    try {
      parsed = JSON.parse(auth);
    } catch {
      return json(400, { error: "invalid_json" });
    }
    const input = parseEvent(parsed);
    if (typeof input === "string") return json(400, { error: input });

    const { result } = await ctx.runMutation(internal.automation.recordEvent, input);
    if (result === "unknown_loan" || result === "unknown_event") {
      return json(404, { error: result });
    }
    if (result === "key_conflict") return json(409, { error: result });
    // 200 for both "created" and "duplicate": the caller can retry blindly.
    return json(200, { result });
  }),
});

function parseEvent(value: unknown) {
  if (typeof value !== "object" || value === null) return "body must be an object";
  const b = value as Record<string, unknown>;
  const str = (k: string, max: number) =>
    typeof b[k] === "string" && (b[k] as string).length > 0 && (b[k] as string).length <= max
      ? (b[k] as string)
      : null;

  const loanId = str("loanId", 64);
  const idempotencyKey = str("idempotencyKey", 128);
  const channel = str("channel", 40);
  if (!loanId || !idempotencyKey || !channel) {
    return "loanId, idempotencyKey and channel are required strings";
  }
  if (b.kind !== "request_notification" && b.kind !== "overdue_reminder") {
    return "kind must be request_notification or overdue_reminder";
  }
  if (b.status !== "sent" && b.status !== "failed") {
    return "status must be sent or failed";
  }
  if (b.detail !== undefined && typeof b.detail !== "string") return "detail must be a string";
  let occurredAt: number | undefined;
  if (b.occurredAt !== undefined) {
    const t = typeof b.occurredAt === "string" ? Date.parse(b.occurredAt) : NaN;
    if (Number.isNaN(t)) return "occurredAt must be an ISO timestamp";
    // Never trust a client clock to put events in the future.
    occurredAt = Math.min(t, Date.now());
  }
  return {
    loanId,
    idempotencyKey,
    channel,
    kind: b.kind,
    status: b.status,
    detail: b.detail as string | undefined,
    occurredAt,
  } as const;
}

export default http;
