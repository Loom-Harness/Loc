import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import { lowerModel } from "../../src/ir/lower/lower.js";
import type { DomainServiceIR, LoomModel, StmtIR, TypeIR } from "../../src/ir/types/loom-ir.js";
import { createDddServices } from "../../src/language/ddd-module.js";
import type { Model } from "../../src/language/generated/ast.js";
import { parseHelper } from "../_helpers/versioned.js";

// ---------------------------------------------------------------------------
// The IR TYPE of a `let` that binds a repository READ inside a `domainService`
// operation body (testability audit F1, `https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/2026-09-13-testability-audit.md`).
//
// WHY THIS PINS THE TYPE AND NOT THE RENDERED STRING.  The reported symptom was
// `return found.count > 0` emitted verbatim — TS2339 on `Owner[]`, `found.count()`
// on a java `List<Owner>`, and on .NET `found.Count > 0`, which COMPILES by C#
// naming coincidence alone.  A test that asserts `f.count` renders `.length`
// would pass again the day someone special-cases the member name, while every
// other member read off the same binding stayed wrong.  The defect is the
// BINDING'S TYPE: it was `string` (`memberType`'s default fallback), so the
// grapheme-safe STRING lowering of `.length` (`[...f].length`) came out of a
// binding holding an array — that spread is the tell, and it is what these
// assertions are really guarding.
//
// Lowering only (`lowerModel`), deliberately: this is a phase-⑤ fact, and
// reading it off the IR keeps the test blind to which backend renders what.
// ---------------------------------------------------------------------------

/** The `let` arm of `StmtIR`. The union's arms are inline and unnamed, so
 *  narrow by `kind` rather than importing a type that does not exist. */
type LetStmt = Extract<StmtIR, { kind: "let" }>;

const services = createDddServices(NodeFileSystem);
const parse = parseHelper<Model>(services.Ddd);

const OWNER: TypeIR = { kind: "entity", name: "Owner", declKind: "aggregate" };

const SRC = `
system RosterSys {
  subdomain Fleet { context Fleet has handlers {
    aggregate Owner is optimisticallyConcurrent, has crud { tier: string  label: string  unique (tier) }

    criterion InTier(tier: string) of Owner = this.tier == tier
    retrieval TopOwners of Owner { where InTier("gold") }

    criterion OwnersByLabel(label: string) of Owner = this.label == label

    domainService Roster {
      // the natural-key reads over the declared unique (tier): getBy throws on
      // a miss (the bare row), findBy returns absent (T?).
      operation keySingle(t: string): bool { let f = Owner.getBy(tier: t)  return f.label == "" }
      operation keyOptional(t: string): bool { let f = Owner.findBy(tier: t)  return f == null }
      operation criterionByLabel(l: string): bool { let f = Owner.find(OwnersByLabel(l))  return f == null }
      // 'named' — the BUILT-IN verbs every repository auto-emits.  They do NOT
      // share one shape.  Two axes, not one: getById/findById load a single row
      // where findAll/all return the whole collection, AND getById THROWS on a
      // miss where findById RETURNS ABSENT — so findById binds an OPTIONAL
      // Owner, not a bare one.  Collapsing either axis reintroduces the bug for
      // the other half: bind findAll as one aggregate and .count emits verbatim;
      // bind findById as non-null and every backend dereferences it unguarded
      // (and .NET/elixir emit a method name that does not even exist).
      operation builtinGetById(o: Owner id): string { let f = Owner.get(o)  return f.label }
      operation builtinFindById(o: Owner id): string { let f = Owner.find(o)  return f != null ? f.label : "" }
      operation builtinFindAll(): bool { let f = Owner.all()  return f.count > 0 }
      operation builtinAll(): bool { let f = Owner.all()  return f.count > 0 }
      // the criterion / retrieval shapes
      operation criterionAll(t: string): bool { let f = Owner.all(InTier(t))  return f.count > 0 }
      operation criterionOne(t: string): bool { let f = Owner.find(InTier(t))  return f == null }
      operation retrievalRun(): bool { let f = Owner.all(TopOwners)  return f.count > 0 }
    }
  } }

  api FleetApi has routes(of: Fleet)
  storage primary { type: postgres }
  resource fleetState { for: Fleet, kind: state, use: primary }
  deployable d {
    platform: node
    contexts: [Fleet]
    dataSources: [fleetState]
    serves: FleetApi
    port: 4000
  }
}
language Domain { term Owner { plural: Owners } }
`;

async function lower(): Promise<LoomModel> {
  const doc = await parse(SRC, { validation: true });
  const errors = (doc.diagnostics ?? []).filter((d) => d.severity === 1);
  // The model must be CLEAN: a mistyped binding that the validator rejected
  // would never reach an emitter, and the audit's whole point is that this one
  // parses, validates and then misgenerates.
  expect(errors.map((d) => d.message)).toEqual([]);
  return lowerModel(doc.parseResult.value);
}

function serviceFrom(ir: LoomModel, name: string): DomainServiceIR {
  for (const sys of ir.systems)
    for (const sub of sys.subdomains)
      for (const ctx of sub.contexts) {
        const svc = ctx.domainServices?.find((s) => s.name === name);
        if (svc) return svc;
      }
  throw new Error(`domainService '${name}' not lowered`);
}

/** The type the operation's single `let` binds. */
function bindingType(svc: DomainServiceIR, opName: string): TypeIR | undefined {
  const op = svc.operations.find((o) => o.name === opName);
  if (!op) throw new Error(`operation '${opName}' not lowered`);
  const isLet = (s: StmtIR): s is LetStmt => s.kind === "let";
  const lets = op.body.filter(isLet);
  expect(lets).toHaveLength(1);
  return lets[0]!.type;
}

describe("domainService: the IR type of a let-bound repository read (F1)", () => {
  it.each([
    // op                  expected binding type
    ["keySingle", OWNER],
    ["keyOptional", { kind: "optional", inner: OWNER }],
    ["criterionByLabel", { kind: "optional", inner: OWNER }],
    ["builtinGetById", OWNER],
    // findById is the RETURN-ABSENT sibling of the throwing getById.  This row
    // pinned a bare OWNER — the defect, not the contract.
    ["builtinFindById", { kind: "optional", inner: OWNER }],
    ["builtinFindAll", { kind: "array", element: OWNER }],
    ["builtinAll", { kind: "array", element: OWNER }],
    ["criterionAll", { kind: "array", element: OWNER }],
    ["criterionOne", { kind: "optional", inner: OWNER }],
    ["retrievalRun", { kind: "array", element: OWNER }],
  ] as const)("%s binds the read's real type", async (opName, expected) => {
    const svc = serviceFrom(await lower(), "Roster");
    expect(bindingType(svc, opName)).toEqual(expected);
  });

  it("never falls back to the `string` default", async () => {
    // The regression guard proper.  `string` is `memberType`'s fallback, and it
    // is what EVERY one of these bound before the fix — so a future refactor
    // that reintroduces the fall-through fails here first, whatever it does to
    // any single member's rendering.
    const svc = serviceFrom(await lower(), "Roster");
    for (const op of svc.operations) {
      expect(bindingType(svc, op.name)).not.toEqual({ kind: "primitive", name: "string" });
    }
  });

  it("agrees with the workflow tier about the same read", async () => {
    // `lower-workflow.ts` lowers these same shapes on its own path (`repo-run` /
    // `repo-let`).  The two tiers reading one repository differently is the
    // drift this shared rule exists to prevent, so pin the agreement.
    const SRC_WF = SRC.replace(
      "    domainService Roster {",
      "    workflow Probe { create(t: string) { let f = Owners.getBy(tier: t) } }\n    domainService Roster {",
    );
    const doc = await parse(SRC_WF, { validation: true });
    const ir = lowerModel(doc.parseResult.value);
    const ctx = ir.systems[0]!.subdomains[0]!.contexts[0]!;
    const wf = ctx.workflows.find((w) => w.name === "Probe")!;
    const repoLet = wf.statements.find((x) => x.kind === "repo-let");
    const svc = serviceFrom(ir, "Roster");
    expect(repoLet && "returnType" in repoLet ? repoLet.returnType : undefined).toEqual(
      bindingType(svc, "keySingle"),
    );
  });
});
