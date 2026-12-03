import { clerkMiddleware } from "@clerk/nextjs/server";

// Makes the Clerk session available to server code. Route protection lives in
// the member layout (`app/(app)/layout.tsx`) and, for data, in every Convex
// function, rather than in path matching here.
export default clerkMiddleware();

export const config = {
  matcher: [
    // Skip Next.js internals and static files
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
