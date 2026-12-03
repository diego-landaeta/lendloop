"use client";

import { Show, SignInButton, UserButton } from "@clerk/nextjs";
import { useQuery } from "convex/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { api } from "../../convex/_generated/api";
import { Logo } from "./Logo";

const NAV = [
  { href: "/tools", label: "Browse" },
  { href: "/listings", label: "My listings" },
  { href: "/requests", label: "My requests" },
  { href: "/incoming", label: "Incoming" },
];

export function SiteHeader() {
  const pathname = usePathname();
  const me = useQuery(api.users.me);
  const nav = me?.role === "admin" ? [...NAV, { href: "/admin", label: "Admin" }] : NAV;

  return (
    <header className="sticky top-0 z-10 border-b border-line bg-paper/90 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-5xl items-center gap-6 px-5">
        <Link href="/" aria-label="LendLoop home">
          <Logo />
        </Link>
        <Show when="signed-in">
          <nav className="-mx-2 flex flex-1 gap-1 overflow-x-auto text-sm">
            {nav.map((item) => {
              const active = pathname.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={`rounded-md px-2.5 py-1.5 whitespace-nowrap transition-colors ${
                    active ? "bg-paper-2 font-medium text-ink" : "text-ink-2 hover:text-ink"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
          <UserButton />
        </Show>
        <Show when="signed-out">
          <div className="flex-1" />
          <SignInButton mode="modal">
            <button className="h-9 rounded-lg bg-ink px-3.5 text-sm font-medium text-paper hover:bg-ink/85">
              Sign in
            </button>
          </SignInButton>
        </Show>
      </div>
    </header>
  );
}
