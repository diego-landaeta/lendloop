import { describe, expect, it } from "vitest";
import type { Id } from "../convex/_generated/dataModel";
import {
  canCancelLoan,
  canDecideLoan,
  canDeleteTool,
  canEditTool,
  canMarkReturned,
  canRequestTool,
  canViewLoan,
} from "../convex/lib/permissions";

const id = (s: string) => s as Id<"users">;
const owner = { _id: id("owner"), role: "user" as const };
const borrower = { _id: id("borrower"), role: "user" as const };
const stranger = { _id: id("stranger"), role: "user" as const };
const admin = { _id: id("admin"), role: "admin" as const };
const tool = { ownerId: owner._id };
const TODAY = "2026-12-03";
const loan = (
  status: "pending" | "approved" | "rejected" | "cancelled" | "returned",
  startDate = TODAY,
) => ({
  ownerId: owner._id,
  borrowerId: borrower._id,
  status,
  startDate,
});

describe("RBAC policy", () => {
  it("only the owner edits a listing (admins included)", () => {
    expect(canEditTool(owner, tool)).toBe(true);
    expect(canEditTool(stranger, tool)).toBe(false);
    expect(canEditTool(admin, tool)).toBe(false);
  });

  it("owner and admin can delete a listing, others cannot", () => {
    expect(canDeleteTool(owner, tool)).toBe(true);
    expect(canDeleteTool(admin, tool)).toBe(true);
    expect(canDeleteTool(stranger, tool)).toBe(false);
  });

  it("nobody borrows their own tool", () => {
    expect(canRequestTool(owner, tool)).toBe(false);
    expect(canRequestTool(borrower, tool)).toBe(true);
  });

  it("only the owner decides, and only while pending", () => {
    expect(canDecideLoan(owner, loan("pending"))).toBe(true);
    expect(canDecideLoan(owner, loan("approved"))).toBe(false);
    expect(canDecideLoan(borrower, loan("pending"))).toBe(false);
    expect(canDecideLoan(admin, loan("pending"))).toBe(false);
  });

  it("only the owner marks a started, approved loan as returned", () => {
    expect(canMarkReturned(owner, loan("approved"), TODAY)).toBe(true);
    expect(canMarkReturned(owner, loan("approved", "2026-11-20"), TODAY)).toBe(true);
    expect(canMarkReturned(owner, loan("approved", "2026-12-10"), TODAY)).toBe(false);
    expect(canMarkReturned(owner, loan("pending"), TODAY)).toBe(false);
    expect(canMarkReturned(borrower, loan("approved"), TODAY)).toBe(false);
    expect(canMarkReturned(admin, loan("approved"), TODAY)).toBe(false);
  });

  it("only the borrower cancels an open request", () => {
    expect(canCancelLoan(borrower, loan("pending"))).toBe(true);
    expect(canCancelLoan(borrower, loan("approved"))).toBe(true);
    expect(canCancelLoan(borrower, loan("returned"))).toBe(false);
    expect(canCancelLoan(owner, loan("pending"))).toBe(false);
  });

  it("participants and admins can view a loan", () => {
    expect(canViewLoan(owner, loan("pending"))).toBe(true);
    expect(canViewLoan(borrower, loan("pending"))).toBe(true);
    expect(canViewLoan(admin, loan("pending"))).toBe(true);
    expect(canViewLoan(stranger, loan("pending"))).toBe(false);
  });
});
