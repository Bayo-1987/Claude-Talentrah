import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo/site";
import { LegalPage } from "@/components/marketing/legal-page";

export const metadata: Metadata = pageMetadata({
  title: "Data & Cookie Notice — Talentrah",
  description: "How Talentrah uses cookies and processes your data technically.",
  path: "/legal/data-cookie-notice",
});

/**
 * DRAFT — see the note in src/app/legal/privacy/page.tsx. The cookie list
 * below reflects what the app actually sets today (Supabase SSR auth
 * cookies via @supabase/ssr) — update it if/when analytics or ad-tracking
 * cookies are added, rather than letting this drift from reality.
 */
export default function DataCookieNoticePage() {
  return (
    <LegalPage
      eyebrow="Legal"
      title="Data & Cookie Notice"
      lastUpdated="December 23, 2026"
    >
      <p>
        This notice explains, in plain terms, the technical side of how
        Talentrah handles data in your browser and where your information is
        processed. It complements our <a href="/legal/privacy">Privacy Policy</a>.
      </p>

      <h2>Cookies we use</h2>
      <ul>
        <li>
          <strong>Authentication cookies (required)</strong> — set by
          Supabase to keep you signed in and to verify each request comes
          from you. Talentrah doesn&apos;t function without these; they can&apos;t be
          turned off individually, only by not using the site.
        </li>
        <li>
          <strong>Google One Tap (optional sign-in convenience)</strong> — on
          a handful of signed-out pages (the homepage, log in, create
          account, and individual job/scholarship listings), Talentrah loads
          Google&apos;s own Identity Services script so a visitor already
          signed in to Google elsewhere in their browser can sign in to
          Talentrah with one tap instead of the usual click-through. That
          script is served by Google, not Talentrah, and Google may set its
          own cookie in your browser to remember your One Tap preference —
          governed by <a href="https://policies.google.com/privacy">Google&apos;s
          own privacy policy</a>, not this one. It only runs for a signed-out
          visitor, never appears anywhere in the signed-in app, and its
          absence changes nothing: the ordinary &quot;Continue with
          Google&quot; button on the same pages still works.
        </li>
        <li>
          <strong>Side preference (set only when you choose it)</strong> — if
          you use Talentrah as both a job seeker and an employer, a cookie
          called tr_side remembers which of the two you last switched to from
          your account menu, so the app opens on that side. It holds only the
          word seeker or employer, lasts a year, and is removed when you sign
          out.
        </li>
      </ul>
      <p>
        Beyond the above, Talentrah does not set advertising or third-party
        tracking cookies. If that changes — for example, to add product
        analytics — this page will be updated first, and where required
        we&apos;ll ask for your consent before setting anything beyond what&apos;s
        required for the site to function.
      </p>

      <h2>Notes saved in your browser</h2>
      <p>
        Besides cookies, Talentrah saves some small notes in your browser&apos;s
        own storage, on your device only. Each one is named here so you can
        find it and clear it in your browser&apos;s settings.
      </p>
      <ul>
        <li>
          <strong>talentrah.lastEmail</strong> — the email address you last
          signed in with, so the sign-in page can offer to continue as that
          account. It stays on this device; signing out does not clear it,
          and &quot;Use another account&quot; on the sign-in page does.
        </li>
        <li>
          <strong>talentrah.farahLauncher</strong> — that you have opened
          Farah once, so her button stops showing its longer label.
        </li>
        <li>
          <strong>talentrah-cookie-consent</strong> — your answer to the
          cookie banner, so it doesn&apos;t ask again.
        </li>
        <li>
          <strong>talentrah-install-dismissed</strong> — when you chose
          &quot;Not now&quot; on the offer to add Talentrah to your home
          screen, so we don&apos;t ask again for a while.
        </li>
        <li>
          <strong>talentrah-push-reconciled</strong> — for people who turned on
          notifications on this device: when the device last confirmed its
          notification settings with Talentrah, so it does so at most once a
          day.
        </li>
        <li>
          <strong>talentrah:pending-job-banner</strong> and{" "}
          <strong>talentrah-pending-job-assessment-files</strong> — for
          employers posting a job: the banner picture and any exercise files
          you picked are held in your browser until the job is posted, when
          they are uploaded with the job and removed from your browser.
        </li>
        <li>
          <strong>talentrah:feedback-card</strong> — for the short feedback
          card: the first few days you visited, when the card may next appear
          and, after a first job application, that you have applied. The full
          name of each note also carries your account&apos;s ID, so two people
          sharing a browser are kept apart.
        </li>
      </ul>

      <h2>Where your data is processed</h2>
      <ul>
        <li>
          <strong>Supabase</strong> — account records, resume/profile data,
          and application history.
        </li>
        <li>
          <strong>Groq, and Google&apos;s Gemini API as an automatic backup</strong>{" "}
          — resume and job-description content you submit for matching,
          tailoring, and Farah&apos;s chat responses. See the{" "}
          <a href="/legal/privacy">Privacy Policy</a>&apos;s &quot;AI
          processing&quot; section for how the two are used.
        </li>
        <li>
          <strong>Paystack</strong> — payment processing for credits and
          passes; Talentrah never stores your card details directly.
        </li>
      </ul>

      <h2>Managing cookies in your browser</h2>
      <p>
        Most browsers let you block or delete cookies through their settings.
        Blocking the authentication cookie will prevent you from staying
        signed in to Talentrah.
      </p>

      <h2>Contact</h2>
      <p>
        Questions about this notice can be sent to{" "}
        <a href="/contact">our contact page</a>.
      </p>
    </LegalPage>
  );
}
