/**
 * Integration tests that run the real Convex functions against convex-test's
 * in-memory backend: RBAC enforcement, booking rules, the outbox and the
 * idempotent n8n write-back endpoints (including HMAC verification).
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { reminderKey } from "../convex/automation";
import { addDays, todayUtc } from "../convex/lib/dates";
import { signedHeaders } from "../convex/lib/signing";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");
const INBOUND_SECRET = "inbound-secret-for-tests-0123456789abcdef";
const OUTBOUND_SECRET = "outbound-secret-for-tests-0123456789abcdef";

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;

async function signUp(t: T, name: string, email: string) {
  const as = t.withIdentity({ name, email, subject: email, tokenIdentifier: `test|${email}` });
  const userId = (await as.mutation(api.users.ensureCurrentUser, {})) as Id<"users">;
  return { as, userId };
}

async function world() {
  const t = setup();
  const alice = await signUp(t, "Alice Owner", "alice@example.com");
  const bob = await signUp(t, "Bob Borrower", "bob@example.com");
  const carol = await signUp(t, "Carol Other", "carol@example.com");
  const admin = await signUp(t, "Ada Admin", "admin@example.com");
  await t.run((ctx) => ctx.db.patch(admin.userId, { role: "admin" }));
  const toolId = await alice.as.mutation(api.tools.create, {
    name: "  Cordless   drill ",
    category: "power_tools",
    condition: "good",
    description: "18V, two batteries.",
  });
  return { t, alice, bob, carol, admin, toolId };
}

const today = () => todayUtc();

describe("public catalogue", () => {
  it("exposes only name and category to anonymous visitors", async () => {
    const { t } = await world();
    const tools = await t.query(api.tools.listPublic, {});
    expect(tools).toHaveLength(1);
    expect(Object.keys(tools[0]).sort()).toEqual(["_id", "category", "name"]);
    expect(tools[0].name).toBe("Cordless drill"); // whitespace normalised
  });

  it("returns nothing from member-only queries when signed out", async () => {
    const { t } = await world();
    expect(await t.query(api.tools.list, {})).toEqual([]);
    expect(await t.query(api.loans.mine, {})).toEqual([]);
  });
});

describe("RBAC on listings", () => {
  it("rejects writes when signed out", async () => {
    const { t, toolId } = await world();
    await expect(t.mutation(api.tools.remove, { toolId })).rejects.toThrow(/sign in/i);
  });

  it("a user cannot edit or delete someone else's listing", async () => {
    const { carol, toolId } = await world();
    await expect(
      carol.as.mutation(api.tools.update, {
        toolId,
        name: "Mine now",
        category: "garden",
        condition: "worn",
        description: "",
      }),
    ).rejects.toThrow(/your own listings/);
    await expect(carol.as.mutation(api.tools.remove, { toolId })).rejects.toThrow(
      /your own listings/,
    );
  });

  it("an admin can delete any listing but not edit it", async () => {
    const { t, admin, toolId } = await world();
    await expect(
      admin.as.mutation(api.tools.update, {
        toolId,
        name: "Edited",
        category: "garden",
        condition: "worn",
        description: "",
      }),
    ).rejects.toThrow(/your own listings/);
    await admin.as.mutation(api.tools.remove, { toolId });
    expect(await t.query(api.tools.listPublic, {})).toHaveLength(0);
  });

  it("ADMIN_EMAILS promotes only explicitly verified emails", async () => {
    vi.stubEnv("ADMIN_EMAILS", "boss@example.com");
    try {
      const t = setup();
      const base = { name: "Boss", email: "boss@example.com", subject: "boss" };
      const unverified = t.withIdentity({ ...base, tokenIdentifier: "test|boss-a" });
      const verified = t.withIdentity({
        ...base,
        tokenIdentifier: "test|boss-b",
        emailVerified: true,
      });
      await unverified.mutation(api.users.ensureCurrentUser, {});
      await verified.mutation(api.users.ensureCurrentUser, {});
      expect((await unverified.query(api.users.me, {}))?.role).toBe("user");
      expect((await verified.query(api.users.me, {}))?.role).toBe("admin");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("admin-only functions refuse regular users", async () => {
    const { alice, bob } = await world();
    await expect(alice.as.query(api.loans.all, {})).rejects.toThrow(/Admin/);
    await expect(alice.as.query(api.admin.listUsers, {})).rejects.toThrow(/Admin/);
    await expect(
      alice.as.mutation(api.admin.setTrustedLender, { userId: bob.userId, trusted: true }),
    ).rejects.toThrow(/Admin/);
  });

  it("an admin can mark a trusted lender, visible in the catalogue", async () => {
    const { alice, bob, admin } = await world();
    await admin.as.mutation(api.admin.setTrustedLender, { userId: alice.userId, trusted: true });
    const [tool] = await bob.as.query(api.tools.list, {});
    expect(tool.owner).toEqual({ name: "Alice", trustedLender: true }); // first name only
  });
});

describe("borrowing flow and RBAC on loans", () => {
  it("runs request -> approve -> return, emitting one outbox event per step", async () => {
    const { t, alice, bob, toolId } = await world();
    const loanId = await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: today(),
      endDate: addDays(today(), 2),
    });
    await alice.as.mutation(api.loans.approve, { loanId });
    const [tool] = await bob.as.query(api.tools.list, {});
    expect(tool.availability.state).toBe("on_loan");
    await alice.as.mutation(api.loans.markReturned, { loanId });

    const events = await t.run((ctx) => ctx.db.query("outbox").collect());
    expect(events.map((e) => e.eventType)).toEqual([
      "loan.requested",
      "loan.approved",
      "loan.returned",
    ]);
    expect((await bob.as.query(api.loans.mine, {}))[0].status).toBe("returned");
  });

  it("cannot borrow your own tool", async () => {
    const { alice, toolId } = await world();
    await expect(
      alice.as.mutation(api.loans.request, { toolId, startDate: today(), endDate: today() }),
    ).rejects.toThrow(/own tool/);
  });

  it("validates date ranges server-side", async () => {
    const { bob, toolId } = await world();
    const req = (startDate: string, endDate: string) =>
      bob.as.mutation(api.loans.request, { toolId, startDate, endDate });
    await expect(req(addDays(today(), -1), today())).rejects.toThrow(/past/);
    await expect(req(addDays(today(), 3), addDays(today(), 1))).rejects.toThrow(/end date/);
    await expect(req(today(), addDays(today(), 40))).rejects.toThrow(/30 days/);
    await expect(req("2026-02-30", "2026-03-01")).rejects.toThrow(/valid/);
  });

  it("only the owner can approve, reject or mark returned", async () => {
    const { alice, bob, carol, admin, toolId } = await world();
    const loanId = await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: today(),
      endDate: today(),
    });
    for (const actor of [bob, carol, admin]) {
      await expect(actor.as.mutation(api.loans.approve, { loanId })).rejects.toThrow(/owner/);
      await expect(actor.as.mutation(api.loans.reject, { loanId })).rejects.toThrow(/owner/);
    }
    await alice.as.mutation(api.loans.approve, { loanId });
    for (const actor of [bob, carol, admin]) {
      await expect(actor.as.mutation(api.loans.markReturned, { loanId })).rejects.toThrow(
        /owner/,
      );
    }
  });

  it("only the borrower can cancel, and not after the loan started", async () => {
    const { alice, bob, carol, toolId } = await world();
    const loanId = await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: today(),
      endDate: today(),
    });
    await expect(carol.as.mutation(api.loans.cancel, { loanId })).rejects.toThrow(/your own/);
    await expect(alice.as.mutation(api.loans.cancel, { loanId })).rejects.toThrow(/your own/);
    await alice.as.mutation(api.loans.approve, { loanId });
    await expect(bob.as.mutation(api.loans.cancel, { loanId })).rejects.toThrow(/started/);
  });

  it("approving declines overlapping pending requests and blocks double booking", async () => {
    const { t, alice, bob, carol, toolId } = await world();
    const start = addDays(today(), 5);
    const bobLoan = await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: start,
      endDate: addDays(start, 2),
    });
    const carolLoan = await carol.as.mutation(api.loans.request, {
      toolId,
      startDate: addDays(start, 1),
      endDate: addDays(start, 3),
    });
    await alice.as.mutation(api.loans.approve, { loanId: bobLoan });
    expect((await t.run((ctx) => ctx.db.get(carolLoan)))?.status).toBe("rejected");
    await expect(
      carol.as.mutation(api.loans.request, { toolId, startDate: start, endDate: start }),
    ).rejects.toThrow(/already booked/);
  });

  it("cannot mark a loan as returned before it starts", async () => {
    const { alice, bob, toolId } = await world();
    const loanId = await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: addDays(today(), 3),
      endDate: addDays(today(), 4),
    });
    await alice.as.mutation(api.loans.approve, { loanId });
    await expect(alice.as.mutation(api.loans.markReturned, { loanId })).rejects.toThrow(
      /once it has started/,
    );
  });

  it("cannot approve a request whose start date has passed", async () => {
    const { t, alice, bob, toolId } = await world();
    const loanId = await t.run((ctx) =>
      ctx.db.insert("loans", {
        toolId,
        toolName: "Cordless drill",
        ownerId: alice.userId,
        borrowerId: bob.userId,
        startDate: addDays(today(), -1),
        endDate: addDays(today(), 1),
        status: "pending",
      }),
    );
    await expect(alice.as.mutation(api.loans.approve, { loanId })).rejects.toThrow(
      /already passed/,
    );
  });

  it("an overdue, unreturned loan blocks new bookings until it comes back", async () => {
    const { t, alice, bob, carol, toolId } = await world();
    const overdueId = await overdueLoan(t, alice.userId, bob.userId, toolId, 2);
    await expect(
      carol.as.mutation(api.loans.request, { toolId, startDate: today(), endDate: today() }),
    ).rejects.toThrow(/already booked/);

    await alice.as.mutation(api.loans.markReturned, { loanId: overdueId });
    await carol.as.mutation(api.loans.request, { toolId, startDate: today(), endDate: today() });
  });

  it("participants never see each other's email", async () => {
    const { alice, bob, toolId } = await world();
    await bob.as.mutation(api.loans.request, { toolId, startDate: today(), endDate: today() });
    const serialized = JSON.stringify([
      await alice.as.query(api.loans.incoming, {}),
      await bob.as.query(api.loans.mine, {}),
      await bob.as.query(api.tools.list, {}),
    ]);
    expect(serialized).not.toContain("@example.com");
  });
});

/** Insert an approved loan that ended `daysAgo` days ago. */
async function overdueLoan(t: T, ownerId: Id<"users">, borrowerId: Id<"users">, toolId: Id<"tools">, daysAgo = 2) {
  return t.run((ctx) =>
    ctx.db.insert("loans", {
      toolId,
      toolName: "Cordless drill",
      ownerId,
      borrowerId,
      startDate: addDays(today(), -daysAgo - 3),
      endDate: addDays(today(), -daysAgo),
      status: "approved",
    }),
  );
}

describe("idempotent automation write-back", () => {
  it("records a reminder once, however many times it is retried", async () => {
    const { t, alice, bob, toolId } = await world();
    const loanId = await overdueLoan(t, alice.userId, bob.userId, toolId);
    const key = reminderKey(loanId, today());
    const event = {
      loanId,
      kind: "overdue_reminder" as const,
      status: "sent" as const,
      channel: "email",
      idempotencyKey: key,
    };
    expect((await t.mutation(internal.automation.recordEvent, event)).result).toBe("created");
    expect((await t.mutation(internal.automation.recordEvent, event)).result).toBe("duplicate");
    expect((await t.mutation(internal.automation.recordEvent, event)).result).toBe("duplicate");
    const rows = await t.run((ctx) => ctx.db.query("automationEvents").collect());
    expect(rows).toHaveLength(1);
  });

  it("upgrades a failed attempt to sent without duplicating, never downgrades", async () => {
    const { t, alice, bob, toolId } = await world();
    const loanId = await overdueLoan(t, alice.userId, bob.userId, toolId);
    const base = {
      loanId,
      kind: "overdue_reminder" as const,
      channel: "email",
      idempotencyKey: reminderKey(loanId, today()),
    };
    await t.mutation(internal.automation.recordEvent, { ...base, status: "failed", detail: "SMTP down" });
    expect((await t.mutation(internal.automation.recordEvent, { ...base, status: "sent" })).result).toBe(
      "updated",
    );
    expect((await t.mutation(internal.automation.recordEvent, { ...base, status: "failed" })).result).toBe(
      "duplicate",
    );
    const rows = await t.run((ctx) => ctx.db.query("automationEvents").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("sent");
  });

  it("does not list a loan as overdue again once today's reminder was sent", async () => {
    const { t, alice, bob, toolId } = await world();
    const loanId = await overdueLoan(t, alice.userId, bob.userId, toolId, 2);
    const first = await t.query(internal.automation.listOverdue, {});
    expect(first.loans).toHaveLength(1);
    expect(first.loans[0]).toMatchObject({
      loanId,
      daysOverdue: 2,
      borrower: { name: "Bob", email: "bob@example.com" },
      ownerName: "Alice",
    });
    await t.mutation(internal.automation.recordEvent, {
      loanId,
      kind: "overdue_reminder",
      status: "sent",
      channel: "email",
      idempotencyKey: first.loans[0].reminderKey,
    });
    expect((await t.query(internal.automation.listOverdue, {})).loans).toHaveLength(0);
    // ...and the borrower sees it in the loan's activity feed (bonus).
    const [loan] = await bob.as.query(api.loans.mine, {});
    expect(loan.overdue).toBe(true);
    expect(loan.activity[0]).toMatchObject({ kind: "reminder", status: "sent" });
  });

  it("shows failure details to admins only, never to the loan parties", async () => {
    const { t, alice, bob, admin, toolId } = await world();
    const loanId = await overdueLoan(t, alice.userId, bob.userId, toolId);
    const detail = "550 mailbox bob@example.com unavailable at smtp.internal:25";
    await t.mutation(internal.automation.recordEvent, {
      loanId,
      kind: "overdue_reminder",
      status: "failed",
      channel: "email",
      idempotencyKey: reminderKey(loanId, today()),
      detail,
    });

    const [asBorrower] = await bob.as.query(api.loans.mine, {});
    const [asOwner] = await alice.as.query(api.loans.incoming, {});
    for (const loan of [asBorrower, asOwner]) {
      expect(loan.activity[0]).toMatchObject({ kind: "reminder", status: "failed" });
      expect(loan.activity[0].detail).toBeUndefined();
      expect(JSON.stringify(loan)).not.toContain("smtp.internal");
    }
    const [asAdmin] = await admin.as.query(api.loans.all, {});
    expect(asAdmin.activity[0].detail).toBe(detail);
  });

  it("refuses to reuse an idempotency key for another loan or kind", async () => {
    const { t, alice, bob, toolId } = await world();
    const loanA = await overdueLoan(t, alice.userId, bob.userId, toolId);
    const loanB = await overdueLoan(t, alice.userId, bob.userId, toolId, 5);
    const key = reminderKey(loanA, today());
    const event = { kind: "overdue_reminder" as const, channel: "email", idempotencyKey: key };
    await t.mutation(internal.automation.recordEvent, { ...event, loanId: loanA, status: "failed" });
    const res = await t.mutation(internal.automation.recordEvent, {
      ...event,
      loanId: loanB,
      status: "sent",
    });
    expect(res.result).toBe("key_conflict");
    const [row] = await t.run((ctx) => ctx.db.query("automationEvents").collect());
    expect(row).toMatchObject({ loanId: loanA, status: "failed" });
  });

  it("rejects notification confirmations for events we never emitted", async () => {
    const { t, alice, bob, toolId } = await world();
    const loanId = await overdueLoan(t, alice.userId, bob.userId, toolId);
    const res = await t.mutation(internal.automation.recordEvent, {
      loanId,
      kind: "request_notification",
      status: "sent",
      channel: "email",
      idempotencyKey: "made-up-event-id",
    });
    expect(res.result).toBe("unknown_event");
  });
});

describe("signed HTTP endpoints for n8n", () => {
  beforeEach(() => {
    vi.stubEnv("N8N_TO_LENDLOOP_SECRET", INBOUND_SECRET);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function call(t: T, method: string, path: string, body = "", secret = INBOUND_SECRET) {
    const headers = await signedHeaders(secret, { method, path, body });
    return t.fetch(path, {
      method,
      headers: { ...headers, "content-type": "application/json" },
      body: method === "GET" ? undefined : body,
    });
  }

  it("returns overdue loans only with a valid signature", async () => {
    const { t, alice, bob, toolId } = await world();
    await overdueLoan(t, alice.userId, bob.userId, toolId);

    const ok = await call(t, "GET", "/n8n/overdue-loans");
    expect(ok.status).toBe(200);
    expect((await ok.json()).loans).toHaveLength(1);

    const unsigned = await t.fetch("/n8n/overdue-loans", { method: "GET" });
    expect(unsigned.status).toBe(401);
    const wrongKey = await call(t, "GET", "/n8n/overdue-loans", "", "x".repeat(40));
    expect(wrongKey.status).toBe(401);
  });

  it("signs the query string too", async () => {
    const { t } = await world();
    const headers = await signedHeaders(INBOUND_SECRET, {
      method: "GET",
      path: "/n8n/overdue-loans",
      body: "",
    });
    const res = await t.fetch("/n8n/overdue-loans?asOf=2030-01-01", { method: "GET", headers });
    expect(res.status).toBe(401);
  });

  it("write-back is idempotent over HTTP and validates input", async () => {
    const { t, alice, bob, toolId } = await world();
    const loanId = await overdueLoan(t, alice.userId, bob.userId, toolId);
    const body = JSON.stringify({
      loanId,
      kind: "overdue_reminder",
      status: "sent",
      channel: "email",
      idempotencyKey: reminderKey(loanId, today()),
    });
    const first = await call(t, "POST", "/n8n/automation-events", body);
    const second = await call(t, "POST", "/n8n/automation-events", body);
    expect(await first.json()).toEqual({ result: "created" });
    expect(await second.json()).toEqual({ result: "duplicate" });

    const bad = await call(t, "POST", "/n8n/automation-events", JSON.stringify({ loanId }));
    expect(bad.status).toBe(400);
  });

  it("fails closed when the secret is not configured", async () => {
    vi.stubEnv("N8N_TO_LENDLOOP_SECRET", "");
    const { t } = await world();
    const res = await call(t, "GET", "/n8n/overdue-loans");
    expect(res.status).toBe(503);
  });
});

describe("outbound webhook delivery (Convex -> n8n)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv("N8N_LOAN_EVENTS_WEBHOOK_URL", "http://n8n.test/webhook/lendloop-loan-events");
    vi.stubEnv("LENDLOOP_TO_N8N_SECRET", OUTBOUND_SECRET);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("sends a signed, minimal payload to the owner on a new request", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response("accepted", { status: 202 });
      }),
    );
    const { t, bob, toolId } = await world();
    await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: today(),
      endDate: today(),
      note: "Private note for the owner",
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(calls).toHaveLength(1);
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers["x-lendloop-signature"]).toMatch(/^v1=/);
    const payload = JSON.parse(calls[0].init.body as string);
    expect(payload).toMatchObject({
      type: "loan.requested",
      recipient: { name: "Alice", email: "alice@example.com" },
      counterpartyName: "Bob",
      loan: { toolName: "Cordless drill" },
    });
    // Data minimisation: no borrower email, no note, no internal user ids.
    const raw = calls[0].init.body as string;
    expect(raw).not.toContain("bob@example.com");
    expect(raw).not.toContain("Private note");
    expect(raw).not.toContain("ownerId");
    const [row] = await t.run((ctx) => ctx.db.query("outbox").collect());
    expect(row.status).toBe("delivered");
    expect(payload.eventId).toBe(row.eventId);
  });

  it("skips, with the right reason, an event whose loan no longer exists", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { t, alice, bob, toolId } = await world();
    const loanId = await overdueLoan(t, alice.userId, bob.userId, toolId);
    const outboxId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("outbox", {
        eventId: "evt-orphan",
        loanId,
        eventType: "loan.approved",
        status: "pending",
        attempts: 0,
      });
      await ctx.db.delete(loanId);
      return id;
    });
    await t.action(internal.notifications.deliver, { outboxId });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await t.run((ctx) => ctx.db.get(outboxId))).toMatchObject({
      status: "skipped",
      lastError: "Loan no longer exists",
    });
  });

  it("retries with backoff and marks the delivery failed after the last attempt", async () => {
    const fetchMock = vi.fn(async () => new Response("boom", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const { t, bob, admin, toolId } = await world();
    await bob.as.mutation(api.loans.request, { toolId, startDate: today(), endDate: today() });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(fetchMock).toHaveBeenCalledTimes(6);
    const [row] = await t.run((ctx) => ctx.db.query("outbox").collect());
    expect(row).toMatchObject({ status: "failed", attempts: 6, lastError: "n8n responded 500" });
    // Visible to admins, never silent.
    const health = await admin.as.query(api.admin.automationHealth, {});
    expect(health.failedDeliveries).toHaveLength(1);
  });
});
