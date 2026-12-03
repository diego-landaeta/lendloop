"use client";

import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useAction } from "@/components/useAction";
import {
  Badge,
  Button,
  Card,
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
  TOOL_CATEGORIES,
  TOOL_CONDITIONS,
  type ToolCategory,
  type ToolCondition,
} from "@/lib/format";

type Listing = FunctionReturnType<typeof api.tools.mine>[number];
type Draft = {
  name: string;
  category: ToolCategory;
  condition: ToolCondition;
  description: string;
};
const EMPTY: Draft = { name: "", category: "power_tools", condition: "good", description: "" };

export default function MyListingsPage() {
  const listings = useQuery(api.tools.mine);
  const [creating, setCreating] = useState(false);

  return (
    <>
      <PageHeader
        title="My listings"
        description="Tools you're lending to the neighbourhood."
        action={!creating && <Button onClick={() => setCreating(true)}>+ List a tool</Button>}
      />
      {creating && (
        <Card className="mb-6">
          <ToolForm onDone={() => setCreating(false)} />
        </Card>
      )}
      {listings === undefined ? (
        <Skeleton />
      ) : listings.length === 0 ? (
        !creating && (
          <EmptyState title="You haven't listed anything yet">
            Got a drill, a ladder or a tent gathering dust? List it in under a minute.
          </EmptyState>
        )
      ) : (
        <ul className="space-y-3">
          {listings.map((tool) => (
            <ListingRow key={tool._id} tool={tool} />
          ))}
        </ul>
      )}
    </>
  );
}

function ListingRow({ tool }: { tool: Listing }) {
  const [editing, setEditing] = useState(false);
  const remove = useMutation(api.tools.remove);
  const { run, pending, error } = useAction();

  if (editing) {
    return (
      <li>
        <Card>
          <ToolForm toolId={tool._id} initial={tool} onDone={() => setEditing(false)} />
        </Card>
      </li>
    );
  }

  return (
    <li className="rounded-xl border border-line bg-white p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-medium">{tool.name}</h3>
            {tool.availability.state === "on_loan" ? (
              <Badge tone="amber">
                On loan
                {tool.availability.availableFrom &&
                  ` until ${formatDate(tool.availability.availableFrom)}`}
              </Badge>
            ) : (
              <Badge tone="green">Available</Badge>
            )}
            {tool.pendingRequests > 0 && (
              <Badge tone="blue">
                {tool.pendingRequests} pending request{tool.pendingRequests > 1 ? "s" : ""}
              </Badge>
            )}
          </div>
          <p className="mt-1 text-sm text-ink-2">
            {CATEGORY_LABELS[tool.category]} · {CONDITION_LABELS[tool.condition]}
          </p>
          {tool.description && <p className="mt-2 text-sm text-ink-2">{tool.description}</p>}
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => setEditing(true)}>
            Edit
          </Button>
          <Button
            variant="danger"
            disabled={pending}
            onClick={() => {
              if (confirm(`Delete "${tool.name}"? Open requests will be declined.`)) {
                void run(() => remove({ toolId: tool._id }));
              }
            }}
          >
            Delete
          </Button>
        </div>
      </div>
      <ErrorText>{error}</ErrorText>
    </li>
  );
}

function ToolForm({
  toolId,
  initial,
  onDone,
}: {
  toolId?: Id<"tools">;
  initial?: Draft;
  onDone: () => void;
}) {
  const [draft, setDraft] = useState<Draft>(
    initial
      ? {
          name: initial.name,
          category: initial.category,
          condition: initial.condition,
          description: initial.description,
        }
      : EMPTY,
  );
  const create = useMutation(api.tools.create);
  const update = useMutation(api.tools.update);
  const { run, pending, error } = useAction();
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));

  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        const ok = await run(async () => {
          if (toolId) await update({ toolId, ...draft });
          else await create(draft);
          return true;
        });
        if (ok) onDone();
      }}
    >
      <h2 className="font-medium">{toolId ? "Edit listing" : "List a tool"}</h2>
      <Field label="Name">
        <input
          required
          minLength={2}
          maxLength={80}
          value={draft.name}
          onChange={(e) => set("name", e.target.value)}
          placeholder="Cordless drill"
          className={inputClass}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Category">
          <select
            value={draft.category}
            onChange={(e) => set("category", e.target.value as ToolCategory)}
            className={inputClass}
          >
            {TOOL_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Condition">
          <select
            value={draft.condition}
            onChange={(e) => set("condition", e.target.value as ToolCondition)}
            className={inputClass}
          >
            {TOOL_CONDITIONS.map((c) => (
              <option key={c} value={c}>
                {CONDITION_LABELS[c]}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="Short description">
        <textarea
          maxLength={500}
          rows={3}
          value={draft.description}
          onChange={(e) => set("description", e.target.value)}
          placeholder="What's included, anything borrowers should know."
          className={`${inputClass} h-auto py-2`}
        />
      </Field>
      <ErrorText>{error}</ErrorText>
      <div className="flex gap-2">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : toolId ? "Save changes" : "Publish listing"}
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
