import { v, type Infer } from "convex/values";

export const TOOL_CATEGORIES = [
  "power_tools",
  "hand_tools",
  "garden",
  "kitchen",
  "camping",
  "cleaning",
  "sports",
  "other",
] as const;

export const TOOL_CONDITIONS = ["new", "good", "fair", "worn"] as const;

export const toolCategory = v.union(
  ...TOOL_CATEGORIES.map((c) => v.literal(c)),
);
export const toolCondition = v.union(
  ...TOOL_CONDITIONS.map((c) => v.literal(c)),
);

export const role = v.union(v.literal("admin"), v.literal("user"));

export const loanStatus = v.union(
  v.literal("pending"),
  v.literal("approved"),
  v.literal("rejected"),
  v.literal("cancelled"),
  v.literal("returned"),
);

export const loanEventType = v.union(
  v.literal("loan.requested"),
  v.literal("loan.approved"),
  v.literal("loan.rejected"),
  v.literal("loan.cancelled"),
  v.literal("loan.returned"),
);

export const deliveryStatus = v.union(
  v.literal("pending"),
  v.literal("delivered"),
  v.literal("failed"),
  v.literal("skipped"),
);

export const automationKind = v.union(
  v.literal("request_notification"),
  v.literal("overdue_reminder"),
);

export const automationStatus = v.union(v.literal("sent"), v.literal("failed"));

export type ToolCategory = Infer<typeof toolCategory>;
export type ToolCondition = Infer<typeof toolCondition>;
export type Role = Infer<typeof role>;
export type LoanStatus = Infer<typeof loanStatus>;
export type LoanEventType = Infer<typeof loanEventType>;
export type AutomationKind = Infer<typeof automationKind>;
export type AutomationStatus = Infer<typeof automationStatus>;
