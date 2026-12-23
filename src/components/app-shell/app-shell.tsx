import { getOptionalUser } from "@/lib/auth/require-user";
import { MarketingMasthead } from "@/components/marketing/marketing-masthead";
import { MarketingFooter } from "@/components/marketing/marketing-footer";
import { GoogleOneTap } from "@/components/auth/google-one-tap";
import { Masthead } from "@/components/app-shell/masthead";
import { FarahPanel } from "@/components/app-shell/farah-panel";
import { FarahSheetHost } from "@/components/app-shell/farah-sheet-host";
import { FarahFirstVisitHint } from "@/components/app-shell/farah-first-visit-hint";
import { visibleName, fullVisibleName, nameInitials } from "@/lib/profile/name";
import { getActivePass } from "@/lib/passes/entitlement";
import { isOrganisationMember } from "@/lib/auth/organization-member";
import { hasUnreadNotification } from "@/lib/notifications/unread";
import { inboxEnabled } from "@/lib/notifications/inbox/enabled";
import { CreditsBalanceProvider } from "@/components/app-shell/credits-balance";
import { InstallStripLazy } from "@/components/pwa/install-strip-lazy";
import { FeedbackCardLazy } from "@/components/feedback-card/feedback-card-lazy";
import { feedbackCardEnabled } from "@/lib/feedback-card/enabled";

/**
 * The shell every route under (app) renders inside — masthead (signed-in) or
 * marketing masthead + GoogleOneTap (signed-out), plus the Farah panel/tab
 * for a signed-in visitor.
 *
 * EXTRACTED FROM (app)/layout.tsx SO A SECOND layout.tsx CAN RENDER IT.
 * Pure extraction, no behavior change: every branch, every query, every
 * className below is unchanged from the layout file this was pulled out of
 * — this exists so the three public, existence-gated pages that need a
 * SEPARATE loading.tsx ancestry (jobs/[id], scholarships/[id],
 * scholarships/degree/[level] — see that route group's own layout.tsx for
 * why) can render the identical shell without duplicating this logic, while
 * the authenticated product surface keeps its own thin layout.tsx calling
 * this same component. Do not fork this into two copies when adding the
 * second call site — the whole point is one shell, two layouts.
 */
export async function AppShell({ children }: { children: React.ReactNode }) {
  /*
   * OPTIONAL, not required — and the gate did not move, it was removed from a
   * place that was never the only one holding it.
   *
   * All fourteen pages under (app) call `requireUser` themselves; that was
   * checked one by one before this line changed, because relaxing a layout
   * gate is only safe if it was redundant. It was. Every route in this group
   * still redirects a signed-out visitor exactly as before — except
   * /jobs/[id], which now opts in to being public.
   *
   * WHY THAT PAGE HAD TO BE PUBLIC. It carries JobPosting structured data, and
   * Googlebot was being answered with a 302 to /login, so no posting was ever
   * eligible for Google for Jobs. A signed-out reader gets the full posting;
   * applying still requires an account.
   */
  const session = await getOptionalUser();

  if (!session) {
    /*
     * The signed-out shell: marketing chrome, no Farah.
     *
     * Farah is an authenticated feature backed by a per-user conversation, and
     * the first-visit hint reads a `profiles` column — neither has any meaning
     * without a user, and rendering an empty panel beside a job posting would
     * advertise a feature the reader cannot use. The content column keeps its
     * own widths so the posting itself is laid out identically either way.
     *
     * GoogleOneTap here is what makes /jobs/[id] and /scholarships/[id]
     * qualify as "signed-out surfaces where signing in is a sensible next
     * step" — this branch is the only place those two routes ever render for
     * a signed-out visitor (the middleware sends a signed-out visitor away
     * from every other (app) route; see proxy.ts's PROTECTED_* sets), so
     * putting it here reaches both without a second call site.
     */
    return (
      <div className="min-h-screen">
        <GoogleOneTap />
        <div className="sticky top-0 z-20 print:hidden" data-testid="masthead-band">
          <MarketingMasthead />
        </div>
        <main
          id="main-content"
          className="mx-auto flex w-full max-w-[1360px] flex-col print:block print:max-w-none"
        >
          <div
            data-testid="content-column"
            className="min-w-0 flex-1 px-6 py-8 min-[760px]:px-10 print:p-0"
          >
            {children}
          </div>
        </main>
        {/*
          send-432 — every route reachable through this branch (jobs/[id],
          jobs/in/[city], jobs/remote(/[country]), scholarships/[id],
          scholarships/fully-funded, scholarships/apply-now,
          scholarships/degree/[level], mentorship) is a real, indexed
          marketing/content page for a signed-out visitor, exactly like
          /about or /employer — it was just missing the footer every other
          such page gets, because this shell's signed-out branch never
          rendered one. `{children}` and this sit as SIBLINGS inside the
          same min-h-screen wrapper the sticky masthead already measures
          itself against, not inside <main> — matching how every other
          marketing page composes MarketingMasthead + content + this
          component, and leaving the sticky-masthead math (see the
          signed-in branch's own comment on why the sticky wrapper's height
          has to equal the masthead's) untouched: that wrapper's parent is
          still the whole page.
        */}
        <MarketingFooter />
      </div>
    );
  }

  const { profile } = session;
  /*
   * visibleName, not the raw column: neither of these trimmed at all before,
   * so a name of a single space — or a zero-width character, which .trim()
   * would not have caught either — produced a blank avatar and "Hi ,".
   *
   * nameInitials also UPPERCASES. The old inline version took the first
   * character as typed, so a profile saved as "ada lovelace" rendered "al" in
   * a circle whose type is styled for capitals.
   */
  const initials = nameInitials(profile.first_name, profile.last_name);
  const displayName = fullVisibleName(profile.first_name, profile.last_name);

  /*
   * THE FARAH HISTORY READ IS GONE FROM HERE, and this is the one thing to
   * know before adding another query to this file.
   *
   * This layout wraps every page in the signed-in app, so anything awaited
   * here is awaited by the feed, the tracker, billing, settings and the rest
   * — whether or not that page has any use for it. `farah_messages` was the
   * clearest case: a second Supabase client, built solely to run one query,
   * for a side panel most readers never speak to. Production holds 43 Farah
   * messages across 40 accounts, so the overwhelming majority of page loads
   * paid a round trip to be told there was nothing.
   *
   * FarahPanel fetches it itself now (/api/farah/history), after paint.
   *
   * `getActivePass` stays, because the masthead cannot render without it —
   * the pass chip is chrome on this layout, not content on a page — and it
   * is request-memoized, so a page that also needs pass state shares this
   * one call rather than making a second.
   *
   * `hasUnreadNotification` is a NEW query here, added for the Farah launcher's
   * own notification dot — and it belongs in this file for the same reason
   * `getActivePass` does, not despite the warning above it. It is chrome
   * (the mobile tab's dot), not content: a single indexed EXISTENCE check
   * against a small per-user table (src/lib/notifications/unread.ts), not
   * the `farah_messages` HISTORY fetch this comment is actually about — that
   * one was expensive and almost always empty; this one is cheap and answers
   * a question the tab has no other way to ask, since it renders on every
   * signed-in page and — unlike FarahPanel — has no fetch of its own to
   * piggyback on. Run alongside `getActivePass` rather than after it, so
   * this does not add a second sequential round trip to a layout that
   * already fought to remove one.
   */
  // The feedback card's switch (FEEDBACK-WIDGET-1), read alongside the lookups below in the same way as the bell's. Off, or unreadable, and the card is not loaded at all.
  const feedbackCardOnPending = feedbackCardEnabled();
  // PR-B: the inbox bell exists only while notifications_master is on. Started HERE and awaited after the lookups below, so it runs alongside them (no extra round trip). The existing server flag reader, request-memoised
  // (one read per render, none cached across requests); it fails closed, so a missing row or a read error means no bell.
  const bellOnPending = inboxEnabled();
  const [activePass, hasUnread, isMember] = await Promise.all([
    getActivePass(session.user.id),
    hasUnreadNotification(session.user.id),
    // One indexed lookup, in the same round trip: whether the account menu offers "Switch to Employer".
    isOrganisationMember(session.user.id),
  ]);
  const bellOn = await bellOnPending;
  const feedbackCardOn = await feedbackCardOnPending;

  return (
    <CreditsBalanceProvider serverBalance={profile.credits_balance}>
    <div className="min-h-screen">
      {/*
        The sticky belongs HERE, on the wrapper, and that is not a style
        preference.

        `position: sticky` moves an element within its PARENT's box. This
        wrapper is exactly as tall as the masthead inside it, so a sticky
        Masthead has nowhere to travel and simply scrolls away with its
        parent — measured at top:-2500 after a 2500px scroll, while the two
        other sticky elements on the same page held at 68. On the wrapper the
        parent is the `min-h-screen` div, which is the whole page, so there is
        room.

        Same failure the Farah panel's `self-start` exists to avoid, from the
        opposite direction: there the box was too TALL to move in, here it was
        too short.

        z-20 keeps it above the jobs page's own sticky filter header (z-10) so
        the two never contend for the same band of screen.
      */}
      <div
        data-testid="masthead-band"
        className="sticky top-0 z-20 print:hidden"
      >
        <Masthead
          creditsBalance={profile.credits_balance}
          activePass={activePass}
          initials={initials}
          email={profile.email}
          displayName={displayName}
          isOrganisationMember={isMember}
          showNotificationBell={bellOn}
        />
      </div>
      {/*
        Column-stacked below 760px, side-by-side above it.

        The panel is 280px and never shrank, so on a phone it took 280 of the
        viewport and left the content column what remained minus 80px of
        padding: measured 0px at 360, 30px at 390, 52px at 412. Not "cramped" —
        a content column of zero.

        Below 760px the panel is a bottom sheet behind a launcher (FarahSheetHost), and the reason it is
        not a conditional render is state. The panel is a client component holding a Farah conversation;
        unmounting it throws the conversation away on every rotation. The host keeps the ONE mounted
        element and only re-presents it (fixed and hidden when closed, a dialog when open), so nothing is
        lost crossing the breakpoint. From 760px it is the docked column, exactly as before.
      */}
      <main
        id="main-content"
        className="mx-auto flex w-full max-w-[1360px] flex-col min-[760px]:flex-row print:block print:max-w-none"
      >
        <div
          data-testid="content-column"
          className={`min-w-0 flex-1 px-6 py-8 min-[760px]:px-10 print:p-0${feedbackCardOn ? " min-[760px]:pb-24" : ""}`}
        >
          {children}
        </div>
        {/*
          THE TINT LIVES HERE, NOT ON THE PANEL, and the difference is visible
          on every normal screen rather than at some far-scrolled extreme.

          FarahPanel's own div is `sticky` with a max-height, so it is only ever
          as tall as its content — measured at 511px against a content column of
          36,327px. Painting `bg-paper-alt` there left the field stopping 511px
          down while the feed carried on beside it: on a 900px viewport that is
          a seam of plain --paper visible before the fold, not below it.

          THIS wrapper is the flex item, so `align-items: stretch` makes it
          exactly as tall as the content column. The tint therefore runs the
          whole column, which is what a colour field means.

          THE LEFT HAIRLINE MOVED HERE TOO, for the same reason and not merely
          for tidiness. It is a BOUNDARY running the length of the field, not a
          marker of where content starts, so leaving it on the panel left it
          511px long against a 36,327px field — and CLAUDE.md's rule is to pair
          a divider WITH a background change, which was then true of only the
          top 1.4% of the column.

          Still min-[760px]:, so the stacked mobile view has no side rule to
          draw, exactly as before.

          The rust top rule and the mark beside the eyebrow stay on the panel
          itself: those DO mark where Farah's content begins, which is not the
          same place as where her column begins.
        */}
        <FarahSheetHost hasUnreadNotification={hasUnread}>
          <FarahPanel firstName={visibleName(profile.first_name) || "there"} />
        </FarahSheetHost>
      </main>
      {/*
        The install-to-home-screen strip: signed-in shell only (this branch), never the signed-out branch above or any marketing page. It
        renders nothing until the browser has an install offer (or this is iOS Safari), and it is a fixed bar on the bottom edge (never in flow, so it moves
        nothing when it mounts after hydration) and sits last in DOM order, so the skip link stays the first Tab stop. Lazy and client-only; see src/components/pwa/install-strip.tsx.
      */}
      <InstallStripLazy />
      <FeedbackCardLazy enabled={feedbackCardOn} userId={session.user.id} layout="seeker" askApply={!isMember} />
      {/*
        The first-visit hint, gated on the SERVER rather than in the client.

        Rendering it always and letting it hide itself would mean every user who
        dismissed it months ago still ships the component, mounts it, and
        removes it after paint — a flash of chrome on every page load for the
        people who least want to see it. `profile` is already loaded above, so
        the check costs nothing.

        Null, not falsy: the column is a timestamp, and `!profile.x` would also
        be true for an empty string. There is no empty string in a timestamptz,
        but writing the check that way is how the next nullable column gets it
        wrong.
      */}
      {profile.farah_hint_dismissed_at === null && <FarahFirstVisitHint />}
    </div>
    </CreditsBalanceProvider>
  );
}
