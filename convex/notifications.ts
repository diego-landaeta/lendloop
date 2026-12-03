/**
 * Outbound side of workflow 1: deliver outbox events to the n8n webhook.
 *
 * - Payloads are built at delivery time with only what n8n needs to notify
 *   one person: first name, email, tool name, dates, event type.
 * - Each request is HMAC-signed (see lib/signing.ts) and carries the outbox
 *   `eventId` so n8n can drop redeliveries.
 * - Non-2xx / network errors are retried with exponential backoff; after the
 *   last attempt the row is marked `failed` and surfaces in the admin panel.
 */
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { publicName } from "./lib/auth";
import { recipientFor } from "./lib/outbox";
import { signedHeaders } from "./lib/signing";

export const MAX_ATTEMPTS = 6;
const BASE_DELAY_MS = 30_000;
const MAX_DELAY_MS = 30 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;

export function backoffMs(attempt: number): number {
  return Math.min(BASE_DELAY_MS * 2 ** (attempt - 1), MAX_DELAY_MS);
}

export const getDelivery = internalQuery({
  args: { outboxId: v.id("outbox") },
  handler: async (ctx, { outboxId }) => {
    const row = await ctx.db.get(outboxId);
    if (!row || row.status !== "pending") return null;
    const loan = await ctx.db.get(row.loanId);
    if (!loan) return { row, payload: null, skipReason: "Loan no longer exists" };

    const target = recipientFor(row.eventType);
    const [recipient, counterparty] = await Promise.all([
      ctx.db.get(target === "owner" ? loan.ownerId : loan.borrowerId),
      ctx.db.get(target === "owner" ? loan.borrowerId : loan.ownerId),
    ]);
    if (!recipient?.email) {
      return { row, payload: null, skipReason: "Recipient has no verified email" };
    }

    return {
      row,
      payload: {
        eventId: row.eventId,
        type: row.eventType,
        occurredAt: new Date(row._creationTime).toISOString(),
        recipient: { name: publicName(recipient), email: recipient.email },
        counterpartyName: publicName(counterparty),
        loan: {
          id: loan._id,
          toolName: loan.toolName,
          startDate: loan.startDate,
          endDate: loan.endDate,
          status: loan.status,
        },
      },
    };
  },
});

export const recordAttempt = internalMutation({
  args: {
    outboxId: v.id("outbox"),
    outcome: v.union(
      v.object({ kind: v.literal("delivered") }),
      v.object({ kind: v.literal("skipped"), reason: v.string() }),
      v.object({ kind: v.literal("error"), error: v.string() }),
    ),
  },
  handler: async (ctx, { outboxId, outcome }) => {
    const row = await ctx.db.get(outboxId);
    if (!row || row.status !== "pending") return;
    const attempts = row.attempts + 1;

    if (outcome.kind === "delivered") {
      await ctx.db.patch(outboxId, { status: "delivered", attempts, deliveredAt: Date.now() });
      return;
    }
    if (outcome.kind === "skipped") {
      await ctx.db.patch(outboxId, { status: "skipped", attempts, lastError: outcome.reason });
      return;
    }
    if (attempts >= MAX_ATTEMPTS) {
      console.error(`[outbox] ${row.eventId} failed permanently: ${outcome.error}`);
      await ctx.db.patch(outboxId, { status: "failed", attempts, lastError: outcome.error });
      return;
    }
    await ctx.db.patch(outboxId, { attempts, lastError: outcome.error });
    await ctx.scheduler.runAfter(backoffMs(attempts), internal.notifications.deliver, {
      outboxId,
    });
  },
});

export const deliver = internalAction({
  args: { outboxId: v.id("outbox") },
  handler: async (ctx, { outboxId }) => {
    const delivery = await ctx.runQuery(internal.notifications.getDelivery, { outboxId });
    if (!delivery) return; // already delivered / failed / deleted
    if (!delivery.payload) {
      await ctx.runMutation(internal.notifications.recordAttempt, {
        outboxId,
        outcome: { kind: "skipped", reason: delivery.skipReason ?? "No payload" },
      });
      return;
    }

    const url = process.env.N8N_LOAN_EVENTS_WEBHOOK_URL;
    const secret = process.env.LENDLOOP_TO_N8N_SECRET;
    let outcome:
      | { kind: "delivered" }
      | { kind: "error"; error: string };

    if (!url || !secret) {
      outcome = {
        kind: "error",
        error: "N8N_LOAN_EVENTS_WEBHOOK_URL or LENDLOOP_TO_N8N_SECRET is not set",
      };
    } else {
      try {
        const body = JSON.stringify(delivery.payload);
        const headers = await signedHeaders(secret, {
          method: "POST",
          path: new URL(url).pathname + new URL(url).search,
          body,
        });
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...headers,
          },
          body,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        outcome = res.ok
          ? { kind: "delivered" }
          : { kind: "error", error: `n8n responded ${res.status}` };
      } catch (err) {
        outcome = {
          kind: "error",
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    if (outcome.kind === "error") {
      console.warn(`[outbox] ${delivery.row.eventId} attempt failed: ${outcome.error}`);
    }
    await ctx.runMutation(internal.notifications.recordAttempt, { outboxId, outcome });
  },
});
