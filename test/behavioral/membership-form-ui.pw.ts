// The invite form of a membership, filled: what the browser refuses on its own,
// and what it sends.
//
// Copied into the GENERATED frontend's `e2e/` dir by `membership-form-ui.mjs`
// (as `membership-form-ui.spec.ts`).  Hand-authored because the `test e2e` DSL
// has no verb for "this message shows at this field and nothing was sent".

import { expect, test } from "./fixtures";

test("the role is chosen from the declared roles and bad input stays in the browser", async ({
  page,
}) => {
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST") sent.push(r.url());
  });
  await page.goto("/members/new");
  const role = page.getByTestId("members-new-input-role");
  await expect(role).toHaveAttribute("role", "combobox");

  // The empty form names both fields.
  await page.getByTestId("members-new-submit").click();
  await expect(page.getByText("Email must be given")).toBeVisible();
  await expect(page.getByText("Role must be declared")).toBeVisible();

  await role.click();
  await expect(page.getByRole("option")).toHaveText(["owner", "admin", "clerk"]);
  await page.getByRole("option", { name: "admin", exact: true }).click();
  await page.getByTestId("members-new-input-email").fill("not-an-address");
  await page.getByTestId("members-new-submit").click();
  await expect(page.getByText("Email must be an address")).toBeVisible();
  await expect(page.getByText("Role must be declared")).toHaveCount(0);
  expect(sent).toEqual([]);

  // A good form is sent.
  await page.getByTestId("members-new-input-email").fill("new@x.test");
  const [request] = await Promise.all([
    page.waitForRequest((r) => r.method() === "POST" && /\/api\/members$/.test(r.url())),
    page.getByTestId("members-new-submit").click(),
  ]);
  expect(request.postDataJSON()).toEqual({ email: "new@x.test", role: "admin" });
});
