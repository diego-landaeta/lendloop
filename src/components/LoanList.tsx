"use client";

import type { ReactNode } from "react";
import { EmptyState, Skeleton } from "./ui";
import type { LoanView } from "./LoanCard";

const OPEN = new Set(["pending", "approved"]);

/** Splits loans into "Open" and "History" sections. */
export function LoanList<T extends LoanView>({
  loans,
  empty,
  render,
}: {
  loans: T[] | undefined;
  empty: ReactNode;
  render: (loan: T) => ReactNode;
}) {
  if (loans === undefined) return <Skeleton />;
  if (loans.length === 0) return <>{empty}</>;
  const open = loans.filter((l) => OPEN.has(l.status));
  const past = loans.filter((l) => !OPEN.has(l.status));
  return (
    <div className="space-y-10">
      <Section title="Open" items={open} render={render} emptyText="Nothing open right now." />
      {past.length > 0 && <Section title="History" items={past} render={render} />}
    </div>
  );
}

function Section<T extends LoanView>({
  title,
  items,
  render,
  emptyText,
}: {
  title: string;
  items: T[];
  render: (loan: T) => ReactNode;
  emptyText?: string;
}) {
  return (
    <section>
      <h2 className="mb-3 text-sm font-medium text-ink-2">
        {title} <span className="text-ink-2/60">({items.length})</span>
      </h2>
      {items.length === 0 ? (
        <EmptyState title={emptyText ?? "Nothing here."} />
      ) : (
        <div className="space-y-3">{items.map(render)}</div>
      )}
    </section>
  );
}
