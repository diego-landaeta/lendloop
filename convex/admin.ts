import { v } from "convex/values";
import { internal } from "./_generated/api";
import { mutation, query } from "./_generated/server";
import { appError, requireAdmin } from "./lib/auth";

export const listUsers = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const users = await ctx.db.query("users").order("desc").take(500);
    return Promise.all(
      users.map(async (u) => {
        const listings = await ctx.db
          .query("tools")
          .withIndex("by_owner", (q) => q.eq("ownerId", u._id))
          .collect();
        return {
          _id: u._id,
          name: u.name,
          role: u.role,
          trustedLender: u.trustedLender,
          listings: listings.length,
        };
      }),
    );
  },
});

export const setTrustedLender = mutation({
  args: { userId: v.id("users"), trusted: v.boolean() },
  handler: async (ctx, { userId, trusted }) => {
    await requireAdmin(ctx);
    const user = await ctx.db.get(userId);
    if (!user) throw appError("NOT_FOUND", "User not found.");
    await ctx.db.patch(userId, { trustedLender: trusted });
  },
});

/** Failed webhook deliveries and failed n8n actions: nothing fails silently. */
export const automationHealth = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const [failedDeliveries, pendingDeliveries, failedEvents] = await Promise.all([
      ctx.db
        .query("outbox")
        .withIndex("by_status", (q) => q.eq("status", "failed"))
        .order("desc")
        .take(50),
      ctx.db
        .query("outbox")
        .withIndex("by_status", (q) => q.eq("status", "pending"))
        .take(200),
      ctx.db
        .query("automationEvents")
        .withIndex("by_status", (q) => q.eq("status", "failed"))
        .order("desc")
        .take(50),
    ]);
    return {
      pendingDeliveries: pendingDeliveries.length,
      failedDeliveries: failedDeliveries.map((d) => ({
        _id: d._id,
        eventType: d.eventType,
        attempts: d.attempts,
        lastError: d.lastError,
        at: d._creationTime,
      })),
      failedEvents: failedEvents.map((e) => ({
        _id: e._id,
        kind: e.kind,
        detail: e.detail,
        at: e.occurredAt,
      })),
    };
  },
});

/** Re-queue a delivery that exhausted its retries (e.g. after an n8n outage). */
export const retryDelivery = mutation({
  args: { outboxId: v.id("outbox") },
  handler: async (ctx, { outboxId }) => {
    await requireAdmin(ctx);
    const row = await ctx.db.get(outboxId);
    if (!row) throw appError("NOT_FOUND", "Delivery not found.");
    if (row.status !== "failed") {
      throw appError("CONFLICT", "Only failed deliveries can be retried.");
    }
    await ctx.db.patch(outboxId, { status: "pending", attempts: 0, lastError: undefined });
    await ctx.scheduler.runAfter(0, internal.notifications.deliver, { outboxId });
  },
});
