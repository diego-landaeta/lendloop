import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import {
  appError,
  getCurrentUser,
  publicName,
  requireAdmin,
  requireUser,
} from "./lib/auth";
import {
  occupiedRange,
  rangesOverlap,
  todayUtc,
  validateLoanRange,
  type DateRangeError,
} from "./lib/dates";
import { enqueueLoanEvent, loanActivity } from "./lib/outbox";
import {
  canCancelLoan,
  canDecideLoan,
  canMarkReturned,
  canRequestTool,
} from "./lib/permissions";
import { loanStatus } from "./lib/validators";

const RANGE_ERRORS: Record<DateRangeError, string> = {
  invalid_format: "Dates must be valid calendar dates.",
  end_before_start: "The end date must be on or after the start date.",
  starts_in_past: "The start date cannot be in the past.",
  too_long: "Loans can last at most 30 days.",
  too_far_ahead: "You can book at most 180 days ahead.",
};

const MAX_NOTE = 300;

async function approvedLoansFor(ctx: QueryCtx, toolId: Id<"tools">) {
  return ctx.db
    .query("loans")
    .withIndex("by_tool_status", (q) =>
      q.eq("toolId", toolId).eq("status", "approved"),
    )
    .collect();
}

async function getLoanOrThrow(ctx: MutationCtx, loanId: Id<"loans">) {
  const loan = await ctx.db.get(loanId);
  if (!loan) throw appError("NOT_FOUND", "Request not found.");
  return loan;
}

// ---------------------------------------------------------------- mutations

/** Ask to borrow a tool for an inclusive date range. */
export const request = mutation({
  args: {
    toolId: v.id("tools"),
    startDate: v.string(),
    endDate: v.string(),
    note: v.optional(v.string()),
  },
  handler: async (ctx, { toolId, startDate, endDate, note }) => {
    const me = await requireUser(ctx);
    const tool = await ctx.db.get(toolId);
    if (!tool) throw appError("NOT_FOUND", "This tool is no longer listed.");
    if (!canRequestTool(me, tool)) {
      throw appError("FORBIDDEN", "You cannot borrow your own tool.");
    }

    const today = todayUtc();
    const rangeError = validateLoanRange(startDate, endDate, today);
    if (rangeError) throw appError("INVALID_INPUT", RANGE_ERRORS[rangeError]);

    const cleanNote = note?.trim() || undefined;
    if (cleanNote && cleanNote.length > MAX_NOTE) {
      throw appError("INVALID_INPUT", `Notes are limited to ${MAX_NOTE} characters.`);
    }

    const range = { startDate, endDate };
    const approved = await approvedLoansFor(ctx, toolId);
    if (approved.some((l) => rangesOverlap(occupiedRange(l, today), range))) {
      throw appError("CONFLICT", "The tool is already booked for some of those dates.");
    }
    const myPending = await ctx.db
      .query("loans")
      .withIndex("by_tool_status", (q) =>
        q.eq("toolId", toolId).eq("status", "pending"),
      )
      .collect();
    if (myPending.some((l) => l.borrowerId === me._id && rangesOverlap(l, range))) {
      throw appError("CONFLICT", "You already have a pending request for those dates.");
    }

    const loanId = await ctx.db.insert("loans", {
      toolId,
      toolName: tool.name,
      ownerId: tool.ownerId,
      borrowerId: me._id,
      startDate,
      endDate,
      note: cleanNote,
      status: "pending",
    });
    await enqueueLoanEvent(ctx, loanId, "loan.requested");
    return loanId;
  },
});

/**
 * Owner approves a pending request. Overlapping pending requests from other
 * borrowers are declined automatically so nobody waits on an impossible slot.
 */
export const approve = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const me = await requireUser(ctx);
    const loan = await getLoanOrThrow(ctx, loanId);
    if (!canDecideLoan(me, loan)) {
      throw appError("FORBIDDEN", "Only the owner can decide on a pending request.");
    }
    const today = todayUtc();
    if (loan.startDate < today) {
      throw appError(
        "CONFLICT",
        "The requested start date has already passed. Decline it so the borrower can ask again.",
      );
    }
    const approved = await approvedLoansFor(ctx, loan.toolId);
    if (approved.some((l) => rangesOverlap(occupiedRange(l, today), loan))) {
      throw appError("CONFLICT", "Those dates overlap an approved loan.");
    }

    const now = Date.now();
    await ctx.db.patch(loanId, { status: "approved", decidedAt: now });
    await enqueueLoanEvent(ctx, loanId, "loan.approved");

    const competing = await ctx.db
      .query("loans")
      .withIndex("by_tool_status", (q) =>
        q.eq("toolId", loan.toolId).eq("status", "pending"),
      )
      .collect();
    for (const other of competing) {
      if (other._id !== loanId && rangesOverlap(other, loan)) {
        await ctx.db.patch(other._id, { status: "rejected", decidedAt: now });
        await enqueueLoanEvent(ctx, other._id, "loan.rejected");
      }
    }
  },
});

export const reject = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const me = await requireUser(ctx);
    const loan = await getLoanOrThrow(ctx, loanId);
    if (!canDecideLoan(me, loan)) {
      throw appError("FORBIDDEN", "Only the owner can decide on a pending request.");
    }
    await ctx.db.patch(loanId, { status: "rejected", decidedAt: Date.now() });
    await enqueueLoanEvent(ctx, loanId, "loan.rejected");
  },
});

/** Borrower withdraws a pending request, or an approved one before it starts. */
export const cancel = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const me = await requireUser(ctx);
    const loan = await getLoanOrThrow(ctx, loanId);
    if (!canCancelLoan(me, loan)) {
      throw appError("FORBIDDEN", "You can only cancel your own open requests.");
    }
    if (loan.status === "approved" && loan.startDate <= todayUtc()) {
      throw appError(
        "CONFLICT",
        "This loan has already started. Ask the owner to mark it as returned.",
      );
    }
    await ctx.db.patch(loanId, { status: "cancelled", decidedAt: Date.now() });
    await enqueueLoanEvent(ctx, loanId, "loan.cancelled");
  },
});

/** Owner confirms the tool is back. */
export const markReturned = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const me = await requireUser(ctx);
    const loan = await getLoanOrThrow(ctx, loanId);
    if (!canMarkReturned(me, loan, todayUtc())) {
      throw appError(
        "FORBIDDEN",
        "Only the owner can mark a loan as returned, once it has started.",
      );
    }
    await ctx.db.patch(loanId, { status: "returned", returnedAt: Date.now() });
    await enqueueLoanEvent(ctx, loanId, "loan.returned");
  },
});

// ------------------------------------------------------------------ queries

async function present(
  ctx: QueryCtx,
  loan: Doc<"loans">,
  perspective: "borrower" | "owner" | "admin",
  today: string,
) {
  const counterpartyId = perspective === "borrower" ? loan.ownerId : loan.borrowerId;
  const [counterparty, owner, borrower, activity] = await Promise.all([
    ctx.db.get(counterpartyId),
    perspective === "admin" ? ctx.db.get(loan.ownerId) : null,
    perspective === "admin" ? ctx.db.get(loan.borrowerId) : null,
    loanActivity(ctx, loan._id),
  ]);
  return {
    _id: loan._id,
    _creationTime: loan._creationTime,
    toolId: loan.toolId,
    toolName: loan.toolName,
    startDate: loan.startDate,
    endDate: loan.endDate,
    note: loan.note,
    status: loan.status,
    decidedAt: loan.decidedAt,
    returnedAt: loan.returnedAt,
    overdue: loan.status === "approved" && loan.endDate < today,
    counterparty: {
      name: publicName(counterparty),
      trustedLender: counterparty?.trustedLender ?? false,
    },
    // Admin view: full names, still no emails in the UI.
    ownerName: owner?.name,
    borrowerName: borrower?.name,
    // Failure details come from SMTP / n8n errors and may contain the other
    // party's address or infrastructure data: admins only.
    activity:
      perspective === "admin"
        ? activity
        : activity.map((item) => ({ ...item, detail: undefined })),
  };
}

/** "My requests": loans where I am the borrower. */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const me = await getCurrentUser(ctx);
    if (!me) return [];
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_borrower", (q) => q.eq("borrowerId", me._id))
      .order("desc")
      .take(100);
    const today = todayUtc();
    return Promise.all(loans.map((l) => present(ctx, l, "borrower", today)));
  },
});

/** "Incoming requests": loans on tools I own. */
export const incoming = query({
  args: {},
  handler: async (ctx) => {
    const me = await getCurrentUser(ctx);
    if (!me) return [];
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_owner", (q) => q.eq("ownerId", me._id))
      .order("desc")
      .take(100);
    const today = todayUtc();
    return Promise.all(loans.map((l) => present(ctx, l, "owner", today)));
  },
});

/** Admin: every loan, optionally filtered by status. */
export const all = query({
  args: { status: v.optional(loanStatus) },
  handler: async (ctx, { status }) => {
    await requireAdmin(ctx);
    const loans = status
      ? await ctx.db
          .query("loans")
          .withIndex("by_status", (q) => q.eq("status", status))
          .order("desc")
          .take(300)
      : await ctx.db.query("loans").order("desc").take(300);
    const today = todayUtc();
    return Promise.all(loans.map((l) => present(ctx, l, "admin", today)));
  },
});
