"use client";

import { SignInButton, useAuth } from "@clerk/nextjs";
import { useConvexAuth, useMutation } from "convex/react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api } from "../../convex/_generated/api";
import { errorMessage } from "@/lib/format";
import { Button, Skeleton } from "./ui";

/**
 * Client-side gate for member pages. The real protection is server-side
 * (Clerk proxy + every Convex function checks the identity); this only picks
 * the right UI state and makes sure a Convex `users` row exists.
 */
export function MemberGate({ children }: { children: ReactNode }) {
  const { isSignedIn, isLoaded } = useAuth();
  const { isAuthenticated, isLoading } = useConvexAuth();
  const ensureUser = useMutation(api.users.ensureCurrentUser);
  const [ready, setReady] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setSetupError(null);
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    ensureUser({})
      .then(() => {
        if (!cancelled) setReady(true);
      })
      .catch((err: unknown) => {
        if (!cancelled) setSetupError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, ensureUser, attempt]);

  if (setupError) {
    return (
      <div role="alert" className="mx-auto max-w-lg rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-800">
        <p className="font-medium">We couldn&apos;t set up your account.</p>
        <p className="mt-1">{setupError}</p>
        <Button variant="secondary" className="mt-4" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  }

  if (!isLoaded || isLoading || (isAuthenticated && !ready)) return <Skeleton />;

  if (!isSignedIn) {
    return (
      <div className="mx-auto max-w-md py-16 text-center">
        <h1 className="text-xl font-semibold">Members only</h1>
        <p className="mt-2 text-sm text-ink-2">Sign in to lend or borrow tools.</p>
        <SignInButton mode="modal">
          <button className="mt-6 h-9 rounded-lg bg-ink px-4 text-sm font-medium text-paper">
            Sign in
          </button>
        </SignInButton>
      </div>
    );
  }

  if (!isAuthenticated) {
    // Signed in to Clerk, but Convex rejected the token: almost always a
    // configuration issue (Convex integration not enabled in Clerk, or
    // CLERK_JWT_ISSUER_DOMAIN not set in Convex). See README.
    return (
      <div className="mx-auto max-w-lg rounded-xl border border-amber-300 bg-amber-50 p-6 text-sm text-amber-900">
        <p className="font-medium">You&apos;re signed in, but the backend can&apos;t verify your session.</p>
        <p className="mt-2">
          Enable the Convex integration in the Clerk dashboard and set{" "}
          <code>CLERK_JWT_ISSUER_DOMAIN</code> in Convex. See “Auth setup” in the README.
        </p>
      </div>
    );
  }

  return <>{children}</>;
}
