import { fetchQuery } from "convex/nextjs";
import { connection } from "next/server";
import { Suspense } from "react";
import { api } from "../../convex/_generated/api";
import { HeroCta } from "@/components/HeroCta";
import { CATEGORY_LABELS } from "@/lib/format";

export default function HomePage() {
  return (
    <div className="space-y-16">
      <section className="max-w-2xl pt-6">
        <p className="mb-4 text-sm font-medium text-accent">LendLoop</p>
        <h1 className="text-4xl font-semibold tracking-tight text-balance text-ink sm:text-5xl">
          Borrow what you need. Lend what you don&apos;t.
        </h1>
        <p className="mt-5 text-lg text-pretty text-ink-2">
          A neighbourhood tool library. That ladder in your garage could save someone a trip to
          the store, and their tent could make your weekend.
        </p>
        <div className="mt-8">
          <HeroCta />
        </div>
      </section>

      <section aria-labelledby="available-heading">
        <h2 id="available-heading" className="mb-4 text-sm font-medium text-ink-2">
          Available in the library
        </h2>
        <Suspense fallback={<div className="h-40 animate-pulse rounded-xl bg-paper-2" />}>
          <PublicToolList />
        </Suspense>
      </section>
    </div>
  );
}

/**
 * Read-only, unauthenticated list. The query returns only name and category,
 * so no owner details ever reach anonymous visitors.
 */
async function PublicToolList() {
  await connection(); // always fresh, never baked into the static shell
  let tools: Awaited<ReturnType<typeof fetchQuery<typeof api.tools.listPublic>>>;
  try {
    tools = await fetchQuery(api.tools.listPublic, {});
  } catch {
    return <p className="text-sm text-ink-2">The catalogue is unavailable right now.</p>;
  }
  if (tools.length === 0) {
    return <p className="text-sm text-ink-2">No tools listed yet. Be the first to lend one.</p>;
  }
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-white">
      {tools.map((tool) => (
        <li key={tool._id} className="flex items-center justify-between px-5 py-3.5">
          <span className="text-ink">{tool.name}</span>
          <span className="text-sm text-ink-2">{CATEGORY_LABELS[tool.category]}</span>
        </li>
      ))}
    </ul>
  );
}
