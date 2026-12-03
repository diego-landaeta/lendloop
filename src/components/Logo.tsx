export function Logo() {
  return (
    <span className="flex items-center gap-2 font-semibold tracking-tight text-ink">
      <svg viewBox="0 0 24 24" className="size-6 text-accent" aria-hidden>
        <circle cx="9" cy="12" r="5.5" fill="none" stroke="currentColor" strokeWidth="2.2" />
        <circle cx="15" cy="12" r="5.5" fill="none" stroke="currentColor" strokeWidth="2.2" />
      </svg>
      LendLoop
    </span>
  );
}
