import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { LoanEventType } from "./validators";

/**
 * Record a loan event in the outbox and schedule its delivery to n8n.
 * Runs inside the caller's mutation, so the state change and the event are
 * committed atomically (no "changed but never notified" window).
 */
export async function enqueueLoanEvent(
  ctx: MutationCtx,
  loanId: Id<"loans">,
  eventType: LoanEventType,
) {
  const outboxId = await ctx.db.insert("outbox", {
    eventId: crypto.randomUUID(),
    loanId,
    eventType,
    status: "pending",
    attempts: 0,
  });
  await ctx.scheduler.runAfter(0, internal.notifications.deliver, { outboxId });
  return outboxId;
}

/** Who must be told about each event type. */
export function recipientFor(
  eventType: LoanEventType,
): "owner" | "borrower" {
  switch (eventType) {
    case "loan.requested":
    case "loan.cancelled":
      return "owner";
    case "loan.approved":
    case "loan.rejected":
    case "loan.returned":
      return "borrower";
  }
}

export type ActivityItem = {
  kind: "notification" | "reminder";
  status: "pending" | "sent" | "failed" | "skipped";
  eventType?: LoanEventType;
  at: number;
  detail?: string;
};

/**
 * Recent automation activity for a loan, merged from the outbox (Convex side
 * of the delivery) and automationEvents (what n8n confirmed back).
 */
export async function loanActivity(
  ctx: QueryCtx,
  loanId: Id<"loans">,
  limit = 4,
): Promise<ActivityItem[]> {
  const [deliveries, events] = await Promise.all([
    ctx.db
      .query("outbox")
      .withIndex("by_loan", (q) => q.eq("loanId", loanId))
      .order("desc")
      .take(10),
    ctx.db
      .query("automationEvents")
      .withIndex("by_loan", (q) => q.eq("loanId", loanId))
      .order("desc")
      .take(10),
  ]);

  // n8n confirmations are keyed by the outbox eventId; once confirmed, the
  // confirmation replaces the raw delivery row in the feed.
  const confirmed = new Set(
    events
      .filter((e) => e.kind === "request_notification")
      .map((e) => e.idempotencyKey),
  );
  const byEventId = new Map<string, Doc<"outbox">>(
    deliveries.map((d) => [d.eventId, d]),
  );

  const items: ActivityItem[] = [
    ...deliveries
      .filter((d) => !confirmed.has(d.eventId))
      .map(
        (d): ActivityItem => ({
          kind: "notification",
          status:
            d.status === "delivered"
              ? "pending" // accepted by n8n, waiting for its confirmation
              : d.status === "pending"
                ? "pending"
                : d.status,
          eventType: d.eventType,
          at: d.deliveredAt ?? d._creationTime,
          detail: d.status === "failed" ? d.lastError : undefined,
        }),
      ),
    ...events.map(
      (e): ActivityItem => ({
        kind: e.kind === "overdue_reminder" ? "reminder" : "notification",
        status: e.status,
        eventType: byEventId.get(e.idempotencyKey)?.eventType,
        at: e.occurredAt,
        detail: e.detail,
      }),
    ),
  ];
  return items.sort((a, b) => b.at - a.at).slice(0, limit);
}
