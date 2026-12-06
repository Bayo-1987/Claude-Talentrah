/**
 * The "test accounts" audience on /admin/messages/new: one more choice in the Audience list, worded plainly, and the default stays "Only me (a test)". It takes no input of its own: the list
 * is the owner's, kept in the database and written only by owner-run SQL, so there is nothing on the page to type, tick or edit.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ComposeForm } from "@/components/admin/messages/compose-form";
import { describeAudience } from "@/lib/admin/messages/countries";
import { ADMIN_SEGMENT_KEYS } from "@/lib/notifications/contract";

const noop = async () => ({ status: "idle" as const });
const html = renderToStaticMarkup(<ComposeForm action={noop} promotionsOn={false} emailOn />);
const audienceSelect = /<select name="segmentKey"[^>]*>([\s\S]*?)<\/select>/.exec(html)![1];

describe("the compose form", () => {
  it("offers the test accounts audience, with a plain label that says how many at most", () => {
    expect(audienceSelect).toContain('value="test_accounts"');
    expect(audienceSelect).toContain("The test accounts on the owner&#x27;s list (at most 5)");
  });

  it("still lists every audience key exactly once, and the default is still the sender alone", () => {
    for (const key of ADMIN_SEGMENT_KEYS) expect(audienceSelect.split(`value="${key}"`)).toHaveLength(2);
    expect(/<option value="self_test"[^>]*selected/.test(audienceSelect)).toBe(true);
  });

  it("adds no input for the list: the page has nothing that carries ids, addresses or a list to edit", () => {
    expect(html).not.toMatch(/name="(testAccounts|segmentIds|segmentTestAccounts|testAccountIds)/);
  });
});

describe("the audience in words", () => {
  it("says it is the owner's list of test accounts, with no items to expand", () => {
    expect(describeAudience("test_accounts", {})).toEqual({ summary: "The test accounts on the owner's list", items: [] });
  });
});
