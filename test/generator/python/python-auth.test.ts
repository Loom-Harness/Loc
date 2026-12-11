import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generateSystemFilesUnchecked } from "../../_helpers/index.js";
import { pyFile } from "../../_helpers/python-layout.js";

// ---------------------------------------------------------------------------
// Python backend — auth gate (plan S16, docs/auth.md).  An
// `auth: required` deployable emits the User dataclass + verifier
// registry + Starlette middleware; a `requires`-guarded operation
// gains a trailing `current_user: User` parameter (threaded from
// `request.state.current_user`, denied with RFC 7807 403), a
// currentUser-scoped criterion read reads the actor into the repository
// predicate, and domain tests inject a synthetic full-access actor.
// Verified live (401 / 403 / 204 / row-level `mine` scoping).
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = fs.readFileSync(
  path.resolve(here, "../../e2e/fixtures/python-build/auth.ddd"),
  "utf8",
);

describe("python auth gate", () => {
  it("anonymous deployables emit no auth module and stay Noop-shaped", async () => {
    const source = FIXTURE.replace(/\n {4}auth: required\n/, "\n");
    expect(source).not.toMatch(/^\s*auth: required\s*$/m);
    // INVALID ON PURPOSE, and the invalidity is the subject: dropping
    // `auth: required` from a system whose operations carry `requires
    // currentUser…` guards is exactly what `loom.guard-principal-without-auth`
    // refuses.  What this pins is the emitter's behaviour under that refusal —
    // no auth module, Noop-shaped main — so the fixture must stay refused.
    const files = await generateSystemFilesUnchecked(
      source,
      "a `requires currentUser` guard with `auth: required` stripped is what " +
        "loom.guard-principal-without-auth refuses; the no-auth EMISSION is the subject",
    );
    expect(pyFile(files, "api/app/auth/user.py")).toBeUndefined();
    const main = pyFile(files, "api/app/main.py")!;
    expect(main).not.toContain("AuthMiddleware");
    expect(main).not.toContain("assert_user_verifier_registered");
  });
});
