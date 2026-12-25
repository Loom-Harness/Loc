// The rendered LiveView shell of `heex-ui.ddd`.
//
// `run-heex-ui.mjs` copies this in as `heex-shell-ui.spec.ts` next to the emitted
// smoke spec and runs both against the booted Phoenix server.  Every assertion is
// on what the browser laid out, so a HEEx arm that stops emitting an element, or a
// pack that stops styling one, fails here while the route still answers 200.

import { expect, test } from "./fixtures";

// The breadcrumb trail is a list the pack's CSS lays out in a row.  The
// walker emits `breadcrumbs` / `breadcrumb-item` / `breadcrumb-sep` classes
// that no Tailwind utility spells, so a pack that does not define them
// renders the `<ol>` as a vertical stack: the first and last crumb then sit
// on different rows.
test("breadcrumbs render on a single row", async ({ page }) => {
  await page.goto("/shelf");
  const items = page.locator(".breadcrumbs .breadcrumb-item");
  await expect(items.first()).toBeVisible();
  expect(await items.count(), "the trail has a root and a current crumb").toBeGreaterThanOrEqual(2);

  const first = await items.first().boundingBox();
  const last = await items.last().boundingBox();
  expect(first, "first crumb is laid out").not.toBeNull();
  expect(last, "last crumb is laid out").not.toBeNull();
  expect(
    Math.abs((first?.y ?? 0) - (last?.y ?? 1000)),
    "first and last breadcrumb share one row (a stacked list differs by a row height)",
  ).toBeLessThan(6);
});

// The theme names a web font (`heex-ui.ddd`): the asset pipeline bundles its
// Fontsource stylesheets into app.css and copies the files they name beside it.
// A face the browser could not fetch never reaches `loaded`, so a missing copy
// or a dropped import fails here, while the page still renders in a fallback.
test("the theme's web font is bundled and loaded", async ({ page }) => {
  await page.goto("/shelf");
  const control = "main input:not([type=hidden])";
  await page.locator(control).first().waitFor();
  const family = "Lato";
  const got = await page.evaluate(
    async ({ fam, sel }) => {
      // `check` is true for a family no stylesheet declares, so the loaded faces
      // are counted too; `load` requests the face whether or not text uses it yet.
      await document.fonts.load(`16px "${fam}"`);
      await document.fonts.ready;
      const input = document.querySelector(sel);
      return {
        check: document.fonts.check(`16px "${fam}"`),
        faces: [...document.fonts].filter(
          (f) => f.family.replace(/["']/g, "") === fam && f.status === "loaded",
        ).length,
        control: input ? getComputedStyle(input).fontFamily : null,
      };
    },
    { fam: family, sel: control },
  );
  expect(got.faces, `a loaded "${family}" face (fonts.check ${got.check})`).toBeGreaterThan(0);
  expect(got.check, `fonts.check for "${family}"`).toBe(true);
  expect(
    (got.control ?? "")
      .split(",")[0]
      ?.trim()
      .replace(/^["']|["']$/g, ""),
    `the form control's font-family ${JSON.stringify(got.control)}`,
  ).toBe(family);
});
