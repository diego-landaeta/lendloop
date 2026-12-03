"use client";

import { useMutation, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { LoanCard, type LoanView } from "@/components/LoanCard";
import { LoanList } from "@/components/LoanList";
import { useAction } from "@/components/useAction";
import { Button, EmptyState, ErrorText, PageHeader } from "@/components/ui";
import { todayIso } from "@/lib/format";

export default function IncomingPage() {
  const loans = useQuery(api.loans.incoming);
  return (
    <>
      <PageHeader title="Incoming requests" description="Neighbours asking to borrow your tools." />
      <LoanList
        loans={loans}
        empty={
          <EmptyState title="No requests yet">
            When someone asks to borrow one of your tools it will show up here.
          </EmptyState>
        }
        render={(loan) => <OwnerLoan key={loan._id} loan={loan} />}
      />
    </>
  );
}

function OwnerLoan({ loan }: { loan: LoanView }) {
  const approve = useMutation(api.loans.approve);
  const reject = useMutation(api.loans.reject);
  const markReturned = useMutation(api.loans.markReturned);
  const { run, pending, error } = useAction();
  const loanId = loan._id;

  return (
    <div>
      <LoanCard
        loan={loan}
        counterpartyLabel="requested by"
        actions={
          loan.status === "pending" ? (
            <>
              <Button variant="secondary" disabled={pending} onClick={() => run(() => reject({ loanId }))}>
                Decline
              </Button>
              <Button disabled={pending} onClick={() => run(() => approve({ loanId }))}>
                Approve
              </Button>
            </>
          ) : loan.status === "approved" && loan.startDate <= todayIso() ? (
            <Button disabled={pending} onClick={() => run(() => markReturned({ loanId }))}>
              Mark as returned
            </Button>
          ) : null
        }
      />
      <ErrorText>{error}</ErrorText>
    </div>
  );
}
