/**
 * FEEDBACK-WIDGET-1 in a real browser: the card must never cover the Farah column, the Farah launcher or the install strip, at any of the widths the Reviewer named.
 * The spec switches the `feedback_card` flag on for its own run and puts it back; the suite runs one spec at a time (playwright.config.ts, workers: 1).
 */
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { admin, expect, seedBaseResume, test } from "./fixtures/authed";

const FLAG = "feedback_card";
let before = false;

async function setFlag(enabled: boolean) {
  const { error } = await admin.from("feature_flags").update({ enabled }).eq("key", FLAG);
  if (error) throw new Error(`feature flag: ${error.message}`);
}

test.beforeAll(async () => {
  const { data, error } = await admin.from("feature_flags").select("enabled").eq("key", FLAG).single();
  if (error) throw new Error(`feature flag: ${error.message}`);
  before = data.enabled;
  await setFlag(true);
});
test.afterAll(async () => {
  await setFlag(before);
});

type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const box = async (page: Page, testId: string) => (await page.getByTestId(testId).boundingBox())!;

/** A real install offer, so the strip is on screen and publishes its height. */
async function showStrip(page: Page) {
  await page.evaluate(() => {
    window.dispatchEvent(
      Object.assign(new Event("beforeinstallprompt", { cancelable: true }), { prompt: () => Promise.resolve(), userChoice: Promise.resolve({ outcome: "dismissed" as const }) }),
    );
  });
  await expect(page.getByTestId("install-strip")).toBeVisible();
}

/** `shown` is what must be there once the page has settled: the small button, or the card where it opens by itself (the button is then gone). */
async function arrive(page: Page, width: number, path = "/tracker", shown = "feedback-launcher") {
  await page.addInitScript(() => localStorage.setItem("talentrah-cookie-consent", "accepted"));
  await page.setViewportSize({ width, height: 800 });
  await page.goto(path);
  await expect(page.getByTestId(shown)).toBeVisible();
}

/** Inside the window, and clear of each thing it must not cover. */
async function expectClear(page: Page, testId: string, width: number, others: string[]) {
  const mine = await box(page, testId);
  expect(mine.x, `${testId} off the left edge`).toBeGreaterThanOrEqual(0);
  expect(mine.x + mine.width, `${testId} off the right edge`).toBeLessThanOrEqual(width);
  expect(mine.y, `${testId} off the top`).toBeGreaterThanOrEqual(0);
  expect(mine.y + mine.height, `${testId} off the bottom`).toBeLessThanOrEqual(800);
  for (const other of others) expect(overlaps(mine, await box(page, other)), `${testId} covers ${other}: ${JSON.stringify([mine, await box(page, other)])}`).toBe(false);
}

for (const width of [760, 1024, 1360, 1600]) {
  test(`${width}: neither the button nor the card touches the Farah column or the install strip`, async ({ authedPage: page }) => {
    await arrive(page, width);
    await showStrip(page);
    await expectClear(page, "feedback-launcher", width, ["farah-sheet", "install-strip"]);
    await page.getByTestId("feedback-launcher").click();
    await expectClear(page, "feedback-card", width, ["farah-sheet", "install-strip"]);
  });
}

for (const width of [320, 360, 390, 412]) {
  test(`${width}: neither the button nor the card touches the Farah launcher or the install strip`, async ({ authedPage: page }) => {
    await arrive(page, width);
    await showStrip(page);
    await expectClear(page, "feedback-launcher", width, ["farah-launcher", "install-strip"]);
    await page.getByTestId("feedback-launcher").click();
    await expectClear(page, "feedback-card", width, ["farah-launcher", "install-strip"]);
  });
}

test("third visit day: it opens by itself, a rating is sent, the card closes and the row is stored", async ({ authedPage: page, testUser }) => {
  await page.addInitScript((id) => {
    const key = `talentrah:feedback-card:${id}:visit-days`;
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(["2026-1-1", "2026-1-2"]));
  }, testUser.id);
  await arrive(page, 1360, "/jobs", "feedback-card");
  const card = page.getByTestId("feedback-card");
  await card.getByRole("radio", { name: "4 of 5: Good" }).check({ force: true });
  const comment = `e2e ${randomUUID().slice(0, 8)}`;
  await card.getByRole("textbox").fill(comment);
  await card.getByRole("button", { name: "Send" }).click();
  await expect(card).toHaveCount(0);
  const { data, error } = await admin.from("feedback_card_responses").select("rating, comment, route, role, device_class").eq("user_id", testUser.id);
  expect(error).toBeNull();
  expect(data).toEqual([{ rating: 4, comment, route: "/jobs", role: "seeker", device_class: "computer" }]);
  // /jobs has no small button (feedback-card-jobs.spec.ts); the cap keeps the card shut.
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId("feedback-launcher")).toHaveCount(0);
});

test("settings shows neither", async ({ authedPage: page }) => {
  await arrive(page, 1360);
  await page.goto("/settings");
  await expect(page.locator("h1").first()).toBeVisible();
  await expect(page.getByTestId("feedback-launcher")).toHaveCount(0);
  await expect(page.getByTestId("feedback-card")).toHaveCount(0);
});

test("the flag off: nothing at all", async ({ authedPage: page }) => {
  await setFlag(false);
  try {
    await page.setViewportSize({ width: 1360, height: 800 });
    await page.goto("/tracker");
    await expect(page.getByTestId("farah-sheet")).toBeAttached();
    await page.waitForLoadState("networkidle");
    await expect(page.getByTestId("feedback-launcher")).toHaveCount(0);
    await expect(page.getByTestId("feedback-card")).toHaveCount(0);
  } finally {
    await setFlag(true);
  }
});

test("first apply: nothing on the job's own page, then the card opens on the next page", async ({ authedPage: page, testUser }) => {
  await seedBaseResume(testUser.id);
  const { data: org, error: orgError } = await admin.from("organizations").insert({ name: `Feedbackcard ${randomUUID().slice(0, 8)}`, created_by: testUser.id, verified: true }).select("id").single();
  if (orgError) throw new Error(`org fixture: ${orgError.message}`);
  const { data: job, error } = await admin
    .from("job_postings")
    .insert({ source_type: "internal", organization_id: org.id, company_name: "Feedbackcard", title: `E2E apply ${randomUUID().slice(0, 8)}`, description: "Fixture posting.", structured_jd: {}, status: "open", posted_at: new Date().toISOString(), dedup_fingerprint: randomUUID() })
    .select("id")
    .single();
  if (error) throw new Error(`job fixture: ${error.message}`);
  try {
    await page.addInitScript(() => localStorage.setItem("talentrah-cookie-consent", "accepted"));
    await page.setViewportSize({ width: 1360, height: 800 });
    await page.goto(`/jobs/${job.id}`);
    await page.getByRole("button", { name: "Apply", exact: true }).first().click();
    await expect(page.getByRole("button", { name: "Applied" }).or(page.getByText("Applied", { exact: true })).first()).toBeVisible();
    await expect(page.getByTestId("feedback-card")).toHaveCount(0);
    await page.getByRole("link", { name: "Job Tracker" }).first().click();
    await expect(page.getByTestId("feedback-card")).toBeVisible();
    await page.reload();
    await expect(page.getByTestId("feedback-launcher")).toBeVisible();
    await expect(page.getByTestId("feedback-card")).toHaveCount(0);
  } finally {
    await admin.from("applications").delete().eq("job_posting_id", job.id);
    await admin.from("job_postings").delete().eq("id", job.id);
    await admin.from("organizations").delete().eq("id", org.id);
  }
});
