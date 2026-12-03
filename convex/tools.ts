import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { appError, getCurrentUser, publicName, requireUser } from "./lib/auth";
import { todayUtc } from "./lib/dates";
import { enqueueLoanEvent } from "./lib/outbox";
import { canDeleteTool, canEditTool } from "./lib/permissions";
import { toolCategory, toolCondition } from "./lib/validators";

const LIMITS = { name: [2, 80], description: [0, 500] } as const;

function cleanText(
  field: keyof typeof LIMITS,
  value: string,
): string {
  const trimmed =
    field === "name" ? value.trim().replace(/\s+/g, " ") : value.trim();
  const [min, max] = LIMITS[field];
  if (trimmed.length < min || trimmed.length > max) {
    throw appError(
      "INVALID_INPUT",
      `${field === "name" ? "Name" : "Description"} must be between ${min} and ${max} characters.`,
    );
  }
  return trimmed;
}

const toolFields = {
  name: v.string(),
  category: toolCategory,
  condition: toolCondition,
  description: v.string(),
};

/**
 * PUBLIC (no auth). Returns only name and category: no owner, condition,
 * description or availability, so nothing about members leaks to visitors.
 */
export const listPublic = query({
  args: {},
  handler: async (ctx) => {
    const tools = await ctx.db.query("tools").order("desc").take(200);
    return tools.map((t) => ({ _id: t._id, name: t.name, category: t.category }));
  },
});

type Availability = {
  state: "available" | "on_loan";
  /** Approved, not yet returned bookings from today on. */
  bookings: { startDate: string; endDate: string }[];
  availableFrom?: string;
};

async function availabilityOf(
  ctx: QueryCtx,
  toolId: Id<"tools">,
  today: string,
): Promise<Availability> {
  const approved = await ctx.db
    .query("loans")
    .withIndex("by_tool_status", (q) =>
      q.eq("toolId", toolId).eq("status", "approved"),
    )
    .collect();
  // Overdue loans (endDate < today, not returned) still keep the tool away.
  const current = approved.find((l) => l.startDate <= today);
  const bookings = approved
    .filter((l) => l.endDate >= today)
    .map(({ startDate, endDate }) => ({ startDate, endDate }))
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
  return current
    ? { state: "on_loan", bookings, availableFrom: current.endDate }
    : { state: "available", bookings };
}

/** Signed-in catalogue with availability, filterable by category. */
export const list = query({
  args: { category: v.optional(toolCategory) },
  handler: async (ctx, { category }) => {
    const me = await getCurrentUser(ctx);
    if (!me) return [];
    const tools = category
      ? await ctx.db
          .query("tools")
          .withIndex("by_category", (q) => q.eq("category", category))
          .order("desc")
          .take(200)
      : await ctx.db.query("tools").order("desc").take(200);

    const today = todayUtc();
    return Promise.all(
      tools.map(async (tool) => {
        const owner = await ctx.db.get(tool.ownerId);
        return {
          ...pickTool(tool),
          isMine: tool.ownerId === me._id,
          owner: {
            name: publicName(owner),
            trustedLender: owner?.trustedLender ?? false,
          },
          availability: await availabilityOf(ctx, tool._id, today),
        };
      }),
    );
  },
});

/** The caller's own listings, with pending-request counts. */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const me = await getCurrentUser(ctx);
    if (!me) return [];
    const tools = await ctx.db
      .query("tools")
      .withIndex("by_owner", (q) => q.eq("ownerId", me._id))
      .order("desc")
      .collect();
    const today = todayUtc();
    return Promise.all(
      tools.map(async (tool) => {
        const pending = await ctx.db
          .query("loans")
          .withIndex("by_tool_status", (q) =>
            q.eq("toolId", tool._id).eq("status", "pending"),
          )
          .collect();
        return {
          ...pickTool(tool),
          pendingRequests: pending.length,
          availability: await availabilityOf(ctx, tool._id, today),
        };
      }),
    );
  },
});

function pickTool(tool: Doc<"tools">) {
  const { _id, _creationTime, name, category, condition, description } = tool;
  return { _id, _creationTime, name, category, condition, description };
}

export const create = mutation({
  args: toolFields,
  handler: async (ctx, args) => {
    const me = await requireUser(ctx);
    return await ctx.db.insert("tools", {
      ownerId: me._id,
      name: cleanText("name", args.name),
      category: args.category,
      condition: args.condition,
      description: cleanText("description", args.description),
    });
  },
});

export const update = mutation({
  args: { toolId: v.id("tools"), ...toolFields },
  handler: async (ctx, { toolId, ...args }) => {
    const me = await requireUser(ctx);
    const tool = await ctx.db.get(toolId);
    if (!tool) throw appError("NOT_FOUND", "Listing not found.");
    if (!canEditTool(me, tool)) {
      throw appError("FORBIDDEN", "You can only edit your own listings.");
    }
    await ctx.db.patch(toolId, {
      name: cleanText("name", args.name),
      category: args.category,
      condition: args.condition,
      description: cleanText("description", args.description),
    });
  },
});

/**
 * Owners delete their listings; admins can delete any listing (moderation).
 * Owners cannot delete a tool that is currently lent out. Open (pending or
 * future approved) requests are cancelled and the borrowers are notified.
 */
export const remove = mutation({
  args: { toolId: v.id("tools") },
  handler: async (ctx, { toolId }) => {
    const me = await requireUser(ctx);
    const tool = await ctx.db.get(toolId);
    if (!tool) throw appError("NOT_FOUND", "Listing not found.");
    if (!canDeleteTool(me, tool)) {
      throw appError("FORBIDDEN", "You can only delete your own listings.");
    }

    const today = todayUtc();
    const [pending, approved] = await Promise.all(
      (["pending", "approved"] as const).map((status) =>
        ctx.db
          .query("loans")
          .withIndex("by_tool_status", (q) =>
            q.eq("toolId", toolId).eq("status", status),
          )
          .collect(),
      ),
    );
    const handedOver = approved.filter((l) => l.startDate <= today);
    if (handedOver.length > 0 && tool.ownerId === me._id) {
      throw appError(
        "CONFLICT",
        "This tool is currently lent out. Mark it as returned before deleting it.",
      );
    }

    const toCancel = [...pending, ...approved.filter((l) => l.startDate > today)];
    for (const loan of toCancel) {
      // Declined on the owner's side: the borrower is the one who must know.
      await ctx.db.patch(loan._id, { status: "rejected", decidedAt: Date.now() });
      await enqueueLoanEvent(ctx, loan._id, "loan.rejected");
    }
    await ctx.db.delete(toolId);
  },
});
