"use client";

import { useMutation, useQuery } from "convex/react";
import Link from "next/link";
import { api } from "../../../../convex/_generated/api";
import { LoanCard, type LoanView } from "@/components/LoanCard";
import { LoanList } from "@/components/LoanList";
import { useAction } from "@/components/useAction";
import { Button, EmptyState, ErrorText, PageHeader } from "@/components/ui";
import { todayIso } from "@/lib/format";

export default function MyRequestsPage() {
  const loans = useQuery(api.loans.mine);
  return (
    <>
      <PageHeader title="My requests" description="Tools you've asked to borrow." />
      <LoanList
        loans={loans}
        empty={
          <EmptyState title="No requests yet">
            <Link href="/tools" className="underline underline-offset-2">
              Browse the library
            </Link>{" "}
            to find something to borrow.
          </EmptyState>
        }
        render={(loan) => <BorrowerLoan key={loan._id} loan={loan} />}
      />
    </>
  );
}

function BorrowerLoan({ loan }: { loan: LoanView }) {
  const cancel = useMutation(api.loans.cancel);
  const { run, pending, error } = useAction();
  const cancellable =
    loan.status === "pending" || (loan.status === "approved" && loan.startDate > todayIso());

  return (
    <div>
      <LoanCard
        loan={loan}
        counterpartyLabel="from"
        actions={
          cancellable && (
            <Button
              variant="secondary"
              disabled={pending}
              onClick={() => run(() => cancel({ loanId: loan._id }))}
            >
              {loan.status === "pending" ? "Withdraw" : "Cancel booking"}
            </Button>
          )
        }
      />
      <ErrorText>{error}</ErrorText>
    </div>
  );
}
