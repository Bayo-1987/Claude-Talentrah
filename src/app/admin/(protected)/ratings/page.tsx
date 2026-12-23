import Link from "next/link";
import { requirePermission } from "@/lib/admin/require-admin";
import { listFeedbackCardResponses, RATINGS_PAGE_SIZE } from "@/lib/admin/feedback-card/queries";
import { QueueEmpty, QueueHeader } from "@/components/admin/queue-chrome";
import { Container } from "@/components/ui";
import { formatDateTime } from "@/lib/format/datetime";

export const metadata = {
  title: "Card ratings — Talentrah admin",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

const ROLE_LABEL: Record<string, string> = { seeker: "Job seeker", employer: "Employer" };
const HEAD = "py-2 pr-4 font-body text-[12px] uppercase tracking-[0.09em] text-ink-soft";

/**
 * What people answered on the in-app feedback card (FEEDBACK-WIDGET-1): how many gave each rating, then the answers, newest first, 50 to a page. No name, email or
 * user id is read or shown, and nothing here changes anything. Same permission as feedback triage.
 */
export default async function RatingsPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const admin = await requirePermission("feedback");
  const { page: raw } = await searchParams;
  const { rows, counts, total, page, pageCount } = await listFeedbackCardResponses(Number(raw ?? 1));

  return (
    <Container className="flex max-w-[1120px] flex-col gap-8 py-12">
      <QueueHeader
        eyebrow="Card ratings"
        title="How it is working for people."
        blurb="Answers to the one-question card, newest first. Names are deliberately absent. The longer, written feedback is under Feedback."
        adminLabel={admin.displayName || admin.email}
      />

      <dl className="flex flex-wrap gap-6" aria-label="Answers by rating">
        {([5, 4, 3, 2, 1] as const).map((rating) => (
          <div key={rating} className="flex flex-col">
            <dt className="font-body text-[12px] uppercase tracking-[0.09em] text-ink-soft">{rating} of 5</dt>
            <dd className="font-display text-[28px] tabular-nums text-ink">{counts[rating].toLocaleString("en-US")}</dd>
          </div>
        ))}
      </dl>

      <p className="text-[14px] text-ink-soft">
        {total === 0 ? "No answers yet." : `${total.toLocaleString("en-US")} ${total === 1 ? "answer" : "answers"} · page ${page} of ${pageCount}`}
      </p>

      {rows.length === 0 ? (
        <QueueEmpty>Nothing here yet. The card shows only while the feedback_card flag is on.</QueueEmpty>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[14px]">
            <thead>
              <tr className="border-b-[1.5px] border-ink text-left">
                <th className={HEAD}>When</th>
                <th className={HEAD}>Rating</th>
                <th className={HEAD}>Comment</th>
                <th className={HEAD}>Page</th>
                <th className={HEAD}>Account</th>
                <th className={HEAD}>Plan</th>
                <th className={HEAD}>Device</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-line align-top" data-testid="rating-row">
                  <td className="py-2.5 pr-4 tabular-nums">{formatDateTime(r.created_at)}</td>
                  <td className="py-2.5 pr-4 tabular-nums">{r.rating}</td>
                  <td className="max-w-[420px] py-2.5 pr-4 break-words whitespace-pre-wrap">{r.comment ?? "—"}</td>
                  <td className="py-2.5 pr-4 break-all">{r.route}</td>
                  <td className="py-2.5 pr-4">{ROLE_LABEL[r.role] ?? r.role}</td>
                  <td className="py-2.5 pr-4">{r.plan}</td>
                  <td className="py-2.5">{r.device_class}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pageCount > 1 && (
        <nav className="flex items-center gap-4" aria-label="Pagination">
          {page > 1 ? (
            <Link href={`/admin/ratings?page=${page - 1}`} className="underline">
              ← Newer
            </Link>
          ) : (
            <span className="text-ink-soft">← Newer</span>
          )}
          <span className="text-[13.5px] text-ink-soft">{RATINGS_PAGE_SIZE} per page</span>
          {page < pageCount ? (
            <Link href={`/admin/ratings?page=${page + 1}`} className="underline">
              Older →
            </Link>
          ) : (
            <span className="text-ink-soft">Older →</span>
          )}
        </nav>
      )}
    </Container>
  );
}
