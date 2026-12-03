"use client";

import { Show, SignInButton } from "@clerk/nextjs";
import Link from "next/link";

const primary =
  "inline-flex h-11 items-center rounded-lg bg-ink px-5 text-sm font-medium text-paper transition-colors hover:bg-ink/85";

export function HeroCta() {
  return (
    <>
      <Show when="signed-out">
        <SignInButton mode="modal">
          <button className={primary}>Sign in to lend or borrow</button>
        </SignInButton>
      </Show>
      <Show when="signed-in">
        <Link href="/tools" className={primary}>
          Browse tools →
        </Link>
      </Show>
    </>
  );
}
