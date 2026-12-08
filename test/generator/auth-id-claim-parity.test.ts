// An id-typed `user { … }` claim — `customerId: Customer id?` — across all
// five backends.  D6/P2 of `https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/2026-09-10-eshop-dev-experience.md`.
//
// One `.ddd` line broke FOUR of five backends, four different ways, and the
// four symptoms are two independent bugs:
//
//   (a) THE OPTIONAL MARKER WAS EMITTED TWICE.  `FieldIR.type` already carries
//       the `optional` wrapper for anything the source wrote `T?` (`lowerAtom`
//       wraps on `t.optional`), and the auth emitters re-wrapped off the
//       redundant `FieldIR.optional` flag.  Node got
//       `Ids.CustomerId | null | null`, python `CustomerId | None | None`, and
//       .NET `CustomerId??` — where `??` is the null-coalescing OPERATOR, not a
//       type suffix, so the project does not parse at all.  Fixed once, in the
//       SHARED type dispatcher (`src/generator/_type/target.ts`), which now
//       collapses a nested optional rather than in four call sites.
//
//   (b) THE ID TYPE WAS NEVER IMPORTED.  The strong-id class is emitted into
//       the DOMAIN tree (`domain/ids.ts`, `<basePkg>.domain.ids`,
//       `app/domain/ids`) while `User` is emitted into the AUTH tree, so
//       naming it without an import is `TS2503: Cannot find namespace 'Ids'`
//       on node and `cannot find symbol` on java — where it was the ONLY error
//       in the whole generated tree.  On PYTHON it is worse than a type error:
//       the OIDC verifier's annotation sits inside `cast(...)` in a function
//       BODY, so python evaluates it on every call — a missing import there is
//       a `NameError` raised on every token verification, i.e. login is
//       permanently broken at runtime.
//
// Elixir is correct by construction (the claim shape is a plain map, with no
// type annotation to double and no symbol to import), and is pinned here as
// the fifth arm so the parity claim covers every backend rather than four.
//
// The source is the CORPUS fixture, so this fast per-PR gate and the
// per-backend compile legs (`corpus-{tsc,java,python,dotnet,elixir}-build`)
// assert over one `.ddd`, not two that can drift.

import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/index.js";
import type { Backend } from "../fixtures/corpus/backends.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";

const FEATURE = "auth-id-claim";

async function emit(backend: Backend): Promise<Map<string, string>> {
  return generateSystemFiles(corpusSourceFor(FEATURE, backend));
}

/** One emitted file, by path suffix — fails loudly rather than silently
 *  asserting over an empty string when the emitter renames a file. */
function file(files: Map<string, string>, suffix: string): string {
  const hitPath = dotnetPaths(files, suffix)[0];
  const hit = hitPath === undefined ? undefined : ([hitPath, files.get(hitPath)!] as const);
  if (!hit) {
    throw new Error(
      `no emitted file ends with '${suffix}' — emitted:\n  ${[...files.keys()].join("\n  ")}`,
    );
  }
  return hit[1];
}

describe("id-typed user claim — the optional marker is emitted ONCE", () => {
  it("node: `Ids.CustomerId | null`, never `| null | null`", async () => {
    const files = await emit("node");
    const userTypes = file(files, "auth/user-types.ts");
    expect(userTypes).toContain("customerId: Ids.CustomerId | null;");
    expect(userTypes).not.toContain("| null | null");
    const oidc = file(files, "auth/oidc.ts");
    expect(oidc).toContain("as Ids.CustomerId | null,");
    expect(oidc).not.toContain("| null | null");
  });

  it("dotnet: `CustomerId?`, never the un-parseable `CustomerId??`", async () => {
    const user = file(await emit("dotnet"), "Auth/User.cs");
    expect(user).toContain("CustomerId? CustomerId");
    expect(user).not.toContain("CustomerId??");
  });

  it("python: `CustomerId | None`, never `| None | None`", async () => {
    const files = await emit("python");
    const user = file(files, "app/auth/user.py");
    expect(user).toContain("customer_id: CustomerId | None");
    expect(user).not.toContain("| None | None");
    const oidc = file(files, "app/auth/oidc.py");
    expect(oidc).toContain("cast(CustomerId | None,");
    expect(oidc).not.toContain("| None | None");
  });

  it("java: a nullable reference component, unmarked (java has no `?` suffix)", async () => {
    const user = file(await emit("java"), "auth/User.java");
    expect(user).toContain("CustomerId customerId");
  });
});

describe("id-typed user claim — the id type is IMPORTED where it is named", () => {
  it("node: both auth modules that name `Ids.` import the namespace", async () => {
    const files = await emit("node");
    for (const suffix of ["auth/user-types.ts", "auth/oidc.ts"]) {
      const src = file(files, suffix);
      expect(src, `${suffix} names Ids.`).toContain("Ids.CustomerId");
      expect(src, `${suffix} imports Ids`).toContain('import * as Ids from "../../host/ids";');
    }
  });

  it("java: User.java imports the strong id type", async () => {
    const user = file(await emit("java"), "auth/User.java");
    // `User` is in `<basePkg>.auth`; `CustomerId` in `<basePkg>.domain.ids`.
    expect(user).toMatch(/^import \S+\.domain\.ids\.CustomerId;$/m);
  });

  it("python: BOTH the dataclass and the OIDC verifier import the NewType", async () => {
    const files = await emit("python");
    for (const suffix of ["app/auth/user.py", "app/auth/oidc.py"]) {
      const src = file(files, suffix);
      expect(src, `${suffix} names CustomerId`).toContain("CustomerId");
      expect(src, `${suffix} imports CustomerId`).toMatch(
        /from app\.host\.ids import [^\n]*\bCustomerId\b/,
      );
    }
  });

  it("dotnet: the claim's id type sits in Kernel beside User.cs", async () => {
    const files = await emit("dotnet");
    const user = file(files, "Kernel/User.cs");
    const id = file(files, "Kernel/CustomerId.cs");
    const ns = /^namespace (\S+);$/m.exec(id)?.[1];
    expect(ns).toBeDefined();
    // Same namespace, so User.cs needs no using-directive to name it.
    expect(user).toContain(`namespace ${ns};`);
  });

  it("elixir: the claim shape is an untyped map — nothing to import or double", async () => {
    const files = await emit("vanilla");
    const joined = [...files.values()].join("\n");
    // The claim still rides the principal (it is projected from the token) …
    expect(joined).toContain("customer_id");
    // … but no arm of the emitted Elixir carries a doubled nullable marker.
    expect(joined).not.toContain("| None | None");
  });
});

// ---------------------------------------------------------------------------
// The NON-optional twin — `customerId: Customer id`, no `auth { … }` block, so
// every backend emits its DEV-STUB principal and has to produce a VALUE for an
// id-typed claim.  A different defect in a different place from everything
// above: #2869 fixed the claim's TYPE and its IMPORT and left the five dev-stub
// value tables writing a RAW SCALAR where the emitted id is a nominal type.
//
// The sibling fixture cannot reach this arm.  An OPTIONAL claim short-circuits
// to null/None/nil in every stub table before the type is consulted, and on
// node, python and elixir the OIDC verifier REPLACES the dev stub rather than
// joining it — so `auth-id-claim.ddd` (optional + `auth { oidc }`) leaves the
// `id` arm of all five tables unexecuted.  Hence `auth-id-claim-stub.ddd`.
//
// Two of the four symptoms are hard compile errors, which is why the compile
// legs (`corpus-tsc-build` / `corpus-dotnet-build`) are this fixture's real
// oracle; these assertions are the fast per-PR witness over all five at once.
// ---------------------------------------------------------------------------

const STUB_FEATURE = "auth-id-claim-stub";
const ZERO_ID = "00000000-0000-0000-0000-000000000000";

async function emitStub(backend: Backend): Promise<Map<string, string>> {
  return generateSystemFiles(corpusSourceFor(STUB_FEATURE, backend));
}

describe("NON-optional id claim — the dev-stub principal CONSTRUCTS the id", () => {
  it("node: the branded factory, not a bare string (TS2322)", async () => {
    const files = await emitStub("node");
    const stub = file(files, "auth/dev-stub.ts");
    expect(stub).toContain(`customerId: Ids.CustomerId("${ZERO_ID}")`);
    // A bare literal is `Type 'string' is not assignable to type 'CustomerId'`.
    expect(stub).not.toContain(`customerId: "${ZERO_ID}"`);
    // …and the factory has to be in scope — the ids live in a sibling tree.
    expect(stub).toContain('import * as Ids from "../../host/ids";');
    // The OPTIONAL claim beside it stays null: the declaration allows it.
    expect(stub).toContain("referrerId: null");
  });

  it("dotnet: `new CustomerId(Guid.Empty)`, not a bare Guid (CS0029)", async () => {
    const stub = file(await emitStub("dotnet"), "Auth/DevStubUserVerifier.cs");
    expect(stub).toContain("CustomerId: new CustomerId(System.Guid.Empty)");
    // `readonly record struct CustomerId(Guid Value)` declares no implicit
    // conversion, so the bare `Guid.Empty` this replaced did not compile.
    expect(stub).not.toContain("CustomerId: System.Guid.Empty");
    expect(stub).toMatch(/^using \S+\.Kernel;$/m);
    expect(stub).toContain("ReferrerId: null");
  });

  it("java: the zero strong id, not a null one", async () => {
    const stub = file(await emitStub("java"), "auth/DevStubUserVerifier.java");
    expect(stub).toContain("new CustomerId(new java.util.UUID(0L, 0L))");
    expect(stub).toMatch(/^import \S+\.domain\.ids\.CustomerId;$/m);
  });

  it("python: the NewType factory, imported where it is called", async () => {
    const main = file(await emitStub("python"), "app/main.py");
    expect(main).toContain(`customer_id=CustomerId("${ZERO_ID}")`);
    expect(main).toMatch(/from app\.\w+\.contracts import [^\n]*\bCustomerId\b/);
    expect(main).toContain("referrer_id=None");
  });

  it("elixir: the bare scalar an untyped LiveView principal carries", async () => {
    const joined = [...(await emitStub("vanilla")).values()].join("\n");
    expect(joined).toContain(`"customer_id" => "${ZERO_ID}"`);
  });
});

// ---------------------------------------------------------------------------
// The FOREIGN twin — `agentId: Agent id?` on a deployable that does NOT host
// `Agent`.  The `user { … }` shape is
// system-wide, so `payments` emits the same `User` type as `agents`, naming the
// `AgentId` brand — which its ids module only declared for HOSTED aggregates.
// node TS2694, python ImportError at boot, java/.NET missing symbol.  The claim
// shape is now a foreign-id source (`src/ir/util/foreign-ids.ts`).
// ---------------------------------------------------------------------------

const FOREIGN_FEATURE = "auth-id-claim-foreign";

/** The `payments` deployable's files only (it hosts `Billing`, not `Agents`). */
async function emitPayments(backend: Backend): Promise<Map<string, string>> {
  const all = await generateSystemFiles(corpusSourceFor(FOREIGN_FEATURE, backend));
  return new Map([...all].filter(([p]) => p.startsWith("payments/")));
}

describe("id claim naming a NON-hosted aggregate — the brand is declared locally", () => {
  it("node: kernel/ids.ts exports the AgentId brand the auth modules name", async () => {
    const files = await emitPayments("node");
    expect(file(files, "auth/user-types.ts")).toContain("Ids.AgentId");
    expect(file(files, "kernel/ids.ts")).toContain("export type AgentId =");
  });

  it("python: app/domain/ids.py declares the AgentId NewType user.py imports", async () => {
    const files = await emitPayments("python");
    expect(file(files, "app/auth/user.py")).toMatch(
      /from app\.(?:\w+\.contracts|kernel\.ids) import [^\n]*\bAgentId\b/,
    );
    expect(file(files, "app/domain/ids.py")).toContain('AgentId = NewType("AgentId", str)');
  });

  it("dotnet: Domain/Ids/AgentId.cs exists", async () => {
    const files = await emitPayments("dotnet");
    expect(file(files, "Auth/User.cs")).toContain("AgentId? AgentId");
    expect(file(files, "Domain/Ids/AgentId.cs")).toContain("record struct AgentId(");
  });

  it("java: domain/ids/AgentId.java exists", async () => {
    const files = await emitPayments("java");
    expect(file(files, "auth/User.java")).toContain("AgentId agentId");
    expect(file(files, "domain/ids/AgentId.java")).toContain("public record AgentId(");
  });
});
