import { getOptionalUser } from "@/lib/auth/require-user";
import { getEmployerContext } from "@/lib/employer/membership";
import { orgInitials as orgInitialsOf } from "@/lib/employer/org-initials";
import { accountInitials, fullVisibleName } from "@/lib/profile/name";
import { EmployerMasthead } from "@/components/employer/employer-masthead";
import { EmployerInstallStrip } from "@/components/employer/employer-install-strip";
import { FeedbackCardLazy } from "@/components/feedback-card/feedback-card-lazy";
import { feedbackCardEnabled } from "@/lib/feedback-card/enabled";

/**
 * Separate shell from the seeker app: CLAUDE.md's IA gives employers their own
 * masthead, and the Farah panel is a job-seeker surface that has no place here.
 * Living outside the (app) route group is what makes that possible.
 *
 * send-350 — `/employer` (this segment's own bare page.tsx) is now a real
 * public marketing page for a signed-out visitor, so this layout can no
 * longer force `getEmployerContext()` (which calls `requireUser()`
 * internally) unconditionally — that would redirect a signed-out visitor to
 * /login before the marketing page ever rendered, the exact bug this send
 * fixes. `getOptionalUser()` first, and the employer app shell (masthead +
 * content wrapper) only renders for an actual session.
 *
 * This is NOT the security boundary and never was: every real dashboard
 * page under here (jobs, profile, campaigns, analytics, talent-directory,
 * claim) already calls `requireEmployer()` itself, and onboarding calls
 * `requireUser()` itself — this layout's own context fetch only ever fed
 * the masthead's org name/initials display. A signed-out visitor hitting
 * any of those routes directly still gets redirected to /login by that
 * page's own check, one level lower in the tree than before — same
 * outcome, not a new gap.
 */
export default async function EmployerLayout({ children }: { children: React.ReactNode }) {
  const session = await getOptionalUser();
  if (!session) {
    return <>{children}</>;
  }

  // Not requireEmployer(): /employer/onboarding lives under this layout and is
  // exactly where someone with no organisation belongs, so a redirect here
  // would loop.
  const [context, feedbackCardOn] = await Promise.all([getEmployerContext(), feedbackCardEnabled()]);
  const orgName = context?.organization.name ?? "";
  // See lib/employer/org-initials.ts: null when there is no name, so the
  // masthead omits the badge rather than filling it with a placeholder.
  const orgInitials = orgInitialsOf(orgName);

  return (
    <div className="min-h-screen">
      <EmployerMasthead
        orgInitials={orgInitials}
        orgName={orgName}
        email={session.profile.email}
        displayName={fullVisibleName(session.profile.first_name, session.profile.last_name)}
        userInitials={accountInitials(session.profile.first_name, session.profile.last_name, session.profile.email)}
        canSwitchToSeeker
      />
      {/* print: the applicant resume page prints through here, and its own margin is ResumePrintSurface's. */}
      {/* The extra room under the last thing is for the feedback card's small button, only while the card is switched on. */}
      <div className={`mx-auto w-full max-w-[1120px] px-10 py-8 print:max-w-none print:p-0${feedbackCardOn ? " pb-24" : ""}`}>{children}</div>
      {/* The install-to-home-screen strip, as in the seeker shell: signed-in branch only (never the signed-out return above, so not the public /employer page), a fixed bar
          on the bottom edge, last in DOM order so the skip link stays the first Tab stop; nothing under PWA_KILL=1. Hidden in print, like the rest of the shell's chrome.
          THE WRAPPER is why the bar stands on the bottom edge on a phone. (Since the Farah launcher replaced the bottom bar the shared strip stands on the bottom edge everywhere, so this is now belt and braces.) It used to be raised 58.5px below 760px to stand above the SEEKER shell's Farah tab, whose own
          reserve covers that slot; the strip's spacer is measured to the bar's height only, so with no tab the last 58.5px of every employer page sat under the bar (a
          descendant selector beats the bar's own class, so the shared strip files stay untouched). The safe area becomes the bar's own bottom padding (on top of its usual 0.25rem) instead of its offset,
          so the spacer, which is measured from the bar, still matches it exactly. One spacer, no second padding. */}
      <div className="[&_[data-testid=install-strip]]:bottom-0 [&_[data-testid=install-strip]]:pb-[calc(0.25rem+env(safe-area-inset-bottom))]">
        <EmployerInstallStrip />
      </div>
      <FeedbackCardLazy enabled={feedbackCardOn} userId={session.user.id} layout="employer" />
    </div>
  );
}
