/**
 * FEEDBACK-WIDGET-1 item 3 in a real browser: no floating "Feedback" button on the job listings, the card still opens there by itself (FEEDBACK-CARD-3: from the first visit), and with it closed nothing
 * stands on a job card's buttons. The spec switches the `feedback_card` flag on for its own run and puts it back (playwright.config.ts: one spec at a time).
 */
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { admin, expect, seedBaseResume, test } from "./fixtures/authed";

const FLAG = "feedback_card";
let before = false;
let orgId = "";
let ownerId = "";

async function setFlag(enabled: boolean) {
  const { error } = await admin.from("feature_flags").update({ enabled }).eq("key", FLAG);
  if (error) throw new Error(`feature flag: ${error.message}`);
}

/** Enough remote jobs in one city for the three listing pages to exist and for /jobs to scroll. */
test.beforeAll(async () => {
  const { data, error } = await admin.from("feature_flags").select("enabled").eq("key", FLAG).single();
  if (error) throw new Error(`feature flag: ${error.message}`);
  before = data.enabled;
  await setFlag(true);
  // Its own owner, so no test user is a member of the organisation (the card treats members as employers).
  const owner = await admin.auth.admin.createUser({ email: `e2e-${randomUUID()}@${randomUUID().slice(0, 12)}.talentrah.test`, email_confirm: true });
  if (owner.error) throw new Error(`owner fixture: ${owner.error.message}`);
  ownerId = owner.data.user.id;
  const org = await admin.from("organizations").insert({ name: `Listings fixture ${randomUUID().slice(0, 8)}`, created_by: ownerId, verified: true }).select("id").single();
  if (org.error) throw new Error(`org fixture: ${org.error.message}`);
  orgId = org.data.id;
  const jobs = await admin.from("job_postings").insert(
    Array.from({ length: 8 }, (_, i) => ({
      source_type: "internal" as const,
      organization_id: orgId,
      company_name: "Listings Fixture",
      title: `Listings fixture engineer ${i + 1}`,
      description: "A fixture posting with a description long enough to fill the card's two lines of text on a phone and on a desktop alike.",
      structured_jd: { skills: ["Node.js", "Postgres", "TypeScript"] },
      location: "Lagos, Nigeria",
      work_type: "remote" as const,
      status: "open" as const,
      posted_at: new Date().toISOString(),
      dedup_fingerprint: randomUUID(),
    })),
  );
  if (jobs.error) throw new Error(`job fixtures: ${jobs.error.message}`);
});
test.afterAll(async () => {
  await setFlag(before);
  if (!orgId) return;
  for (const step of [await admin.from("job_postings").delete().eq("organization_id", orgId), await admin.from("organizations").delete().eq("id", orgId)]) {
    if (step.error) throw new Error(`cleanup: ${step.error.message}`);
  }
  await admin.auth.admin.deleteUser(ownerId);
});

type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** The person has acted, so the card is resting and only the button (where there is one) is drawn. */
const resting = (page: Page, userId: string) =>
  page.addInitScript((id) => localStorage.setItem(`talentrah:feedback-card:${id}:next-at`, String(Date.now() + 86_400_000)), userId);

async function arrive(page: Page, width: number, path = "/jobs") {
  await page.addInitScript(() => localStorage.setItem("talentrah-cookie-consent", "accepted"));
  await page.setViewportSize({ width, height: 800 });
  await page.goto(path);
  await page.waitForLoadState("networkidle");
}

for (const path of ["/jobs", "/jobs?tab=external", "/jobs/remote", "/jobs/in/lagos", "/jobs/remote/nigeria"]) {
  test(`${path}: no floating button at 390 or 1360`, async ({ authedPage: page, testUser }) => {
    await resting(page, testUser.id);
    // The control: the widget is on and drawn elsewhere, so an empty listing below is the rule and not a widget that never loaded.
    await arrive(page, 390, "/tracker");
    await expect(page.getByTestId("feedback-launcher")).toBeVisible();
    for (const width of [390, 1360]) {
      await arrive(page, width, path);
      await expect(page.locator("main, [data-testid=job-card-actions]").first()).toBeVisible();
      await expect(page.getByTestId("feedback-launcher")).toHaveCount(0);
      await expect(page.getByTestId("feedback-card")).toHaveCount(0);
    }
  });
}

/** Scrolls the page top to bottom and asks, for every job card button in view, what is really under the pointer at its centre and near its corners. */
async function sweep(page: Page) {
  return page.evaluate(async () => {
    // The two sticky headers: a button scrolled under them is scrolled away, not covered.
    const top = () => Math.max(0, ...[...document.querySelectorAll('header, [data-testid="feed-header"]')].map((e) => e.getBoundingClientRect().bottom));
    const targets = [...document.querySelectorAll<HTMLElement>('[data-testid="job-card-actions"] a, [data-testid="job-card-actions"] button')];
    const max = document.documentElement.scrollHeight - innerHeight;
    const covers: Record<string, number> = {};
    const clear = new Set<HTMLElement>();
    let checks = 0;
    for (let y = 0; y <= max + 15; y += 16) {
      scrollTo(0, Math.min(y, max));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      for (const el of targets) {
        const r = el.getBoundingClientRect();
        if (!r.width || r.top < top() + 1 || r.bottom > innerHeight - 1) continue;
        let whole = true;
        // The centre and four points just inside the corners (a round icon button's own corners are not part of it).
        for (const [x, down] of [[0.5, 0.5], [0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]]) {
          checks += 1;
          const hit = document.elementFromPoint(r.left + r.width * x, r.top + r.height * down);
          if (hit && (hit === el || el.contains(hit))) continue;
          whole = false;
          const owner = hit?.closest("[data-testid]")?.getAttribute("data-testid") ?? hit?.tagName ?? "nothing";
          covers[owner] = (covers[owner] ?? 0) + 1;
        }
        if (whole) clear.add(el);
      }
    }
    return { buttons: targets.length, neverClear: targets.length - clear.size, checks, covers };
  });
}

/** Page content with something to type into, fixed where the card stands at any width, and there before the card is judged: no font or loading order decides it. */
const formUnderTheCard = (page: Page) =>
  page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () =>
      document.body.insertAdjacentHTML("beforeend", '<form data-testid="under-card" style="position:fixed;left:0;right:0;bottom:100px;height:40px"><input aria-label="under"></form>'),
    );
  });
const searchForm = (page: Page) => page.locator('form:has(input[name="q"])');

for (const width of [390, 760, 1360]) {
  test(`${width}: the card opens on /jobs even where page content lies under it`, async ({ authedPage: page }) => {
    await formUnderTheCard(page);
    await arrive(page, width);
    const card = page.getByTestId("feedback-card");
    await expect(card).toBeVisible();
    // The premise: without it this test would be the one below.
    expect(overlaps((await card.boundingBox())!, (await page.getByTestId("under-card").boundingBox())!)).toBe(true);
  });

  test(`${width}: on /jobs the card never stands on a field being typed in`, async ({ authedPage: page }) => {
    await arrive(page, width);
    const card = page.getByTestId("feedback-card");
    await expect(card).toBeVisible();
    const field = searchForm(page).locator('input[name="q"]');
    await field.focus();
    await expect(card).toHaveCount(0);
    // A phone's keyboard takes height from the page, which would carry a card pinned to the bottom up over the box.
    await page.setViewportSize({ width, height: 480 });
    await field.pressSequentially("engineer");
    await expect(card).toHaveCount(0);
    await page.setViewportSize({ width, height: 800 });
    await field.blur();
    await expect(card).toBeVisible();
  });
}

for (const width of [390, 1360]) {
  test(`${width}: the card still opens by itself on /jobs, clear of Farah`, async ({ authedPage: page }) => {
    await arrive(page, width);
    const card = page.getByTestId("feedback-card");
    await expect(card).toBeVisible();
    const mine = (await card.boundingBox())!;
    const farah = (await page.getByTestId(width < 760 ? "farah-launcher" : "farah-sheet").boundingBox())!;
    expect(overlaps(mine, farah), JSON.stringify([mine, farah])).toBe(false);
    await card.getByRole("button", { name: "Close" }).click();
    await expect(card).toHaveCount(0);
    await expect(page.getByTestId("feedback-launcher")).toHaveCount(0);
  });

  test(`${width}: scrolling /jobs, nothing of the feedback widget stands on a job card's buttons`, async ({ authedPage: page, testUser }) => {
    test.setTimeout(150_000);
    await seedBaseResume(testUser.id);
    // Farah's first-visit hint is remembered on the profile and in this browser; both are reset so each "first visit" is one.
    const forgetFarah = async () => {
      const { error } = await admin.from("profiles").update({ farah_hint_dismissed_at: null }).eq("id", testUser.id);
      if (error) throw new Error(`reset hint: ${error.message}`);
    };
    // The person has acted (card resting): the ordinary state of the listings.
    await resting(page, testUser.id);
    const results: Record<string, Awaited<ReturnType<typeof sweep>>> = {};
    for (const [name, flag] of [["widget on", true], ["widget off", false]] as const) {
      await setFlag(flag);
      for (const visit of ["first visit", "Farah already opened"]) {
        if (visit === "Farah already opened") await page.evaluate(() => localStorage.setItem("talentrah.farahLauncher", JSON.stringify({ v: 1, opened: true })));
        else {
          await forgetFarah();
          if (!flag) await page.evaluate(() => localStorage.removeItem("talentrah.farahLauncher"));
        }
        await arrive(page, width);
        await expect(page.getByTestId("job-card-actions").first()).toBeVisible();
        const hint = page.getByRole("button", { name: "Got it" });
        if (visit === "Farah already opened" && (await hint.isVisible())) await hint.click();
        results[`${name}, ${visit}`] = await sweep(page);
      }
    }
    await setFlag(true);
    for (const [name, found] of Object.entries(results)) {
      console.log(`COVER ${width} [${name}] ${JSON.stringify(found)}`);
      expect(found.buttons, name).toBeGreaterThan(0);
      expect(Object.keys(found.covers).filter((k) => k.startsWith("feedback")), `${name}: the feedback widget covers a button`).toEqual([]);
      expect(found.neverClear, `${name}: a button no scroll position shows whole`).toBe(0);
    }
  });
}
