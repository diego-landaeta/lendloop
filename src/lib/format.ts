import type {
  LoanEventType,
  LoanStatus,
  ToolCategory,
  ToolCondition,
} from "../../convex/lib/validators";

export { TOOL_CATEGORIES, TOOL_CONDITIONS } from "../../convex/lib/validators";
export type { LoanStatus, ToolCategory, ToolCondition };

export const CATEGORY_LABELS: Record<ToolCategory, string> = {
  power_tools: "Power tools",
  hand_tools: "Hand tools",
  garden: "Garden",
  kitchen: "Kitchen",
  camping: "Camping",
  cleaning: "Cleaning",
  sports: "Sports",
  other: "Other",
};

export const CONDITION_LABELS: Record<ToolCondition, string> = {
  new: "Like new",
  good: "Good",
  fair: "Fair",
  worn: "Well used",
};

export const STATUS_LABELS: Record<LoanStatus, string> = {
  pending: "Pending",
  approved: "Approved",
  rejected: "Declined",
  cancelled: "Cancelled",
  returned: "Returned",
};

const EVENT_LABELS: Record<LoanEventType, string> = {
  "loan.requested": "Owner notified of request",
  "loan.approved": "Approval notice",
  "loan.rejected": "Decline notice",
  "loan.cancelled": "Cancellation notice",
  "loan.returned": "Return confirmation",
};

const dateFmt = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

/** "Dec 3 – Dec 5" for inclusive YYYY-MM-DD ranges. */
export function formatRange(start: string, end: string): string {
  const s = dateFmt.format(new Date(`${start}T00:00:00Z`));
  if (start === end) return s;
  return `${s} – ${dateFmt.format(new Date(`${end}T00:00:00Z`))}`;
}

export function formatDate(date: string): string {
  return dateFmt.format(new Date(`${date}T00:00:00Z`));
}

const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** "2 days ago", "just now"... */
export function timeAgo(ms: number, now: number = Date.now()): string {
  const seconds = Math.round((ms - now) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 45) return "just now";
  if (abs < 3600) return rtf.format(Math.round(seconds / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(seconds / 3600), "hour");
  return rtf.format(Math.round(seconds / 86400), "day");
}

export type Activity = {
  kind: "notification" | "reminder";
  status: "pending" | "sent" | "failed" | "skipped";
  eventType?: LoanEventType;
  at: number;
  detail?: string;
};

/** Human label for an automation activity item, e.g. "Reminder sent". */
export function activityLabel(a: Activity): string {
  const what =
    a.kind === "reminder"
      ? "Overdue reminder"
      : a.eventType
        ? EVENT_LABELS[a.eventType]
        : "Notification";
  switch (a.status) {
    case "sent":
      return `${what} sent`;
    case "failed":
      return `${what} failed`;
    case "skipped":
      return `${what} skipped`;
    case "pending":
      return `${what} queued`;
  }
}

export function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Pull the user-facing message out of a ConvexError (or any error). */
export function errorMessage(err: unknown): string {
  if (err && typeof err === "object" && "data" in err) {
    const data = (err as { data: unknown }).data;
    if (data && typeof data === "object" && "message" in data) {
      return String((data as { message: unknown }).message);
    }
  }
  return "Something went wrong. Please try again.";
}
