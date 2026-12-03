# LendLoop

> Borrow what you need. Lend what you don't.

LendLoop is a small neighbourhood tool library. Members list the tools they own,
borrow tools from each other for a date range, and get notified by email when
something happens. Overdue loans get a daily reminder.

**Stack:** Next.js 16 (App Router) · Clerk (auth) · Convex (data + backend logic) ·
n8n (automations, self-hosted with Docker) · TypeScript · Tailwind CSS.

---

## Contents

1. [Features](#features)
2. [Architecture](#architecture)
3. [Local setup](#local-setup)
4. [Environment variables](#environment-variables)
5. [Roles and authorization (RBAC)](#roles-and-authorization-rbac)
6. [n8n integration](#n8n-integration)
7. [Security and data minimisation](#security-and-data-minimisation)
8. [Testing](#testing)
9. [Project structure](#project-structure)
10. [What I would change for production](#what-i-would-change-for-production)

---

## Features

**Public page (`/`)**: company name, tagline, a read-only list of available tools
(name and category only, no owner data) read from Convex on the server, and a
"Sign in to lend or borrow" button wired to Clerk.

**Members**

| View | What you can do |
| --- | --- |
| **Browse** (`/tools`) | Every tool with its availability (Available / On loan, back after…), filter by category, request a tool for a date range with an optional note. Already-booked ranges are shown before you pick dates. |
| **My listings** (`/listings`) | Create, edit and delete your listings (name, category, condition, short description). Pending-request count per tool. |
| **My requests** (`/requests`) | Loans where you are the borrower. Withdraw a pending request or cancel an approved booking before it starts. |
| **Incoming** (`/incoming`) | Requests on your tools. Approve, decline, mark as returned. |
| **Admin** (`/admin`) | Every loan (filter by status), members list with a **Trusted Lender** toggle, automation health (failed webhooks with a Retry button, failed n8n actions). Admins can also remove any listing from Browse. |

Every loan card shows its **automation activity** (bonus), e.g.
"Overdue reminder sent · 2 days ago" or "Approval notice failed". The technical
reason of a failure (SMTP error, etc.) is only shown to admins.

Booking rules enforced on the server: no borrowing your own tool, dates must be
valid, start today or later, last at most 30 days and start within 180 days;
no overlap with an approved loan (an overdue loan that has not been returned
keeps the tool blocked until it comes back). A request cannot be approved once
its start date has passed, and a loan can only be marked as returned once it
has started. Approving a request automatically declines
overlapping pending requests (and notifies those borrowers).

---

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[Next.js app<br/>React + Convex client]
  end
  Clerk[(Clerk)]
  subgraph Convex
    F[Queries / mutations<br/>RBAC checks]
    DB[(Tables: users, tools,<br/>loans, outbox,<br/>automationEvents)]
    A[deliver action<br/>sign + retry]
    H[HTTP actions<br/>/n8n/* verify HMAC]
  end
  subgraph n8n [n8n in Docker]
    W1[Loan event notifications]
    W2[Overdue reminders<br/>daily 09:00 UTC]
    WE[Error alert workflow]
  end
  Mail[(SMTP<br/>Mailpit locally)]

  UI -- sign in --> Clerk
  UI -- Clerk JWT --> F
  F -- loan change + outbox row<br/>in one transaction --> DB
  DB -. scheduled .-> A
  A -- signed POST --> W1
  W1 --> Mail
  W1 -- signed write-back --> H
  W2 -- signed GET overdue --> H
  W2 --> Mail
  W2 -- signed write-back --> H
  H --> DB
  W1 & W2 -. on failure .-> WE --> Mail
```

**Key design choices**

- **Convex is the single source of truth for authorization.** Clerk only
  proves identity. Roles (`admin` / `user`) and the Trusted Lender flag live in
  the Convex `users` table and every function checks them. The UI hides
  buttons for convenience only.
- **Transactional outbox.** A mutation that changes a loan also inserts an
  `outbox` row and schedules its delivery in the same transaction, so a state
  change can never happen without its notification being queued (and vice versa).
- **At-least-once delivery + idempotent consumers.** Convex retries webhook
  delivery with exponential backoff; n8n de-duplicates by `eventId`; every
  write-back into Convex is idempotent by key.
- **Pure policy module.** All permission rules are small pure functions in
  `convex/lib/permissions.ts`, easy to review and unit-test.
- **Calendar dates as `YYYY-MM-DD` strings (UTC)** so ranges compare
  lexicographically and indexes can range-scan (`by_status_endDate` finds overdue
  loans without a table scan).

---

## Local setup

Requirements: Node.js 22.12+ (developed with 24), npm, Docker (only for n8n).

### 1. App + Convex (no Convex account needed)

```bash
npm install
cp .env.example .env.local

# When asked, choose "Start without an account (run Convex locally)".
# It runs a local Convex backend, pushes the functions and writes
# CONVEX_DEPLOYMENT and NEXT_PUBLIC_CONVEX_URL into .env.local.
npx convex dev
```

The first `convex dev` stops and asks for `CLERK_JWT_ISSUER_DOMAIN` (see
[Auth setup](#2-auth-setup-clerk--convex)). Set it and run `convex dev` again:

```bash
npx convex env set CLERK_JWT_ISSUER_DOMAIN https://<your-app>.clerk.accounts.dev
npx convex env set ADMIN_EMAILS you@example.com     # optional bootstrap admin
npm run seed                                        # optional demo data
```

In another terminal:

```bash
npm run dev      # http://localhost:3000
```

### 2. Auth setup (Clerk ↔ Convex)

- **Development:** with no Clerk keys in `.env.local`, Clerk's keyless mode
  generates temporary development keys so you can try sign-in locally.
- **Production (or any real use):** create a Clerk application, put its keys in
  `.env.local` / your host's env, and enable the **Convex integration** in the
  Clerk Dashboard. Then set `CLERK_JWT_ISSUER_DOMAIN` in Convex to the Clerk
  Frontend API URL so Convex accepts Clerk's tokens.
- If Convex cannot verify the Clerk token (integration not enabled, wrong
  issuer domain), the member pages show a "the backend can't verify your
  session" notice instead of failing silently.

Admins: either list emails in the `ADMIN_EMAILS` Convex env var (applied on
next sign-in, only when the token marks the email as verified) or promote a user from the CLI (internal function, not callable
from browsers):

```bash
npx convex run users:setRole '{"email":"you@example.com","role":"admin"}'
```

You can also exercise the backend without Clerk by impersonating an identity
from the CLI (dev deployments only):

```bash
npx convex run users:ensureCurrentUser '{}' --identity '{"subject":"u1","tokenIdentifier":"dev|u1","name":"Ana Dev","email":"ana@example.com"}'
npx convex run tools:list '{}' --identity '{"subject":"u1","tokenIdentifier":"dev|u1"}'
```

### 3. n8n + Mailpit (Docker)

```bash
cp n8n/.env.example n8n/.env
# fill in each secret with: openssl rand -hex 32

./n8n/setup.sh            # docker compose up + import SMTP credential stub + workflows
```

Then:

1. Open <http://localhost:5678> and create the local owner account.
2. Activate **LendLoop – Loan event notifications** and
   **LendLoop – Overdue reminders** (the error workflow needs no activation).
3. Point Convex at n8n with the **same** secrets:

```bash
npx convex env set N8N_LOAN_EVENTS_WEBHOOK_URL http://localhost:5678/webhook/lendloop-loan-events
npx convex env set LENDLOOP_TO_N8N_SECRET <value from n8n/.env>
npx convex env set N8N_TO_LENDLOOP_SECRET <value from n8n/.env>
```

Emails land in Mailpit: <http://localhost:8025>. Stop everything with
`docker compose down`.

> n8n reaches the Convex local backend through `host.docker.internal:3211`
> (the local backend listens on all interfaces). If a host firewall blocks
> Docker-to-host traffic, allow it, or run n8n with `network_mode: host` and
> use `http://127.0.0.1:3211`.

---

## Environment variables

| Where | Variable | Purpose |
| --- | --- | --- |
| `.env.local` (Next.js) | `NEXT_PUBLIC_CONVEX_URL` | Convex client URL (written by `convex dev`). |
| | `CONVEX_DEPLOYMENT` | Deployment targeted by the `convex` CLI (written by `convex dev`). |
| | `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | Clerk keys. Optional in development (keyless mode); required in production. |
| Convex deployment (`npx convex env set`) | `CLERK_JWT_ISSUER_DOMAIN` | Clerk Frontend API URL; Convex validates JWTs against it. |
| | `ADMIN_EMAILS` | Comma-separated bootstrap admins (optional). |
| | `N8N_LOAN_EVENTS_WEBHOOK_URL` | n8n webhook for loan events. |
| | `LENDLOOP_TO_N8N_SECRET` | HMAC secret, Convex → n8n. |
| | `N8N_TO_LENDLOOP_SECRET` | HMAC secret, n8n → Convex. |
| `n8n/.env` (Docker) | `N8N_ENCRYPTION_KEY` | Encrypts n8n credentials at rest. |
| | `LENDLOOP_TO_N8N_SECRET`, `N8N_TO_LENDLOOP_SECRET` | Same values as in Convex. |
| | `LENDLOOP_CONVEX_SITE_URL` | Convex HTTP actions URL as seen from n8n. |
| | `LENDLOOP_FROM_EMAIL`, `LENDLOOP_OPS_EMAIL` | Sender and ops-alert recipient. |

Secrets are never committed: `.env*` is git-ignored except the `.env.example`
templates, and the workflow JSON only references `$env` variables and a
credential by id/name.

---

## Roles and authorization (RBAC)

Enforced inside Convex functions (`convex/lib/permissions.ts`,
`convex/lib/auth.ts`) and covered by tests.

| Action | user | admin |
| --- | --- | --- |
| See public catalogue (name + category) | ✓ (even signed out) | ✓ |
| Browse with availability, request a tool | ✓ (not own tools) | ✓ |
| Create listing | ✓ | ✓ |
| Edit listing | own only | own only |
| Delete listing | own only (not while lent out) | **any** |
| Approve / decline request | own tools, pending only (approve: not after start date) | own tools only |
| Mark returned | own tools, approved and started | own tools only |
| Withdraw / cancel request | own requests, before start | own requests, before start |
| See every loan | – | ✓ |
| Mark Trusted Lender | – | ✓ |
| Retry failed webhook deliveries | – | ✓ |
| Change roles | CLI only (`internalMutation`) | CLI only |

Notes:

- Admins moderate (delete any listing, see all loans) but do **not** act on
  other people's loans; only the parties involved do.
- Member-only queries return empty results when signed out, mutations throw
  `UNAUTHENTICATED`, admin functions throw `FORBIDDEN` for non-admins.
- The member layout (`src/app/(app)/layout.tsx`) also refuses to render
  without a Clerk session (`auth.protect()`), as defence in depth.

---

## n8n integration

Workflow exports live in [`n8n/workflows/`](n8n/workflows):

| File | Workflow |
| --- | --- |
| `01-loan-event-notifications.json` | Webhook → verify HMAC → 401 or 202 → drop redeliveries (`eventId`) → compose email → send (3 tries) → signed write-back `sent`/`failed` to Convex → on failure, fail the run. |
| `02-overdue-reminders.json` | Daily 09:00 UTC → signed `GET /n8n/overdue-loans` → one item per loan → email borrower (3 tries) → signed write-back keyed by `reminderKey` → on failure, fail the run. |
| `00-error-alert.json` | Error Trigger → email ops with workflow, execution link, failing node and error message (no payload data). Configured as the error workflow of the two above. |

### Signing scheme (both directions)

```
X-LendLoop-Timestamp: <unix seconds>
X-LendLoop-Signature: v1=<hex HMAC-SHA256(secret, `${timestamp}.${METHOD}.${path+query}.${rawBody}`)>
```

- Separate secrets per direction, so a leaked n8n → Convex secret cannot forge
  Convex → n8n events and vice versa.
- The timestamp is signed and must be within ±5 minutes (replay window).
- Method, path **and query string** are signed, so a signature cannot be
  replayed against another endpoint or with different parameters.
- Constant-time comparison (`crypto.subtle.verify` in Convex,
  `crypto.timingSafeEqual` in n8n). Secrets shorter than 32 characters are refused.
- Missing configuration fails closed: Convex answers `503`, n8n throws (→ error
  workflow).

### Convex HTTP endpoints (for n8n)

| Endpoint | Description |
| --- | --- |
| `GET /n8n/overdue-loans?asOf=YYYY-MM-DD` | Approved loans past their end date without a successful reminder today: `loanId`, `reminderKey`, borrower first name + email, owner first name, tool name, end date, days overdue. |
| `POST /n8n/automation-events` | `{ loanId, kind, status, channel, idempotencyKey, detail?, occurredAt? }`. Validated and size-limited (16 KB). For notifications the key must be an `eventId` Convex actually emitted for that loan; reusing a key for another loan or kind returns `409`. |

### Reliability and error handling

| Failure | What happens |
| --- | --- |
| n8n down / non-2xx / timeout (10 s) | Convex retries up to 6 attempts with exponential backoff (30 s → 8 min). Then the outbox row is `failed`, shown in Admin → Automation health with a **Retry** button, and logged. |
| Convex redelivers an event n8n already accepted | n8n "Remove Duplicates" on `eventId` drops it. |
| SMTP error | Email node retries 3×; then the failure is written back to Convex (`failed`, visible on the loan card and in Admin) and the run fails → error workflow emails ops. |
| Convex unreachable from n8n | HTTP nodes retry 3×; then the run fails → error workflow. |
| Workflow re-run the same day | Convex no longer lists loans already reminded today; write-backs with the same key are no-ops (`duplicate`). |
| A retry succeeds after a failure | The same key upgrades `failed` → `sent`; a late `failed` never downgrades a `sent`. |

On the n8n side the success branch is positioned above the failure branch so
that, with execution order v1, successful items are written back before a
failing item stops the run.

---

## Security and data minimisation

- **Least data to the public:** `tools.listPublic` returns `_id`, `name` and
  `category`, nothing else (asserted in tests).
- **Least data between members:** other users only ever see a first name and
  the Trusted Lender badge. Emails are never returned to members' browsers;
  raw automation failure details (which may contain an SMTP address) are shown
  to admins only.
- **Least data to n8n:** the webhook payload contains the event id and type,
  the recipient's first name and email, the counterparty's first name, the tool
  name and the dates. No notes, descriptions, user ids or the other party's
  email (asserted in tests). The overdue endpoint returns the same kind of
  minimum.
- **n8n retention:** workflows do not store successful executions
  (`saveDataSuccessExecution: none`), executions are pruned after 7 days, and
  the error alert contains no personal data, only an execution link.
- **Identity from the token, not the client:** name and email come from the
  verified Clerk JWT in `users.ensureCurrentUser`; no mutation accepts a user id
  to act "as" someone.
- **Input validation:** Convex validators on every argument, plus length limits,
  date validation and status-transition checks on the server; HTTP endpoints
  validate JSON shape, size and ids (`normalizeId`).
- **Internal-only functions:** role changes, seeding, outbox delivery and the
  n8n-facing logic are `internal*` functions, unreachable from the browser.
- **Network exposure:** Docker ports bind to `127.0.0.1` only.
- **Known trade-off:** n8n Code nodes read secrets via `$env`, which requires
  `N8N_BLOCK_ENV_ACCESS_IN_NODE=false`. It keeps secrets out of the exported
  JSON, but any Code node can read the container env. Acceptable for a
  single-purpose n8n; see production notes.

---

## Testing

```bash
npm test            # vitest (no browser, no Docker)
npm run typecheck   # tsc for the app and for convex/
npm run lint
npm run build
```

GitHub Actions (`.github/workflows/ci.yml`) runs typecheck, lint and tests on Node 22.

| Suite | Covers |
| --- | --- |
| `tests/signing.test.ts` | HMAC sign/verify, tampering, wrong secret, method/path binding, replay window, malformed headers, weak secrets. |
| `tests/permissions.test.ts` | The pure RBAC policy. |
| `tests/convex.test.ts` | Real Convex functions on [`convex-test`](https://docs.convex.dev/testing/convex-test): RBAC enforcement, booking rules, public data shape, no email leaks, outbox payload minimisation, retries/backoff to `failed`, idempotent write-back (direct and over signed HTTP), overdue listing. |
| `tests/n8n-workflows.test.ts` | Runs the JavaScript of the exported n8n Code nodes against the Convex signing code (both directions); checks the JSON has no secrets, valid connections, retries and error workflow configured. |

---

## Project structure

```
convex/
  schema.ts            tables and indexes
  users.ts             user provisioning, `me`, CLI-only setRole
  tools.ts             listings (public + member queries, CRUD)
  loans.ts             request / approve / reject / cancel / return + views
  admin.ts             admin-only queries and mutations
  notifications.ts     outbox delivery to n8n (sign, retry, backoff)
  automation.ts        overdue listing + idempotent write-back (internal)
  http.ts              signed HTTP endpoints for n8n
  seed.ts              demo data (internal)
  auth.config.ts       trust Clerk JWTs
  lib/
    signing.ts         HMAC scheme shared by both directions
    permissions.ts     pure RBAC policy
    auth.ts            current user / requireUser / requireAdmin
    outbox.ts          enqueue events, activity feed
    dates.ts, validators.ts
src/
  app/page.tsx         public landing page (server-rendered list)
  app/(app)/…          member pages: tools, listings, requests, incoming, admin
  components/          UI primitives, loan card, header, auth gate
  lib/format.ts        labels, date/relative-time formatting, error messages
  proxy.ts             Clerk middleware (session for server code)
n8n/
  workflows/*.json     exported workflows
  setup.sh             start stack + import
  .env.example
docker-compose.yml     n8n + Mailpit
tests/                 vitest suites
```

---

## What I would change for production

- **Secrets:** move n8n secrets to n8n external secrets / a vault instead of
  container env, and turn `N8N_BLOCK_ENV_ACCESS_IN_NODE` back on. Rotate HMAC
  secrets with a key id (`v1`, `v2`) accepted side by side during rotation.
- **Raw-body verification in n8n:** verify the signature over the raw request
  bytes (webhook "Raw body" option) rather than the re-serialised JSON. It works
  today because Convex signs `JSON.stringify` of a string-only payload, but raw
  bytes remove that assumption.
- **Users:** sync users through a Clerk webhook (svix-verified) instead of the
  on-sign-in upsert; manage roles through Clerk Organizations or an audited
  admin UI; keep an audit log of admin actions (deletions, trusted flag).
- **Outbox:** a cron that re-queues `pending` rows stuck after a crash and
  flags deliveries accepted by n8n but never confirmed; dead-letter alerts
  (Slack/PagerDuty) instead of only the admin panel; prune old rows.
- **Email:** a transactional provider (Postmark, SES) with templates, bounce
  handling and per-user notification preferences / unsubscribe.
- **Scale:** paginate catalogue and loan lists (`usePaginatedQuery`),
  denormalise availability on the tool document, rate-limit request creation.
- **Time zones:** store each user's time zone so "today" and "overdue" follow
  local dates instead of UTC.
- **Ops:** n8n in queue mode with Postgres, HTTPS everywhere, uptime checks on
  the webhook, Convex log streaming, and Playwright end-to-end tests in CI
  against a preview deployment.

---

## License

MIT, see [LICENSE](LICENSE).
