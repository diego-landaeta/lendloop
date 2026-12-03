/**
 * Pure authorization policy. Every Convex function that changes data calls one
 * of these before writing, so the rules are enforced server-side regardless of
 * what the UI shows. Keeping them pure makes them trivially unit-testable.
 */
import type { Doc } from "../_generated/dataModel";
import type { LoanStatus } from "./validators";

type Actor = Pick<Doc<"users">, "_id" | "role">;
type ToolRef = Pick<Doc<"tools">, "ownerId">;
type LoanRef = Pick<Doc<"loans">, "ownerId" | "borrowerId" | "status">;
type DatedLoanRef = LoanRef & Pick<Doc<"loans">, "startDate">;

export const isAdmin = (actor: Actor) => actor.role === "admin";

/** Only the owner edits a listing. Admins moderate by deleting, not editing. */
export const canEditTool = (actor: Actor, tool: ToolRef) =>
  tool.ownerId === actor._id;

/** Owners delete their own listings; admins can delete any listing. */
export const canDeleteTool = (actor: Actor, tool: ToolRef) =>
  tool.ownerId === actor._id || isAdmin(actor);

/** You cannot borrow your own tool. */
export const canRequestTool = (actor: Actor, tool: ToolRef) =>
  tool.ownerId !== actor._id;

/** Approve / reject: only the owner of the tool, only while pending. */
export const canDecideLoan = (actor: Actor, loan: LoanRef) =>
  loan.ownerId === actor._id && loan.status === "pending";

/**
 * Mark returned: only the owner (the person receiving the tool back), and only
 * once the loan has started (`today` is a YYYY-MM-DD string).
 */
export const canMarkReturned = (actor: Actor, loan: DatedLoanRef, today: string) =>
  loan.ownerId === actor._id && loan.status === "approved" && loan.startDate <= today;

const CANCELLABLE: LoanStatus[] = ["pending", "approved"];

/** The borrower can withdraw a request that has not been handed over yet. */
export const canCancelLoan = (actor: Actor, loan: LoanRef) =>
  loan.borrowerId === actor._id && CANCELLABLE.includes(loan.status);

/** Participants see their own loans; admins see every loan. */
export const canViewLoan = (actor: Actor, loan: LoanRef) =>
  isAdmin(actor) ||
  loan.ownerId === actor._id ||
  loan.borrowerId === actor._id;
