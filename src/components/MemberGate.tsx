"use client";

import { SignInButton, useAuth } from "@clerk/nextjs";
import { useConvexAuth, useMutation } from "convex/react";
import { useEffect, useState, type ReactNode } from "react";
import { api } from "../../convex/_generated/api";
import { Skeleton } from "./ui";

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

  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    ensureUser({})
      .then(() => !cancelled && setReady(true))
      .catch(() => !cancelled && setReady(true));
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, ensureUser]);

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
