import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import {
  automationKind,
  automationStatus,
  deliveryStatus,
  loanEventType,
  loanStatus,
  role,
  toolCategory,
  toolCondition,
} from "./lib/validators";

export default defineSchema({
  // One row per Clerk user, created lazily on first authenticated visit.
  // `role` and `trustedLender` live here (not in Clerk metadata) so that every
  // authorization decision is made inside Convex from a single source of truth.
  users: defineTable({
    tokenIdentifier: v.string(),
    name: v.string(),
    email: v.optional(v.string()),
    role,
    trustedLender: v.boolean(),
  })
    .index("by_token", ["tokenIdentifier"])
    .index("by_email", ["email"]),

  tools: defineTable({
    ownerId: v.id("users"),
    name: v.string(),
    category: toolCategory,
    condition: toolCondition,
    description: v.string(),
  })
    .index("by_owner", ["ownerId"])
    .index("by_category", ["category"]),

  // A borrow request and, once approved, the loan itself.
  loans: defineTable({
    toolId: v.id("tools"),
    // Snapshot so history survives if a listing is removed by an admin.
    toolName: v.string(),
    ownerId: v.id("users"),
    borrowerId: v.id("users"),
    startDate: v.string(), // YYYY-MM-DD (inclusive)
    endDate: v.string(), // YYYY-MM-DD (inclusive)
    note: v.optional(v.string()),
    status: loanStatus,
    decidedAt: v.optional(v.number()),
    returnedAt: v.optional(v.number()),
  })
    .index("by_tool_status", ["toolId", "status"])
    .index("by_borrower", ["borrowerId"])
    .index("by_owner", ["ownerId"])
    .index("by_status", ["status"])
    .index("by_status_endDate", ["status", "endDate"]),

  // Transactional outbox for Convex -> n8n webhooks. A row is written in the
  // same mutation that changes the loan, so an event can never be lost, and a
  // scheduled action delivers it with retries.
  outbox: defineTable({
    eventId: v.string(), // sent to n8n as the idempotency key
    loanId: v.id("loans"),
    eventType: loanEventType,
    status: deliveryStatus,
    attempts: v.number(),
    lastError: v.optional(v.string()),
    deliveredAt: v.optional(v.number()),
  })
    .index("by_eventId", ["eventId"])
    .index("by_loan", ["loanId"])
    .index("by_status", ["status"]),

  // What n8n reports back (notification delivered, reminder sent/failed).
  // `idempotencyKey` is unique per logical action, so retries never duplicate.
  automationEvents: defineTable({
    loanId: v.id("loans"),
    kind: automationKind,
    status: automationStatus,
    channel: v.string(),
    idempotencyKey: v.string(),
    detail: v.optional(v.string()),
    occurredAt: v.number(),
  })
    .index("by_key", ["idempotencyKey"])
    .index("by_loan", ["loanId"])
    .index("by_status", ["status"]),
});
