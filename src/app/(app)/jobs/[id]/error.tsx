"use client";

import Link from "next/link";
import { Button } from "@/components/ui";

/**
 * A job page that could not be read. The response is a 500, so a search engine comes back later instead of dropping the job. No
 * error text is shown: the visitor needs to know the job may well still be there, and how to try again.
 */
export default function JobPageError({ retry }: { retry: () => void }) {
  return (
    <div className="flex max-w-[820px] flex-col items-start gap-4">
      <h1 className="text-[28px] leading-[1.2]">We couldn&apos;t load this job just now</h1>
      <p className="text-[15px] text-ink-soft">It may still be open. Please try again in a moment.</p>
      <Button type="button" onClick={() => retry()}>
        Try again
      </Button>
      <Link href="/jobs" prefetch={false} className="inline-flex min-h-10 items-center text-[13px] font-semibold text-ink-soft no-underline hover:text-rust">
        ← All jobs
      </Link>
    </div>
  );
}
