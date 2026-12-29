/** JOB-PAGE-FALSE-404: the error page says it plainly, offers a retry that re-reads, and shows nothing of the error. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import JobPageError from "@/app/(app)/jobs/[id]/error";

describe("the job page's error page", () => {
  it("plain words, a Try again button, a way back", () => {
    const html = renderToStaticMarkup(<JobPageError retry={vi.fn()} />);
    expect(html).toContain("load this job just now");
    expect(html).toContain("It may still be open.");
    expect(html).toMatch(/<button[^>]*type="button"[^>]*>Try again<\/button>/);
    expect(html).toContain('href="/jobs"');
    expect(html).not.toMatch(/not found|does(n&#x27;|n't)? ?not exist|digest|timeout|57014/i);
  });
});
