/** Calendar dates are stored as `YYYY-MM-DD` strings and compared in UTC. */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export const MAX_LOAN_DAYS = 30;
export const MAX_BOOKING_HORIZON_DAYS = 180;

export function isIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

export function todayUtc(nowMs: number = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/** Whole days from `from` to `to` (positive when `to` is later). */
export function daysBetween(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS,
  );
}

/** Inclusive ranges overlap when neither ends before the other starts. */
export function rangesOverlap(
  a: { startDate: string; endDate: string },
  b: { startDate: string; endDate: string },
): boolean {
  return a.startDate <= b.endDate && b.startDate <= a.endDate;
}

/**
 * Dates an approved loan really blocks: an overdue loan that has not been
 * returned keeps the tool busy at least until today.
 */
export function occupiedRange(
  loan: { startDate: string; endDate: string },
  today: string,
): { startDate: string; endDate: string } {
  return {
    startDate: loan.startDate,
    endDate: loan.endDate < today ? today : loan.endDate,
  };
}

export type DateRangeError =
  | "invalid_format"
  | "end_before_start"
  | "starts_in_past"
  | "too_long"
  | "too_far_ahead";

export function validateLoanRange(
  startDate: string,
  endDate: string,
  today: string,
): DateRangeError | null {
  if (!isIsoDate(startDate) || !isIsoDate(endDate)) return "invalid_format";
  if (endDate < startDate) return "end_before_start";
  if (startDate < today) return "starts_in_past";
  if (daysBetween(startDate, endDate) + 1 > MAX_LOAN_DAYS) return "too_long";
  if (daysBetween(today, startDate) > MAX_BOOKING_HORIZON_DAYS) {
    return "too_far_ahead";
  }
  return null;
}
