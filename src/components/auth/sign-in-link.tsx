import Link from "next/link";

export function SignInLink({ href }: { href: string }) {
  return (
    <Link
      href={href}
      className="press-feedback inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[#17624F] px-3 text-xs font-semibold text-white transition-colors hover:bg-[#124E3F] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#17624F]"
    >
      <span>Sign in</span>
      <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M11.5 3.5h4v13h-4M3 10h9m-3-3 3 3-3 3" />
      </svg>
    </Link>
  );
}
