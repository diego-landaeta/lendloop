import type { AuthConfig } from "convex/server";

/**
 * Convex trusts JWTs issued by the Clerk instance. Set CLERK_JWT_ISSUER_DOMAIN
 * in the Convex deployment env (Clerk Dashboard -> Convex integration, or the
 * Frontend API URL, e.g. https://your-app.clerk.accounts.dev).
 */
export default {
  providers: [
    {
      domain: process.env.CLERK_JWT_ISSUER_DOMAIN!,
      applicationID: "convex",
    },
  ],
} satisfies AuthConfig;
