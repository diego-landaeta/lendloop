/**
 * Internal functions behind the n8n -> Convex HTTP endpoints (see http.ts).
 * They are `internal*`, so they can only be reached through the signed HTTP
 * routes, never directly from a browser client.
 */
import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { publicName } from "./lib/auth";
import { daysBetween, todayUtc } from "./lib/dates";
import { automationKind, automationStatus } from "./lib/validators";

/** Deterministic key: at most one reminder per loan per calendar day. */
export function reminderKey(loanId: string, date: string): string {
  return `overdue:${loanId}:${date}`;
}

/**
 * Approved loans whose end date has passed and which have not already had a
 * successful reminder today. Only the fields n8n needs to send one email.
 */
export const listOverdue = internalQuery({
  args: { today: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const today = args.today ?? todayUtc();
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_status_endDate", (q) =>
        q.eq("status", "approved").lt("endDate", today),
      )
      .take(500);

    const results = [];
    for (const loan of loans) {
      const key = reminderKey(loan._id, today);
      const existing = await ctx.db
        .query("automationEvents")
        .withIndex("by_key", (q) => q.eq("idempotencyKey", key))
        .unique();
      if (existing?.status === "sent") continue; // re-runs never re-send

      const borrower = await ctx.db.get(loan.borrowerId);
      if (!borrower?.email) continue;
      const owner = await ctx.db.get(loan.ownerId);
      results.push({
        loanId: loan._id,
        reminderKey: key,
        borrower: { name: publicName(borrower), email: borrower.email },
        ownerName: publicName(owner),
        toolName: loan.toolName,
        endDate: loan.endDate,
        daysOverdue: daysBetween(loan.endDate, today),
      });
    }
    return { date: today, loans: results };
  },
});

/**
 * Idempotent write-back from n8n. The idempotency key identifies the logical
 * action (outbox eventId, or the daily reminder key):
 *  - same key, already `sent`        -> no-op (retries/duplicates are safe)
 *  - same key, `failed` then `sent`  -> upgraded to `sent` (a retry succeeded)
 *  - same key, `failed` again        -> detail refreshed, still one row
 */
export const recordEvent = internalMutation({
  args: {
    loanId: v.string(),
    kind: automationKind,
    status: automationStatus,
    channel: v.string(),
    idempotencyKey: v.string(),
    detail: v.optional(v.string()),
    occurredAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const loanId = ctx.db.normalizeId("loans", args.loanId);
    if (!loanId || !(await ctx.db.get(loanId))) {
      return { result: "unknown_loan" as const };
    }
    if (args.kind === "request_notification") {
      // Must refer to an event we actually emitted for this loan.
      const sent = await ctx.db
        .query("outbox")
        .withIndex("by_eventId", (q) => q.eq("eventId", args.idempotencyKey))
        .unique();
      if (!sent || sent.loanId !== loanId) return { result: "unknown_event" as const };
    }

    const occurredAt = args.occurredAt ?? Date.now();
    const detail = args.detail?.slice(0, 300);
    const existing = await ctx.db
      .query("automationEvents")
      .withIndex("by_key", (q) => q.eq("idempotencyKey", args.idempotencyKey))
      .unique();

    if (existing) {
      // A key identifies one action on one loan; reusing it for anything
      // else is a client bug, never silently merged.
      if (existing.loanId !== loanId || existing.kind !== args.kind) {
        return { result: "key_conflict" as const };
      }
      if (existing.status === "sent") return { result: "duplicate" as const };
      await ctx.db.patch(existing._id, {
        status: args.status,
        channel: args.channel,
        detail,
        occurredAt,
      });
      return { result: "updated" as const };
    }

    await ctx.db.insert("automationEvents", {
      loanId,
      kind: args.kind,
      status: args.status,
      channel: args.channel.slice(0, 40),
      idempotencyKey: args.idempotencyKey,
      detail,
      occurredAt,
    });
    return { result: "created" as const };
  },
});
