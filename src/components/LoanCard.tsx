import type { ReactNode } from "react";
import type { Id } from "../../convex/_generated/dataModel";
import {
  activityLabel,
  formatRange,
  STATUS_LABELS,
  timeAgo,
  type Activity,
  type LoanStatus,
} from "@/lib/format";
import { Badge } from "./ui";

export type LoanView = {
  _id: Id<"loans">;
  toolName: string;
  startDate: string;
  endDate: string;
  note?: string;
  status: LoanStatus;
  overdue: boolean;
  counterparty: { name: string; trustedLender: boolean };
  ownerName?: string;
  borrowerName?: string;
  activity: Activity[];
};

const STATUS_TONE = {
  pending: "amber",
  approved: "green",
  rejected: "neutral",
  cancelled: "neutral",
  returned: "blue",
} as const;

export function LoanStatusBadge({ status, overdue }: { status: LoanStatus; overdue?: boolean }) {
  if (overdue) return <Badge tone="red">Overdue</Badge>;
  return <Badge tone={STATUS_TONE[status]}>{STATUS_LABELS[status]}</Badge>;
}

export function TrustedBadge() {
  return (
    <span title="Marked as a Trusted Lender by an admin">
      <Badge tone="green">✓ Trusted lender</Badge>
    </span>
  );
}

/** Bonus: the automation trail for a loan ("Overdue reminder sent 2 days ago"). */
function ActivityFeed({ items }: { items: Activity[] }) {
  if (items.length === 0) return null;
  return (
    <ul className="mt-4 space-y-1 border-t border-line pt-3" aria-label="Automation activity">
      {items.map((a, i) => (
        <li key={i} className="flex items-center gap-2 text-xs text-ink-2">
          <span
            aria-hidden
            className={`size-1.5 shrink-0 rounded-full ${
              a.status === "sent"
                ? "bg-emerald-500"
                : a.status === "failed"
                  ? "bg-red-500"
                  : "bg-ink-2/40"
            }`}
          />
          <span>
            {activityLabel(a)} <span className="text-ink-2/70">· {timeAgo(a.at)}</span>
          </span>
          {a.status === "failed" && a.detail && (
            <span className="truncate text-red-700" title={a.detail}>
              ({a.detail})
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

export function LoanCard({
  loan,
  counterpartyLabel,
  actions,
}: {
  loan: LoanView;
  counterpartyLabel: string;
  actions?: ReactNode;
}) {
  return (
    <article className="rounded-xl border border-line bg-white p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-medium text-ink">{loan.toolName}</h3>
            <LoanStatusBadge status={loan.status} overdue={loan.overdue} />
          </div>
          <p className="mt-1 text-sm text-ink-2">
            {formatRange(loan.startDate, loan.endDate)} · {counterpartyLabel}{" "}
            <span className="text-ink">{loan.counterparty.name}</span>
            {loan.counterparty.trustedLender && (
              <span className="ml-2 align-middle">
                <TrustedBadge />
              </span>
            )}
          </p>
          {loan.ownerName && loan.borrowerName && (
            <p className="mt-1 text-xs text-ink-2">
              Lender: {loan.ownerName} · Borrower: {loan.borrowerName}
            </p>
          )}
          {loan.note && (
            <p className="mt-2 max-w-prose text-sm text-ink-2 italic">“{loan.note}”</p>
          )}
        </div>
        {actions && <div className="flex shrink-0 gap-2">{actions}</div>}
      </div>
      <ActivityFeed items={loan.activity} />
    </article>
  );
}
