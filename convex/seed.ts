/**
 * Demo data for local development. Internal: run it from the CLI only.
 *   npx convex run seed:demo
 * Demo users have fake token identifiers, so nobody can sign in as them; they
 * only make the catalogue and the overdue-reminder workflow non-empty.
 */
import type { Id } from "./_generated/dataModel";
import { internalMutation } from "./_generated/server";
import { addDays, todayUtc } from "./lib/dates";
import type { ToolCategory, ToolCondition } from "./lib/validators";

const PEOPLE = [
  { key: "maya", name: "Maya Chen", email: "maya@example.com", trusted: true },
  { key: "omar", name: "Omar Haddad", email: "omar@example.com", trusted: false },
  { key: "lucia", name: "Lucía Romero", email: "lucia@example.com", trusted: false },
] as const;

const TOOLS: [string, ToolCategory, ToolCondition, string, (typeof PEOPLE)[number]["key"]][] = [
  ["Cordless drill", "power_tools", "good", "18V with two batteries and a bit set.", "maya"],
  ["Extension ladder", "hand_tools", "fair", "3.5 m aluminium. Needs two people to carry.", "maya"],
  ["Hedge trimmer", "garden", "good", "Electric, 50 cm blade.", "omar"],
  ["Stand mixer", "kitchen", "new", "Includes dough hook and whisk.", "omar"],
  ["4-person tent", "camping", "good", "Waterproof, packs into a 60 cm bag.", "lucia"],
  ["Pressure washer", "cleaning", "worn", "Works fine, hose is a bit short.", "lucia"],
];

export const demo = internalMutation({
  args: {},
  handler: async (ctx) => {
    const existing = await ctx.db
      .query("users")
      .withIndex("by_token", (q) => q.eq("tokenIdentifier", "demo|maya"))
      .unique();
    if (existing) return "Demo data already present.";

    const users = {} as Record<string, Id<"users">>;
    for (const p of PEOPLE) {
      users[p.key] = await ctx.db.insert("users", {
        tokenIdentifier: `demo|${p.key}`,
        name: p.name,
        email: p.email,
        role: "user",
        trustedLender: p.trusted,
      });
    }
    const tools = [] as { id: Id<"tools">; name: string; owner: string }[];
    for (const [name, category, condition, description, owner] of TOOLS) {
      const id = await ctx.db.insert("tools", {
        ownerId: users[owner],
        name,
        category,
        condition,
        description,
      });
      tools.push({ id, name, owner });
    }

    const today = todayUtc();
    const loan = (
      toolIdx: number,
      borrower: string,
      startOffset: number,
      endOffset: number,
      status: "pending" | "approved" | "returned",
    ) =>
      ctx.db.insert("loans", {
        toolId: tools[toolIdx].id,
        toolName: tools[toolIdx].name,
        ownerId: users[tools[toolIdx].owner],
        borrowerId: users[borrower],
        startDate: addDays(today, startOffset),
        endDate: addDays(today, endOffset),
        status,
        ...(status !== "pending" ? { decidedAt: Date.now() } : {}),
        ...(status === "returned" ? { returnedAt: Date.now() } : {}),
      });

    await loan(0, "omar", -5, -2, "approved"); // overdue by 2 days
    await loan(2, "lucia", 0, 3, "approved"); // active
    await loan(4, "maya", 3, 5, "pending");
    await loan(3, "lucia", -10, -8, "returned");
    return "Demo data created.";
  },
});
