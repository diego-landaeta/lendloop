import { auth } from "@clerk/nextjs/server";
import { Suspense, type ReactNode } from "react";
import { MemberGate } from "@/components/MemberGate";
import { Skeleton } from "@/components/ui";

/**
 * Member area. The server refuses to render it without a Clerk session
 * (redirect to sign-in); data access is authorised again inside Convex.
 */
export default function MemberLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<Skeleton />}>
      <RequireSession>{children}</RequireSession>
    </Suspense>
  );
}

async function RequireSession({ children }: { children: ReactNode }) {
  await auth.protect();
  return <MemberGate>{children}</MemberGate>;
}
