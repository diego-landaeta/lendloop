"use client";

import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { LoanCard } from "@/components/LoanCard";
import { useAction } from "@/components/useAction";
import { Badge, Button, Card, EmptyState, ErrorText, PageHeader, Skeleton } from "@/components/ui";
import { STATUS_LABELS, timeAgo, type LoanStatus } from "@/lib/format";

const STATUSES: LoanStatus[] = ["pending", "approved", "returned", "rejected", "cancelled"];

export default function AdminPage() {
  const me = useQuery(api.users.me);
  if (me === undefined) return <Skeleton />;
  if (me?.role !== "admin") {
    // UI nicety only: every admin query/mutation re-checks the role server-side.
    return <EmptyState title="Admins only">You don&apos;t have access to this page.</EmptyState>;
  }
  return (
    <>
      <PageHeader
        title="Admin"
        description="Moderate listings, review every loan and keep an eye on automations."
      />
      <div className="space-y-12">
        <AutomationHealth />
        <Members />
        <AllLoans />
      </div>
    </>
  );
}

function AutomationHealth() {
  const health = useQuery(api.admin.automationHealth);
  const retry = useMutation(api.admin.retryDelivery);
  const { run, pending, error } = useAction();
  if (health === undefined) return <Skeleton rows={1} />;
  const failures = health.failedDeliveries.length + health.failedEvents.length;

  return (
    <section>
      <h2 className="mb-3 text-sm font-medium text-ink-2">Automation health</h2>
      <Card>
        <div className="flex flex-wrap gap-3 text-sm">
          <Badge tone={failures ? "red" : "green"}>
            {failures ? `${failures} failure${failures > 1 ? "s" : ""}` : "All deliveries healthy"}
          </Badge>
          <Badge>{health.pendingDeliveries} webhook(s) queued</Badge>
        </div>
        {failures > 0 && (
          <ul className="mt-4 divide-y divide-line text-sm">
            {health.failedDeliveries.map((d) => (
              <li key={d._id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  Webhook <code className="text-xs">{d.eventType}</code> failed after {d.attempts}{" "}
                  attempts · {timeAgo(d.at)}
                  <span className="block text-xs text-red-700">{d.lastError}</span>
                </span>
                <Button
                  variant="secondary"
                  disabled={pending}
                  onClick={() => run(() => retry({ outboxId: d._id }))}
                >
                  Retry
                </Button>
              </li>
            ))}
            {health.failedEvents.map((e) => (
              <li key={e._id} className="py-2">
                n8n reported a failed {e.kind.replace("_", " ")} · {timeAgo(e.at)}
                {e.detail && <span className="block text-xs text-red-700">{e.detail}</span>}
              </li>
            ))}
          </ul>
        )}
        <ErrorText>{error}</ErrorText>
      </Card>
    </section>
  );
}

function Members() {
  const users = useQuery(api.admin.listUsers);
  const setTrusted = useMutation(api.admin.setTrustedLender);
  const { run, pending, error } = useAction();
  const toggle = (userId: Id<"users">, trusted: boolean) =>
    run(() => setTrusted({ userId, trusted }));

  return (
    <section>
      <h2 className="mb-3 text-sm font-medium text-ink-2">Members</h2>
      {users === undefined ? (
        <Skeleton rows={2} />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line text-xs text-ink-2">
              <tr>
                <th className="px-4 py-2.5 font-medium">Name</th>
                <th className="px-4 py-2.5 font-medium">Role</th>
                <th className="px-4 py-2.5 font-medium">Listings</th>
                <th className="px-4 py-2.5 font-medium">Trusted lender</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {users.map((u) => (
                <tr key={u._id}>
                  <td className="px-4 py-2.5">{u.name}</td>
                  <td className="px-4 py-2.5">
                    <Badge tone={u.role === "admin" ? "blue" : "neutral"}>{u.role}</Badge>
                  </td>
                  <td className="px-4 py-2.5">{u.listings}</td>
                  <td className="px-4 py-2.5">
                    <label className="inline-flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={u.trustedLender}
                        disabled={pending}
                        onChange={(e) => toggle(u._id, e.target.checked)}
                        className="size-4 accent-[var(--color-accent)]"
                      />
                      <span className="text-ink-2">{u.trustedLender ? "Trusted" : "—"}</span>
                    </label>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
      <p className="mt-2 text-xs text-ink-2">
        To remove a listing, use “Remove listing” on the Browse page.
      </p>
    </section>
  );
}

function AllLoans() {
  const [status, setStatus] = useState<LoanStatus | undefined>();
  const loans = useQuery(api.loans.all, { status });

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium text-ink-2">All loans</h2>
        <select
          aria-label="Filter loans by status"
          value={status ?? ""}
          onChange={(e) => setStatus((e.target.value || undefined) as LoanStatus | undefined)}
          className="h-8 rounded-lg border border-line bg-white px-2 text-sm"
        >
          <option value="">All statuses</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABELS[s]}
            </option>
          ))}
        </select>
      </div>
      {loans === undefined ? (
        <Skeleton />
      ) : loans.length === 0 ? (
        <EmptyState title="No loans match." />
      ) : (
        <div className="space-y-3">
          {loans.map((loan) => (
            <LoanCard key={loan._id} loan={loan} counterpartyLabel="borrower" />
          ))}
        </div>
      )}
    </section>
  );
}
