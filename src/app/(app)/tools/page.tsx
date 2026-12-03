"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { TrustedBadge } from "@/components/LoanCard";
import { useAction } from "@/components/useAction";
import {
  Badge,
  Button,
  EmptyState,
  ErrorText,
  Field,
  inputClass,
  PageHeader,
  Skeleton,
} from "@/components/ui";
import {
  CATEGORY_LABELS,
  CONDITION_LABELS,
  formatDate,
  formatRange,
  TOOL_CATEGORIES,
  todayIso,
  type ToolCategory,
} from "@/lib/format";

export default function BrowsePage() {
  const [category, setCategory] = useState<ToolCategory | undefined>();
  const tools = useQuery(api.tools.list, { category });
  const me = useQuery(api.users.me);

  return (
    <>
      <PageHeader title="Browse tools" description="Everything your neighbours are lending." />

      <div className="mb-6 flex flex-wrap gap-2" role="group" aria-label="Filter by category">
        <FilterChip active={!category} onClick={() => setCategory(undefined)}>
          All
        </FilterChip>
        {TOOL_CATEGORIES.map((c) => (
          <FilterChip key={c} active={category === c} onClick={() => setCategory(c)}>
            {CATEGORY_LABELS[c]}
          </FilterChip>
        ))}
      </div>

      {tools === undefined ? (
        <Skeleton />
      ) : tools.length === 0 ? (
        <EmptyState title="Nothing here yet">
          {category ? "No tools in this category." : "No tools have been listed yet."}
        </EmptyState>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2">
          {tools.map((tool) => (
            <ToolCard key={tool._id} tool={tool} isAdmin={me?.role === "admin"} />
          ))}
        </ul>
      )}
    </>
  );
}

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={`h-8 rounded-full border px-3 text-sm transition-colors ${
        active
          ? "border-ink bg-ink text-paper"
          : "border-line bg-white text-ink-2 hover:border-ink/30 hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}

type Tool = FunctionReturnType<typeof api.tools.list>[number];

function ToolCard({ tool, isAdmin }: { tool: Tool; isAdmin: boolean }) {
  const [open, setOpen] = useState(false);
  const remove = useMutation(api.tools.remove);
  const { run, pending, error } = useAction();
  const { availability } = tool;

  return (
    <li className="flex flex-col rounded-xl border border-line bg-white p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-medium text-ink">{tool.name}</h3>
          <p className="mt-0.5 text-sm text-ink-2">
            {CATEGORY_LABELS[tool.category]} · {CONDITION_LABELS[tool.condition]}
          </p>
        </div>
        {availability.state === "available" ? (
          <Badge tone="green">Available</Badge>
        ) : (
          <Badge tone="amber">On loan</Badge>
        )}
      </div>

      {tool.description && <p className="mt-3 text-sm text-ink-2">{tool.description}</p>}

      <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-ink-2">
        <span>Lent by {tool.isMine ? "you" : tool.owner.name}</span>
        {tool.owner.trustedLender && <TrustedBadge />}
        {availability.state === "on_loan" && availability.availableFrom && (
          <span>· back after {formatDate(availability.availableFrom)}</span>
        )}
      </div>

      <div className="mt-auto flex flex-wrap gap-2 pt-4">
        {!tool.isMine && !open && (
          <Button variant="secondary" onClick={() => setOpen(true)}>
            Request to borrow
          </Button>
        )}
        {isAdmin && !tool.isMine && (
          <Button
            variant="danger"
            disabled={pending}
            onClick={() => {
              if (confirm(`Remove "${tool.name}" from the library? This cannot be undone.`)) {
                void run(() => remove({ toolId: tool._id }));
              }
            }}
          >
            Remove listing
          </Button>
        )}
      </div>
      <ErrorText>{error}</ErrorText>

      {open && (
        <RequestForm
          toolId={tool._id}
          bookings={availability.bookings}
          onDone={() => setOpen(false)}
        />
      )}
    </li>
  );
}

function RequestForm({
  toolId,
  bookings,
  onDone,
}: {
  toolId: Id<"tools">;
  bookings: { startDate: string; endDate: string }[];
  onDone: () => void;
}) {
  const today = todayIso();
  const [startDate, setStart] = useState(today);
  const [endDate, setEnd] = useState(today);
  const [note, setNote] = useState("");
  const [sent, setSent] = useState(false);
  const request = useMutation(api.loans.request);
  const { run, pending, error } = useAction();

  if (sent) {
    return (
      <p className="mt-4 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">
        Request sent. The owner has been notified — track it under “My requests”.
      </p>
    );
  }

  return (
    <form
      className="mt-4 space-y-3 border-t border-line pt-4"
      onSubmit={async (e) => {
        e.preventDefault();
        const id = await run(() => request({ toolId, startDate, endDate, note }));
        if (id) setSent(true);
      }}
    >
      {bookings.length > 0 && (
        <p className="text-xs text-ink-2">
          Already booked: {bookings.map((b) => formatRange(b.startDate, b.endDate)).join(", ")}
        </p>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="From">
          <input
            type="date"
            required
            min={today}
            value={startDate}
            onChange={(e) => {
              setStart(e.target.value);
              if (e.target.value > endDate) setEnd(e.target.value);
            }}
            className={inputClass}
          />
        </Field>
        <Field label="Until">
          <input
            type="date"
            required
            min={startDate}
            value={endDate}
            onChange={(e) => setEnd(e.target.value)}
            className={inputClass}
          />
        </Field>
      </div>
      <Field label="Note for the owner (optional)">
        <input
          maxLength={300}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="e.g. Hanging shelves on Saturday"
          className={inputClass}
        />
      </Field>
      <ErrorText>{error}</ErrorText>
      <div className="flex gap-2">
        <Button type="submit" disabled={pending}>
          {pending ? "Sending…" : "Send request"}
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
