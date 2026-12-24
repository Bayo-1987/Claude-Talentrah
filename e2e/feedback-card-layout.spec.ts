/**
 * FEEDBACK-WIDGET-1 in a real browser: the card must never cover the Farah column, the Farah launcher or the install strip, at any of the widths the Reviewer named.
 * The spec switches the `feedback_card` flag on for its own run and puts it back; the suite runs one spec at a time (playwright.config.ts, workers: 1).
 * FEEDBACK-CARD-2 adds: both steps of a card that opened by itself at 375px, on a tall and a short screen; where focus goes; and the rounding.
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
  await card.getByRole("button", { name: "Give feedback" }).click();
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

/** The third visit day, so the card opens by itself. */
async function dueToday(page: Page, userId: string) {
  await page.addInitScript((id) => localStorage.setItem(`talentrah:feedback-card:${id}:visit-days`, JSON.stringify(["2026-1-1", "2026-1-2"])), userId);
}

/** Fits across, and every control can be brought into view and is what is really under the pointer there. */
async function expectReachable(page: Page, step: string) {
  const card = page.getByTestId("feedback-card");
  expect(await card.evaluate((el) => el.scrollWidth - el.clientWidth), `${step}: the card scrolls sideways`).toBeLessThanOrEqual(0);
  const controls = await card.locator("button, input[type=radio], textarea").all();
  expect(controls.length, step).toBeGreaterThanOrEqual(3);
  for (const control of controls) {
    await control.scrollIntoViewIfNeeded();
    const reached = await control.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { hit: at === el || el.contains(at), across: r.left >= 0 && r.right <= innerWidth, name: el.getAttribute("aria-label") ?? el.textContent ?? el.tagName };
    });
    expect(reached, `${step}: ${reached.name}`).toMatchObject({ hit: true, across: true });
  }
  await card.evaluate((el) => (el.scrollTop = 0));
}

for (const height of [812, 560]) {
  test(`375x${height}: both steps fit across, stay above the install strip, and every control can be reached`, async ({ authedPage: page, testUser }) => {
    await dueToday(page, testUser.id);
    await page.addInitScript(() => localStorage.setItem("talentrah-cookie-consent", "accepted"));
    await page.setViewportSize({ width: 375, height });
    await page.goto("/tracker");
    const card = page.getByTestId("feedback-card");
    await expect(card).toBeVisible();
    await showStrip(page);
    for (const step of ["step A", "step B"]) {
      if (step === "step B") await card.getByRole("button", { name: "Give feedback" }).click();
      const mine = await box(page, "feedback-card");
      expect(mine.x, `${step}: off the left edge`).toBeGreaterThanOrEqual(0);
      expect(mine.x + mine.width, `${step}: off the right edge`).toBeLessThanOrEqual(375);
      expect(mine.y, `${step}: off the top`).toBeGreaterThanOrEqual(0);
      const strip = await box(page, "install-strip");
      expect(mine.y + mine.height, `${step}: reaches into the install strip`).toBeLessThanOrEqual(strip.y);
      expect(overlaps(mine, await box(page, "farah-launcher")), `${step}: covers the Farah launcher`).toBe(false);
      await expectReachable(page, step);
    }
  });
}

test("focus: none taken at step A, moved into step B, and handed back on close", async ({ authedPage: page, testUser }) => {
  await dueToday(page, testUser.id);
  await arrive(page, 1360, "/tracker", "feedback-card");
  const card = page.getByTestId("feedback-card");
  const launcher = page.getByTestId("feedback-launcher");
  const inside = () => card.evaluate((el) => el.contains(document.activeElement));
  expect(await inside()).toBe(false);
  await card.getByRole("button", { name: "Give feedback" }).click();
  await expect(card).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await expect(launcher).toBeFocused();
  await launcher.click();
  await expect(card).toBeFocused();
  await card.getByRole("button", { name: "Not now" }).click();
  await expect(launcher).toBeFocused();
});

test("focus where no button is drawn: it goes back to what had it before the card", async ({ authedPage: page, testUser }) => {
  await dueToday(page, testUser.id);
  await arrive(page, 1360, "/jobs", "feedback-card");
  const card = page.getByTestId("feedback-card");
  const search = page.locator("main input:not([type=hidden])").first();
  await search.focus();
  await card.getByRole("button", { name: "Give feedback" }).focus();
  await page.keyboard.press("Enter");
  await expect(card).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await expect(search).toBeFocused();
});

test("the card is rounded, with a border and no shadow; the small button stays square", async ({ authedPage: page, testUser }) => {
  await dueToday(page, testUser.id);
  await arrive(page, 1360, "/tracker", "feedback-card");
  const card = page.getByTestId("feedback-card");
  const look = (el: Element) => {
    const s = getComputedStyle(el);
    return { radius: parseFloat(s.borderTopLeftRadius), border: s.borderTopStyle, width: parseFloat(s.borderTopWidth), shadow: s.boxShadow };
  };
  const panel = await card.evaluate(look);
  expect(panel).toMatchObject({ radius: 14, border: "solid", shadow: "none" });
  expect(panel.width, "a 1.5px border, which a browser may round to 1px").toBeGreaterThanOrEqual(1);
  expect((await card.getByRole("button", { name: "Give feedback" }).evaluate(look)).radius).toBeGreaterThanOrEqual(22);
  expect(await card.locator("h2").evaluate((el) => getComputedStyle(el).fontFamily)).toContain("Newsreader");
  await card.getByRole("button", { name: "Give feedback" }).click();
  expect((await card.getByRole("button", { name: "Send" }).evaluate(look)).radius).toBeGreaterThanOrEqual(22);
  expect((await card.getByRole("textbox").evaluate(look)).radius).toBe(10);
  await card.getByRole("button", { name: "Close" }).click();
  expect((await page.getByTestId("feedback-launcher").evaluate(look)).radius).toBe(0);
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
