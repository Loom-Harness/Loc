// `as { role: … }` where roles are memberships.  What the seated member may do is
// the `test-members` corpus fixture's job, and that a shipped app has no such
// route is `test/behavioral/test-member-hook.mjs`'s.  This pins what neither
// can observe: a model whose tests seat nobody carries none of it.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";

const SEATING = readFileSync(
  new URL("../fixtures/corpus/test-members.ddd", import.meta.url),
  "utf8",
).replaceAll("__PLATFORM__", "node");

const carriers = async (source: string): Promise<string[]> =>
  [...(await generateSystemFiles(source))]
    .filter(([, text]) => /__test\/member|seatMember/.test(text))
    .map(([path]) => path)
    .sort();

describe("the member-seating hook", () => {
  it("is generated for a model whose tests name a role", async () => {
    expect(await carriers(SEATING)).toEqual([
      "d/host/app.ts",
      // The routes that ask for no signed-in caller; the hook asks for its token.
      "d/platform/auth/middleware.ts",
      "d/platform/memberships.store.ts",
      "e2e/TestMembers.e2e.test.ts",
    ]);
  });

  it("is in no file of a model whose tests name none", async () => {
    expect(await carriers(SEATING.replaceAll(/, role: (clerk|admin)/g, ""))).toEqual([]);
  });
});
