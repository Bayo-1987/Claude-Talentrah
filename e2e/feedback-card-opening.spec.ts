/**
 * FEEDBACK-CARD-3 in a real browser: the invitation opens from the first visit and keeps opening until the person acts; on a job's own page it opens only where the
 * Farah column shows and never on top of Apply or Save; never over a dialog, or over a form except on the job listings. The spec switches the `feedback_card` flag on for its own run and puts it back.
 */
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { admin, expect, seedBaseResume, test } from "./fixtures/authed";
import { deleteOrgsCascade } from "../tests/support/delete-orgs";

const FLAG = "feedback_card";
const DAY = 24 * 60 * 60 * 1000;
let before = false;
let ownerId = "";
let orgId = "";
let jobId = "";
const title = `Card fixture engineer ${randomUUID().slice(0, 8)}`;

async function setFlag(enabled: boolean) {
  const { error } = await admin.from("feature_flags").update({ enabled }).eq("key", FLAG);
  if (error) throw new Error(`feature flag: ${error.message}`);
}

test.beforeAll(async () => {
  const { data, error } = await admin.from("feature_flags").select("enabled").eq("key", FLAG).single();
  if (error) throw new Error(`feature flag: ${error.message}`);
  before = data.enabled;
  await setFlag(true);
  const owner = await admin.auth.admin.createUser({ email: `e2e-${randomUUID()}@${randomUUID().slice(0, 12)}.talentrah.test`, email_confirm: true });
  if (owner.error) throw new Error(`owner fixture: ${owner.error.message}`);
  ownerId = owner.data.user.id;
  const org = await admin.from("organizations").insert({ name: `Card fixture ${randomUUID().slice(0, 8)}`, created_by: ownerId, verified: true }).select("id").single();
  if (org.error) throw new Error(`org fixture: ${org.error.message}`);
  orgId = org.data.id;
  const job = await admin
    .from("job_postings")
    .insert({ source_type: "internal", organization_id: orgId, company_name: "Card Fixture", title, description: "A fixture posting. ".repeat(40), structured_jd: { skills: ["Node.js", "Postgres", "TypeScript"] }, location: "Lagos, Nigeria", work_type: "remote", status: "open", posted_at: new Date().toISOString(), dedup_fingerprint: randomUUID() })
    .select("id")
    .single();
  if (job.error) throw new Error(`job fixture: ${job.error.message}`);
  jobId = job.data.id;
});
test.afterAll(async () => {
  await setFlag(before);
  if (orgId) await deleteOrgsCascade(admin, [orgId]);
  if (ownerId) await admin.auth.admin.deleteUser(ownerId);
});

type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const card = (page: Page) => page.getByTestId("feedback-card");
const launcher = (page: Page) => page.getByTestId("feedback-launcher");
const consent = (page: Page) => page.addInitScript(() => localStorage.setItem("talentrah-cookie-consent", "accepted"));
const nextAt = (page: Page, userId: string) => page.evaluate((id) => Number(localStorage.getItem(`talentrah:feedback-card:${id}:next-at`) ?? 0), userId);

async function open(page: Page, width: number, path: string, height = 800) {
  await page.setViewportSize({ width, height });
  await page.goto(path);
  await page.waitForLoadState("networkidle");
}

/** The card has been given its chance and is not there; the button is. */
async function buttonOnly(page: Page) {
  await expect(launcher(page)).toBeVisible();
  await page.waitForTimeout(500);
  await expect(card(page)).toHaveCount(0);
}

/** Save and Apply, as drawn. */
const actions = async (page: Page) => [
  (await page.getByRole("button", { name: "Save", exact: true }).boundingBox())!,
  (await page.getByRole("button", { name: "Apply", exact: true }).boundingBox())!,
];

for (const width of [375, 1360]) {
  test(`${width}: a first visit opens the invitation, clear of what else a first visit shows, and again after a reload`, async ({ authedPage: page, testUser }) => {
    await open(page, width, "/tracker");
    await expect(card(page).getByRole("button", { name: "Give feedback" })).toBeVisible();
    await expect(page.getByTestId("cookie-consent-banner")).toBeVisible();
    const mine = (await card(page).boundingBox())!;
    for (const id of ["cookie-consent-banner", width < 760 ? "farah-launcher" : "farah-first-visit-hint"]) {
      const other = (await page.getByTestId(id).boundingBox())!;
      expect(overlaps(mine, other), `${id}: ${JSON.stringify([mine, other])}`).toBe(false);
    }
    await page.screenshot({ path: `test-results/fc3-first-visit-${width}.png` });
    expect(await nextAt(page, testUser.id), "shown is not a rest").toBeLessThanOrEqual(Date.now());
    await page.reload();
    await expect(card(page)).toBeVisible();
  });
}

test("a first visit opens it for an employer too", async ({ authedPage: page, testUser }) => {
  const org = await admin.from("organizations").insert({ name: `Card employer ${randomUUID().slice(0, 8)}`, created_by: testUser.id, verified: true }).select("id").single();
  if (org.error) throw new Error(`employer fixture: ${org.error.message}`);
  try {
    const member = await admin.from("organization_members").insert({ organization_id: org.data.id, user_id: testUser.id, role: "owner" });
    if (member.error) throw new Error(`member fixture: ${member.error.message}`);
    await consent(page);
    await open(page, 1360, "/employer/jobs");
    await expect(card(page).getByRole("button", { name: "Give feedback" })).toBeVisible();
  } finally {
    await deleteOrgsCascade(admin, [org.data.id]);
  }
});

const ACTS = [
  { name: "'Not now'", days: 14, act: (page: Page) => card(page).getByRole("button", { name: "Not now" }).click() },
  { name: "✕", days: 30, act: (page: Page) => card(page).getByRole("button", { name: "Close" }).click() },
  {
    name: "Escape",
    days: 30,
    act: async (page: Page) => {
      await card(page).getByRole("button", { name: "Give feedback" }).click();
      await page.keyboard.press("Escape");
    },
  },
  {
    name: "an answer",
    days: 30,
    act: async (page: Page) => {
      await card(page).getByRole("button", { name: "Give feedback" }).click();
      await card(page).getByRole("radio", { name: "4 of 5: Good" }).check({ force: true });
      await card(page).getByRole("button", { name: "Send" }).click();
    },
  },
];
for (const { name, days, act } of ACTS) {
  test(`${name} rests it ${days} days`, async ({ authedPage: page, testUser }) => {
    await consent(page);
    await open(page, 1360, "/tracker");
    await act(page);
    await expect(card(page)).toHaveCount(0);
    const rest = (await nextAt(page, testUser.id)) - Date.now();
    expect(rest).toBeGreaterThan(days * DAY - 60_000);
    expect(rest).toBeLessThanOrEqual(days * DAY);
    await page.reload();
    await page.waitForLoadState("networkidle");
    await buttonOnly(page);
  });
}

test("storage that cannot be written: it never opens by itself", async ({ authedPage: page }) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new Error("quota");
    };
  });
  for (let load = 0; load < 2; load += 1) {
    await open(page, 1360, "/tracker");
    await buttonOnly(page);
  }
});

for (const width of [760, 1024, 1360]) {
  test(`${width}: on a job's own page it opens by itself only where it leaves Apply and Save clear`, async ({ authedPage: page, testUser }) => {
    await seedBaseResume(testUser.id);
    await consent(page);
    // Tall, as tall as puts the action row under the bottom-right corner, and short.
    await open(page, width, `/jobs/${jobId}`, 1100);
    const [save, apply] = await actions(page);
    const low = Math.round(apply.y + apply.height + 40);
    const outcomes: string[] = [];
    for (const height of [1100, low, 640]) {
      await open(page, width, `/jobs/${jobId}`, height);
      await expect(page.getByRole("button", { name: "Apply", exact: true })).toBeAttached();
      await expect(card(page).or(launcher(page)).first()).toBeVisible();
      await page.waitForTimeout(500);
      const opened = (await card(page).count()) === 1;
      if (!opened) {
        // "Where it would": opened by hand, it does stand on one of them.
        await launcher(page).click();
      }
      const mine = (await card(page).boundingBox())!;
      const covered = (await actions(page)).some((b) => overlaps(mine, b));
      expect(covered, `${width}x${height}: opened by itself=${opened}, covers Apply or Save=${covered}`).toBe(!opened);
      outcomes.push(`${height}:${opened ? "opens" : "button only"}`);
      // The next loop starts from a first visit again.
      await page.evaluate(() => localStorage.removeItem(Object.keys(localStorage).find((k) => k.startsWith("talentrah:feedback-card")) ?? ""));
    }
    console.log(`FC3 job ${width}: ${outcomes.join(", ")} (Save ${Math.round(save.x)},${Math.round(save.y)} Apply ${Math.round(apply.x)},${Math.round(apply.y)})`);
    expect(outcomes[0], "with room, it opens").toContain("opens");
  });
}

test("375: on a job's own page there is only the button, clear of Apply and Save; it opens the question", async ({ authedPage: page, testUser }) => {
  await seedBaseResume(testUser.id);
  await consent(page);
  await open(page, 375, `/jobs/${jobId}`, 812);
  await buttonOnly(page);
  await page.screenshot({ path: "test-results/fc3-job-375.png" });
  const mine = (await launcher(page).boundingBox())!;
  for (const b of await actions(page)) expect(overlaps(mine, b), JSON.stringify([mine, b])).toBe(false);
  await launcher(page).click();
  await expect(card(page).getByRole("radio").first()).toBeAttached();
});

test("1360: the job page, for the report's picture", async ({ authedPage: page, testUser }) => {
  await seedBaseResume(testUser.id);
  await consent(page);
  await open(page, 1360, `/jobs/${jobId}`, 900);
  await expect(card(page).getByRole("button", { name: "Give feedback" })).toBeVisible();
  await page.screenshot({ path: "test-results/fc3-job-1360.png" });
});

test("375: an open invitation does not follow someone from the listings onto a job's page", async ({ authedPage: page, testUser }) => {
  await seedBaseResume(testUser.id);
  await consent(page);
  await open(page, 375, "/jobs", 812);
  await expect(card(page)).toBeVisible();
  await page.getByRole("link", { name: title }).first().click();
  await expect(page).toHaveURL(new RegExp(`/jobs/${jobId}`));
  await buttonOnly(page);
});

for (const [width, height] of [[760, 700], [1360, 900]] as const) {
  test(`${width}: clicking through from the listings, the job page is judged as drawn`, async ({ authedPage: page, testUser }) => {
    await seedBaseResume(testUser.id);
    await consent(page);
    await open(page, width, "/jobs", height);
    await expect(card(page)).toBeVisible();
    await page.getByRole("link", { name: title }).first().click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${jobId}`));
    await expect(page.getByRole("button", { name: "Apply", exact: true })).toBeVisible();
    await expect(card(page).or(launcher(page)).first()).toBeVisible();
    await page.waitForTimeout(500);
    const opened = (await card(page).count()) === 1;
    if (opened) {
      const mine = (await card(page).boundingBox())!;
      for (const b of await actions(page)) expect(overlaps(mine, b), JSON.stringify([mine, b])).toBe(false);
    }
    console.log(`FC3 click-through ${width}x${height}: ${opened ? "opens" : "button only"}`);
  });
}

for (const [what, markup] of [
  ["a dialog", '<div role="dialog" style="position:fixed;top:200px;left:40px;width:200px;height:100px">x</div>'],
  ["a form to type into, where the card would stand", '<form style="position:fixed;right:320px;bottom:40px;width:200px"><input aria-label="x"></form>'],
] as const) {
  test(`never over ${what}`, async ({ authedPage: page }) => {
    await consent(page);
    await page.addInitScript((html) => {
      document.addEventListener("DOMContentLoaded", () => document.body.insertAdjacentHTML("beforeend", html));
    }, markup);
    await open(page, 1360, "/tracker");
    await buttonOnly(page);
  });
}
