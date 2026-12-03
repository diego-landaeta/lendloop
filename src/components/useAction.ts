"use client";

import { useState } from "react";
import { errorMessage } from "@/lib/format";

/** Wrap a mutation call with pending + user-facing error state. */
export function useAction() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setPending(true);
    setError(null);
    try {
      return await fn();
    } catch (err) {
      setError(errorMessage(err));
      return undefined;
    } finally {
      setPending(false);
    }
  }

  return { pending, error, run, setError };
}
