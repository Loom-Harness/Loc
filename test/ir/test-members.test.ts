// `as { role: … }` where roles are memberships.  What the seated member may do is
// the `test-members` corpus fixture's job, and that a shipped app has no such
// route is `test/behavioral/test-member-hook.mjs`'s.  This pins what neither
// can observe: a model whose tests seat nobody carries none of it, and one whose
// context tests alone seat members serves no route for it.  What a context test's
// member may do is run by `scripts/context-integration-e2e.sh` (`blocks.ddd`).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { buildLoomModel } from "../_helpers/ir.js";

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

describe("a member seated by a context test", () => {
  const BLOCKS = readFileSync(
    new URL("../e2e/fixtures/context-integration/blocks.ddd", import.meta.url),
    "utf8",
  );
  const refusals = async (source: string): Promise<(string | undefined)[]> =>
    validateLoomModel(await buildLoomModel(source))
      .filter((d) => d.severity === "error")
      .map((d) => d.code);

  it("is written by the test, and the app serves no route for it", async () => {
    expect(await carriers(BLOCKS)).toEqual([
      "api/platform/memberships.store.ts",
      "api/test/work.ts",
    ]);
  });

  it("names a role of the catalogue, the person and the tenant", async () => {
    expect(await refusals(BLOCKS)).toEqual([]);
    expect(await refusals(BLOCKS.replace('role: "admin" } {', 'role: "boss" } {'))).toEqual([
      "loom.role-unknown",
    ]);
    expect(
      await refusals(BLOCKS.replace(/as \{ [^}]*role: "admin" \} \{/, 'as { role: "admin" } {')),
    ).toEqual(["loom.e2e-principal-member"]);
  });

  it("is refused where the test's deployable does not host the memberships", async () => {
    const apart = BLOCKS.replace(
      "  api PeopleApi has",
      // Line by line: a census takes a template literal for a whole model.
      [
        "  subdomain Side {",
        "    context Notes has handlers {",
        "      aggregate Memo is tenantOwned, optimisticallyConcurrent has crud { text: string }",
        '      test "elsewhere" as { id: "ann", tenantId: "00000000-0000-4000-8000-0000000000a1", role: "admin" } {',
        '        let m = Memo.create(text: "x")',
        "      }",
        "    }",
        "  }",
        "  resource notesState { for: Notes, kind: state, use: primary }",
        "  api SideApi has routes(of: Side)",
        "  deployable side { platform: node contexts: [Notes] resources: [notesState] serves: SideApi port: 4001 auth: required tenant: user.tenantId }",
        "  api PeopleApi has",
      ].join("\n"),
    ).replace("  term Note {", "  term Memo { plural: Memos }\n  term Note {");
    expect(await refusals(apart)).toContain("loom.e2e-principal-member");
  });
});
