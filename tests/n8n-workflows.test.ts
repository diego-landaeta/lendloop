// @vitest-environment node
/**
 * Static checks on the exported n8n workflows plus a cross-implementation
 * test: the JavaScript inside the n8n Code nodes is executed here (with
 * n8n's `$env`, `$input`, `$json` and `$()` stubbed) to prove that
 *  - n8n accepts signatures produced by Convex (lib/signing.ts), and
 *  - Convex accepts signatures produced by n8n.
 * n8n itself is not started by this test.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { signedHeaders, verify } from "../convex/lib/signing";

const DIR = join(__dirname, "..", "n8n", "workflows");
const require_ = createRequire(import.meta.url);

type N8nNode = {
  name: string;
  type: string;
  parameters: Record<string, unknown>;
  credentials?: Record<string, unknown>;
  settings?: unknown;
  retryOnFail?: boolean;
  maxTries?: number;
  onError?: string;
};
type Workflow = {
  id: string;
  name: string;
  nodes: N8nNode[];
  connections: Record<string, { main: { node: string }[][] }>;
  settings: Record<string, unknown>;
};

const workflows: Record<string, Workflow> = Object.fromEntries(
  readdirSync(DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => [f, JSON.parse(readFileSync(join(DIR, f), "utf8")) as Workflow]),
);
const byName = (wf: Workflow, name: string) => {
  const found = wf.nodes.find((n) => n.name === name);
  if (!found) throw new Error(`node ${name} not found`);
  return found;
};
const codeOf = (wf: Workflow, name: string) => byName(wf, name).parameters.jsCode as string;

const loanEvents = workflows["01-loan-event-notifications.json"];
const overdue = workflows["02-overdue-reminders.json"];
const errorWf = workflows["00-error-alert.json"];

const OUT_SECRET = "convex-to-n8n-secret-for-tests-0123456789";
const IN_SECRET = "n8n-to-convex-secret-for-tests-0123456789";
const env = {
  LENDLOOP_TO_N8N_SECRET: OUT_SECRET,
  N8N_TO_LENDLOOP_SECRET: IN_SECRET,
  LENDLOOP_CONVEX_SITE_URL: "http://host.docker.internal:3211",
};

/** Run an n8n Code node body with a minimal stand-in for its sandbox. */
function runCode(
  jsCode: string,
  ctx: { json?: unknown; input?: unknown[]; nodes?: Record<string, unknown> },
) {
  const $input = { first: () => ({ json: ctx.input?.[0] }), all: () => (ctx.input ?? []).map((json) => ({ json })) };
  const $ = (name: string) => ({ item: { json: ctx.nodes?.[name] } });
  const fn = new Function("$env", "$input", "$json", "$", "require", "Buffer", jsCode);
  return fn(env, $input, ctx.json, $, require_, Buffer);
}

describe("exported workflows", () => {
  it("contain no secrets, only env/credential references", () => {
    for (const [file, wf] of Object.entries(workflows)) {
      const raw = JSON.stringify(wf);
      expect(raw, file).not.toMatch(/[0-9a-f]{40,}/i); // no long hex keys
      expect(raw, file).not.toMatch(/"(password|apiKey|token|secret)"\s*:/i);
      for (const node of wf.nodes) {
        for (const cred of Object.values(node.credentials ?? {})) {
          expect(Object.keys(cred as object).sort(), `${file}/${node.name}`).toEqual(["id", "name"]);
        }
      }
    }
  });

  it("wire every connection to an existing node", () => {
    for (const wf of Object.values(workflows)) {
      const names = new Set(wf.nodes.map((n) => n.name));
      for (const [from, { main }] of Object.entries(wf.connections)) {
        expect(names.has(from)).toBe(true);
        for (const target of main.flat()) expect(names.has(target.node), target.node).toBe(true);
      }
    }
  });

  it("route failures to the error workflow and retry network/email steps", () => {
    for (const wf of [loanEvents, overdue]) {
      expect(wf.settings.errorWorkflow).toBe(errorWf.id);
      expect(wf.settings.saveDataSuccessExecution).toBe("none");
      for (const node of wf.nodes) {
        if (node.type.endsWith(".httpRequest") || node.type.endsWith(".emailSend")) {
          expect(node.retryOnFail, node.name).toBe(true);
          expect(node.maxTries, node.name).toBeGreaterThanOrEqual(3);
        }
      }
    }
  });
});

describe("n8n <-> Convex signature compatibility", () => {
  const payload = {
    eventId: "8c6f0a5e-1111-4a5b-9c1d-123456789abc",
    type: "loan.requested",
    occurredAt: "2026-12-03T10:00:00.000Z",
    recipient: { name: "Alice", email: "alice@example.com" },
    counterpartyName: "Bob",
    loan: { id: "loan123", toolName: "Cordless drill", startDate: "2026-12-04", endDate: "2026-12-06", status: "pending" },
  };

  async function webhookItem(secret = OUT_SECRET, mutate?: (body: typeof payload) => void) {
    const body = JSON.stringify(payload);
    const headers = await signedHeaders(secret, {
      method: "POST",
      path: "/webhook/lendloop-loan-events",
      body,
    });
    const parsed = JSON.parse(body);
    mutate?.(parsed);
    return { headers, body: parsed };
  }

  it("n8n accepts an event signed by Convex", async () => {
    const [out] = runCode(codeOf(loanEvents, "Verify signature"), { input: [await webhookItem()] });
    expect(out.json).toMatchObject({ valid: true, reason: null, event: payload });
  });

  it("n8n rejects a tampered event or a wrong secret", async () => {
    const tampered = await webhookItem(OUT_SECRET, (b) => (b.recipient.email = "evil@example.com"));
    expect(runCode(codeOf(loanEvents, "Verify signature"), { input: [tampered] })[0].json).toMatchObject({
      valid: false,
      reason: "bad_signature",
      event: null,
    });
    const wrongKey = await webhookItem("x".repeat(40));
    expect(runCode(codeOf(loanEvents, "Verify signature"), { input: [wrongKey] })[0].json.valid).toBe(false);
    const unsigned = { headers: {}, body: payload };
    expect(runCode(codeOf(loanEvents, "Verify signature"), { input: [unsigned] })[0].json.reason).toBe(
      "missing_or_malformed_headers",
    );
  });

  it("composes a minimal email for each event type", () => {
    for (const type of ["loan.requested", "loan.approved", "loan.rejected", "loan.cancelled", "loan.returned"]) {
      const out = runCode(codeOf(loanEvents, "Compose message"), { json: { event: { ...payload, type } } });
      expect(Object.keys(out.json).sort()).toEqual(["eventId", "loanId", "subject", "text", "to"]);
      expect(out.json.to).toBe("alice@example.com");
      expect(out.json.subject).toContain("Cordless drill");
    }
  });

  it("Convex accepts the write-back signed by n8n (sent and failed)", async () => {
    const compose = { eventId: payload.eventId, loanId: "loan123" };
    for (const node of ["Sign write-back (sent)", "Sign write-back (failed)"]) {
      const out = runCode(codeOf(loanEvents, node), {
        json: { error: { message: "SMTP timeout" } },
        nodes: { "Compose message": compose },
      });
      const result = await verify(IN_SECRET, {
        method: "POST",
        path: "/n8n/automation-events",
        body: out.json.body,
        timestamp: out.json.timestamp,
        signature: out.json.signature,
      });
      expect(result, node).toEqual({ ok: true });
      const body = JSON.parse(out.json.body);
      expect(body).toMatchObject({ kind: "request_notification", idempotencyKey: payload.eventId });
      if (node.includes("failed")) expect(body.detail).toBe("SMTP timeout");
    }
  });

  it("Convex accepts the signed overdue-loans request (path + query signed)", async () => {
    const [out] = runCode(codeOf(overdue, "Sign request"), {});
    const url = new URL(out.json.url);
    expect(url.origin).toBe(env.LENDLOOP_CONVEX_SITE_URL);
    const result = await verify(IN_SECRET, {
      method: "GET",
      path: url.pathname + url.search,
      body: "",
      timestamp: out.json.timestamp,
      signature: out.json.signature,
    });
    expect(result).toEqual({ ok: true });
  });

  it("reminder write-back is keyed by the daily reminderKey", async () => {
    const compose = { loanId: "loan123", reminderKey: "overdue:loan123:2026-12-03" };
    const out = runCode(codeOf(overdue, "Sign status (sent)"), { json: {}, nodes: { "Compose reminder": compose } });
    expect(JSON.parse(out.json.body)).toMatchObject({
      kind: "overdue_reminder",
      status: "sent",
      idempotencyKey: "overdue:loan123:2026-12-03",
    });
  });

  it("fails loudly when the secret is missing", async () => {
    const code = codeOf(loanEvents, "Verify signature");
    const fn = new Function("$env", "$input", "require", "Buffer", code);
    expect(() => fn({}, { first: () => ({ json: {} }) }, require_, Buffer)).toThrow(/not configured/);
  });
});
