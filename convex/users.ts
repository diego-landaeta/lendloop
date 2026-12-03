import { v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import { getCurrentUser } from "./lib/auth";
import { role } from "./lib/validators";

function adminEmails(): string[] {
  return (process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Upsert the signed-in Clerk user. Called by the client right after sign-in.
 * Name and email come from the verified JWT, never from client arguments.
 */
export const ensureCurrentUser = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;

    const name =
      identity.name ??
      [identity.givenName, identity.familyName].filter(Boolean).join(" ");
    const email = identity.emailVerified === false ? undefined : identity.email;
    // Automatic promotion requires an email the identity provider explicitly
    // marks as verified; a missing claim is not enough.
    const bootstrapAdmin =
      identity.emailVerified === true &&
      !!email &&
      adminEmails().includes(email.toLowerCase());

    const existing = await ctx.db
      .query("users")
      .withIndex("by_token", (q) =>
        q.eq("tokenIdentifier", identity.tokenIdentifier),
      )
      .unique();

    if (existing) {
      const patch: Partial<typeof existing> = {};
      if (name && existing.name !== name) patch.name = name;
      if (email !== existing.email) patch.email = email;
      if (bootstrapAdmin && existing.role !== "admin") patch.role = "admin";
      if (Object.keys(patch).length > 0) await ctx.db.patch(existing._id, patch);
      return existing._id;
    }

    return await ctx.db.insert("users", {
      tokenIdentifier: identity.tokenIdentifier,
      name: name || email?.split("@")[0] || "Neighbour",
      email,
      role: bootstrapAdmin ? "admin" : "user",
      trustedLender: false,
    });
  },
});

/** The signed-in user's own profile (role drives which nav items appear). */
export const me = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return null;
    return {
      _id: user._id,
      name: user.name,
      role: user.role,
      trustedLender: user.trustedLender,
    };
  },
});

/**
 * Operator-only role change. Internal functions cannot be called from the
 * browser; run it with:
 *   npx convex run users:setRole '{"email":"you@example.com","role":"admin"}'
 */
export const setRole = internalMutation({
  args: { email: v.string(), role },
  handler: async (ctx, { email, role }) => {
    const user = await ctx.db
      .query("users")
      .withIndex("by_email", (q) => q.eq("email", email))
      .unique();
    if (!user) throw new Error(`No user with email ${email}`);
    await ctx.db.patch(user._id, { role });
    return user._id;
  },
});
