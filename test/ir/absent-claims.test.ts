// The absent-claim rule (docs/target-language.md section 8): what a predicate
// asks of a claim the caller lacks is unknown, and a grant admits only on true.
//
// Two halves: the rewrite answers as three-valued logic does for every way a
// condition can be put together, and it reaches every predicate the corpus
// models hold.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { holds } from "../../src/conformance/eval.js";
import { claimAwareView } from "../../src/ir/plan/absent-claims.js";
import type { ExprIR, SystemIR } from "../../src/ir/types/loom-ir.js";
import { claimReadingOf } from "../../src/ir/util/caller-claims.js";
import { admitsOnlyOnTrue } from "../../src/ir/util/row-scope.js";
import { declarationExprSlots } from "../_helpers/expr-sites.js";
import { buildLoomModel } from "../_helpers/index.js";

const string = { kind: "primitive", name: "string" } as const;
const bool = { kind: "primitive", name: "bool" } as const;
const claim = (member: string): ExprIR =>
  ({
    kind: "member",
    receiver: { kind: "ref", name: "currentUser", refKind: "current-user" },
    member,
    receiverType: { kind: "entity", name: "User" },
    memberType: member === "desk" ? { kind: "optional", inner: string } : string,
  }) as ExprIR;
const text = (value: string): ExprIR => ({ kind: "literal", lit: "string", value });
const nothing: ExprIR = { kind: "literal", lit: "null", value: "null" };
const yes: ExprIR = { kind: "literal", lit: "bool", value: "true" };
const no: ExprIR = { kind: "literal", lit: "bool", value: "false" };
const bin = (op: string, left: ExprIR, right: ExprIR): ExprIR =>
  ({
    kind: "binary",
    op,
    left,
    right,
    leftType: string,
    rightType: string,
    resultType: bool,
  }) as ExprIR;
const not = (operand: ExprIR): ExprIR => ({ kind: "unary", op: "!", operand });
const paren = (inner: ExprIR): ExprIR => ({ kind: "paren", inner });
const choice = (cond: ExprIR, then: ExprIR, otherwise: ExprIR): ExprIR => ({
  kind: "ternary",
  cond,
  then,
  otherwise,
});

const sys = {
  user: {
    fields: [
      { name: "id", type: string, optional: false },
      { name: "role", type: string, optional: false },
      { name: "desk", type: { kind: "optional", inner: string }, optional: true },
    ],
  },
  roles: [
    { name: "clerk", grants: [] },
    { name: "manager", grants: [] },
  ],
} as unknown as SystemIR;
const reading = claimReadingOf(sys)!;

const callers = ["una", "sue"].flatMap((id) =>
  [null, "north", "south"].flatMap((desk) =>
    ["clerk", "manager", "stranger"].map((role) => ({ id, desk, role })),
  ),
);
type Caller = (typeof callers)[number];

/** Three-valued truth: `undefined` is unknown. */
function kleene(e: ExprIR, who: Caller): boolean | undefined {
  switch (e.kind) {
    case "paren":
      return kleene(e.inner, who);
    case "unary": {
      const v = kleene(e.operand, who);
      return v === undefined ? undefined : !v;
    }
    case "ternary": {
      const c = kleene(e.cond, who);
      return c === undefined ? undefined : kleene(c ? e.then : e.otherwise, who);
    }
    case "literal":
      return e.value === "true";
    case "binary": {
      if (e.op === "&&" || e.op === "||") {
        const [l, r] = [kleene(e.left, who), kleene(e.right, who)];
        const decides = e.op === "||";
        if (l === decides || r === decides) return decides;
        return l === undefined || r === undefined ? undefined : !decides;
      }
      const read = (x: ExprIR): string | null | undefined => {
        if (x.kind === "literal") return x.lit === "null" ? null : (x.value as string);
        const name = (x as { member: keyof Caller }).member;
        const value = who[name];
        return value === null || value === "stranger" ? undefined : value;
      };
      const [l, r] = [read(e.left), read(e.right)];
      if (l === null || r === null) {
        const absent = (l ?? undefined) === (r ?? undefined);
        return e.op === "==" ? absent : !absent;
      }
      if (l === undefined || r === undefined) return undefined;
      return e.op === "==" ? l === r : e.op === "!=" ? l !== r : l < r;
    }
    default:
      throw new Error(e.kind);
  }
}

const atoms: ExprIR[] = [
  bin("==", claim("desk"), text("north")),
  bin("!=", claim("desk"), text("north")),
  bin("<", claim("desk"), text("o")),
  bin("==", claim("desk"), nothing),
  bin("!=", nothing, claim("desk")),
  bin("==", claim("role"), text("clerk")),
  bin("!=", text("clerk"), claim("role")),
  bin("!=", claim("id"), text("una")),
  bin("!=", claim("desk"), claim("id")),
  yes,
];
const combine = (xs: readonly ExprIR[], ys: readonly ExprIR[]): ExprIR[] =>
  xs.flatMap((x) =>
    ys.flatMap((y) => [
      bin("&&", x, y),
      bin("||", x, y),
      not(paren(bin("&&", x, y))),
      not(paren(bin("||", x, y))),
      choice(x, y, no),
      choice(x, not(y), y),
      not(paren(choice(x, y, yes))),
    ]),
  );

describe("what a predicate admits", () => {
  const two = combine(atoms, atoms);
  const three = combine(
    two.filter((_, i) => i % 5 === 0),
    atoms,
  );

  it("is what is definitely true in three-valued logic", () => {
    const wrong: string[] = [];
    let unknown = 0;
    for (const e of [...atoms, ...atoms.map(not), ...two, ...three]) {
      const rewritten = admitsOnlyOnTrue(e, reading);
      for (const who of callers) {
        const truth = kleene(e, who);
        if (truth === undefined) unknown++;
        if (holds(rewritten, { user: who }) !== (truth === true)) {
          wrong.push(`${JSON.stringify(who)}: ${JSON.stringify(e)}`);
        }
      }
    }
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(unknown).toBeGreaterThan(1000);
  });

  it("follows a `match`, whose first true arm answers", () => {
    const arms = [
      { cond: atoms[0]!, value: no },
      { cond: atoms[5]!, value: atoms[1]! },
    ];
    const matched = {
      kind: "match",
      arms,
      variantArms: [],
      otherwise: atoms[6]!,
    } as unknown as ExprIR;
    const asChoice = choice(arms[0]!.cond, no, choice(arms[1]!.cond, arms[1]!.value, atoms[6]!));
    const rewritten = admitsOnlyOnTrue(matched, reading);
    for (const who of callers) {
      expect(holds(rewritten, { user: who }), JSON.stringify(who)).toBe(
        kleene(asChoice, who) === true,
      );
    }
  });

  it("asks a row's subquery only for the rows that definitely match", () => {
    const row = (member: string): ExprIR =>
      ({
        kind: "member",
        receiver: { kind: "ref", name: "m", refKind: "row" },
        member,
        receiverType: { kind: "entity", name: "Member" },
        memberType: string,
      }) as ExprIR;
    const exists = {
      kind: "exists",
      aggregate: "Member",
      binding: "m",
      where: bin("!=", row("desk"), claim("desk")),
    } as unknown as ExprIR;
    const rowsOf = () => [{ desk: "east" }];
    const none = { id: "una", desk: null, role: "clerk" };
    const south = { id: "sue", desk: "south", role: "clerk" };
    for (const e of [exists, not(exists)]) {
      const admits = (user: Caller) => holds(admitsOnlyOnTrue(e, reading), { user, rowsOf });
      expect(admits(none)).toBe(false);
      expect(admits(south)).toBe(e === exists);
    }
  });

  it("is left as written where no absent claim could make it true", () => {
    for (const e of [
      bin("==", claim("desk"), text("north")),
      bin("!=", claim("desk"), nothing),
      bin("!=", claim("id"), text("una")),
      bin("&&", bin("!=", claim("desk"), nothing), bin("!=", claim("desk"), text("north"))),
    ]) {
      expect(admitsOnlyOnTrue(e, reading)).toBe(e);
    }
  });
});

describe("a compare with the caller's tenant", () => {
  const org = { kind: "id", targetName: "Org", valueType: "guid" } as const;
  const maybe = { kind: "optional", inner: org } as const;
  const tenant = { ...claim("operatingTenant"), memberType: org } as ExprIR;
  const read = (name: string): ExprIR => ({ kind: "ref", name, refKind: "param" }) as ExprIR;
  const local = (name: string): ExprIR => ({ kind: "ref", name, refKind: "let" }) as ExprIR;
  const compare = (op: string, left: ExprIR, right: ExprIR, leftType: unknown = maybe): ExprIR =>
    ({ ...bin(op, left, right), leftType, rightType: org }) as ExprIR;
  /** `e` as a body of a system with a tenancy holds it, after `let mine = currentTenant`. */
  const inBody = (e: ExprIR): ExprIR => {
    const body = [
      { kind: "let", name: "mine", expr: tenant },
      { kind: "assign", value: e },
    ];
    const tenanted = {
      tenancy: { registryName: "Org", registryContext: "C", claimField: "tenantId" },
      subdomains: [
        { contexts: [{ name: "C", aggregates: [], valueObjects: [], workflows: [{ body }] }] },
      ],
      uis: [],
    } as unknown as SystemIR;
    const view = claimAwareView(tenanted) as unknown as {
      subdomains: { contexts: { workflows: { body: { value: ExprIR }[] }[] }[] }[];
    };
    return view.subdomains[0]!.contexts[0]!.workflows[0]!.body[1]!.value;
  };
  /** The evaluator has no locals: `mine` reads as what it was bound to. */
  const theLocal = (_key: string, v: unknown): unknown =>
    (v as { refKind?: string } | null)?.refKind === "let" ? tenant : v;
  const answer = (e: ExprIR, row: string | null, mine: string | null): unknown =>
    holds(
      JSON.parse(JSON.stringify(inBody(e)), theLocal) as ExprIR,
      {
        user: { operatingTenant: mine },
        params: { row, given: mine },
      } as unknown as Parameters<typeof holds>[1],
    );

  it.each([
    ["currentTenant", tenant],
    ["a local bound to it", local("mine")],
    ["an argument", read("given")],
  ])("is false without a tenant, and its opposite true: %s", (_name, mine) => {
    for (const [row, caller] of [
      [null, null],
      ["a", null],
      [null, "a"],
      ["b", "a"],
    ] as const) {
      expect(answer(compare("==", read("row"), mine), row, caller)).toBe(false);
      expect(answer(compare("!=", read("row"), mine), row, caller)).toBe(true);
    }
    expect(answer(compare("==", read("row"), mine), "a", "a")).toBe(true);
    expect(answer(compare("!=", read("row"), mine), "a", "a")).toBe(false);
  });

  it("is written once where a condition beside it asks already", () => {
    const asked = bin("&&", bin("!=", tenant, nothing), compare("==", read("row"), tenant));
    expect(inBody(asked)).toBe(asked);
  });
});

const CORPUS = path.join(__dirname, "../fixtures/corpus");

/** Where a claim read is a value or a filter and not a grant.  The keys are
 *  the last steps of the path to the expression. */
const NOT_A_GRANT: Readonly<Record<string, string>> = {
  default: "a field's default value",
  key: "what a rate limit counts by",
  value: "a value a statement writes or sends",
  returnValue: "the answer of a handler",
  retrievalArgs: "an argument of a read",
  "precondition:expr": "a rule of the domain, answered 422",
  "let:expr": "the same, in an operation",
  "expr-let:expr": "the value of a local; the predicate that reads the local is a grant",
  "selects.expr": "a value a read shows",
};

/** Slots the scan must have seen rewritten, so that it cannot pass by reading
 *  nothing. */
const GRANTS = [
  "aggregates.contextFilters",
  "fields.maskUnless",
  "finds.requires",
  "instanceReadGate",
  "policyReadGates.gate",
  "policyReadLevels.when",
  "policyWriteGates.gate",
  "query.requires",
  "rowMasks.seenWhen",
  "requires:expr",
  "writeScopeFilter",
];

/** The slots of the IR that decide what a caller gets, each with a declaration that
 *  holds `e` there as the enriched IR does.  The view must have rewritten `e`. */
const PREDICATE_SLOTS: Readonly<Record<string, (e: ExprIR) => object>> = {
  "AggregateIR.contextFilters": (e) => ({ contextFilters: [e] }),
  "AggregateIR.tenancyFloor": (e) => ({ tenancyFloor: e }),
  "AggregateIR.writeScopeFilter": (e) => ({ writeScopeFilter: e }),
  "CriterionIR.body": (e) => ({ name: "Mine", params: [], targetType: string, body: e }),
  "FieldIR.maskUnless": (e) => ({ name: "pay", maskUnless: e }),
  "FindIR.filter": (e) => ({ name: "all", filter: e }),
  "FindIR.requires": (e) => ({ name: "all", requires: e }),
  "OperationIR.when": (e) => ({ name: "close", when: e }),
  "PageIR.requires": (e) => ({ name: "Home", requires: e }),
  "PolicyReadGateIR.gate": (e) => ({ aggregate: "Note", gate: e }),
  "PolicyReadLevelIR.when": (e) => ({ aggregate: "Note", level: "own", when: e }),
  "PolicyReadLevelIR.where": (e) => ({ aggregate: "Note", level: "own", where: e }),
  "PolicyRowRuleIR.where": (e) => ({ aggregate: "Note", access: "read", where: e }),
  "PolicyShareGateIR.when": (e) => ({ aggregate: "Note", when: e }),
  "PolicyWriteGateIR.gate": (e) => ({ aggregate: "Note", gate: e }),
  "PolicyWriteLevelIR.when": (e) => ({ aggregate: "Note", level: "own", when: e }),
  "PolicyWriteLevelIR.where": (e) => ({ aggregate: "Note", level: "own", where: e }),
  "ProjectionQueryIR.filter": (e) => ({ query: { filter: e } }),
  "ProjectionQueryIR.requires": (e) => ({ query: { requires: e } }),
  "ProjectionQueryIR.rowMasks.seenWhen": (e) => ({
    query: { rowMasks: [{ field: "pay", seenWhen: e }] },
  }),
  "RetrievalIR.where": (e) => ({ name: "Mine", where: e }),
  "RowScopeSplit.read.floor": (e) => ({ rowScopeSplit: { read: { floor: e, reach: yes } } }),
  "RowScopeSplit.read.reach": (e) => ({ rowScopeSplit: { read: { floor: yes, reach: e } } }),
  "RowScopeSplit.write": (e) => ({ rowScopeSplit: { write: e } }),
  "WireField.maskUnless": (e) => ({ name: "pay", maskUnless: e }),
  "WorkflowIR.instanceReadGate": (e) => ({ name: "Filing", instanceReadGate: e }),
};

const VALUE = "a value a body computes, stores, sends or shows";
const REIFIED = "the arguments of a criterion the slot beside it holds inlined";
const RULE = "a rule of the domain, which refuses a write whoever sends it";
const OBSERVED = "decides whether an observer runs, not what a caller gets";
const MIGRATION = "a migration step, which runs for no caller";
const ALIAS = "a part of an expression another slot holds";

/** Every other slot that holds an expression, with what it is instead. */
const NO_PREDICATE: Readonly<Record<string, string>> = {
  "AggregateIR.contextFilterRefs.args": REIFIED,
  "BackfillIntentIR.value": MIGRATION,
  "CallTarget.on": ALIAS,
  "CommandHandlerIR.returnValue": VALUE,
  "ComponentIR.body": VALUE,
  "ContextStampAssignmentIR.value": VALUE,
  "CreateIR.correlation": VALUE,
  "CreateIR.returnValue": VALUE,
  "DerivedIR.expr": VALUE,
  "ExistsReadIR.args": ALIAS,
  "FieldIR.default": VALUE,
  "FindIR.criterionRef.args": REIFIED,
  "FrameIR.markup": VALUE,
  "FunctionBodyIR.expr": VALUE,
  "InvariantIR.expr": RULE,
  "InvariantIR.guard": RULE,
  "MenuMetaIR.entries.value": VALUE,
  "ObserverIR.guard": OBSERVED,
  "OnIR.correlation": VALUE,
  "PageIR.body": VALUE,
  "PageIR.title": VALUE,
  "ParamIR.default": VALUE,
  "PartTargetIR.ref": VALUE,
  "ProjectionAggregateIR.arg": VALUE,
  "ProjectionFillIntentIR.fill.filter": MIGRATION,
  "ProjectionFillIntentIR.fill.selects.value": MIGRATION,
  "ProjectionJoinIR.idRef": VALUE,
  "ProjectionOnIR.correlation": VALUE,
  "ProjectionQueryIR.criterionRef.args": REIFIED,
  "ProjectionQueryIR.groupBy": VALUE,
  "ProjectionQueryIR.selects.expr": VALUE,
  "QueryHandlerIR.returnValue": VALUE,
  "RateLimitIR.key": VALUE,
  "ReadObserverIR.guard": OBSERVED,
  "RetrievalIR.criterionRef.args": REIFIED,
  "SavePreconditionIR.predicate": RULE,
  "SeedRowIR.fields.value": VALUE,
  "StateFieldIR.init": VALUE,
  "SubframeIR.markup": VALUE,
  "TestStmtIR.expr": VALUE,
  "UiNotificationIR.toasts": VALUE,
  "UiReadModelListenerIR.toasts": VALUE,
};

describe("the slots of the IR", () => {
  it("are each a predicate the rule reaches, or named as something else", () => {
    // A slot added to the IR types fails here until it is put in one of the two lists.
    expect([...Object.keys(PREDICATE_SLOTS), ...Object.keys(NO_PREDICATE)].sort()).toEqual(
      declarationExprSlots(),
    );
  });

  it.each(Object.entries(PREDICATE_SLOTS))("has the rule in %s", (_slot, holding) => {
    const asked = bin("!=", claim("desk"), text("north"));
    const held = { ...sys, subdomains: [{ contexts: [holding(asked)] }], uis: [] };
    const view = claimAwareView(held as unknown as SystemIR);
    const want = {
      ...held,
      subdomains: [{ contexts: [holding(admitsOnlyOnTrue(asked, reading))] }],
    };
    expect(admitsOnlyOnTrue(asked, reading)).not.toBe(asked);
    expect(view).toEqual(want);
  });
});

describe("the emitted view", () => {
  it("has the rule in every predicate of the corpus", async () => {
    const missed = new Set<string>();
    const rewritten = new Set<string>();
    for (const file of fs.readdirSync(CORPUS).filter((f) => f.endsWith(".ddd"))) {
      const source = fs.readFileSync(path.join(CORPUS, file), "utf8");
      if (!source.includes("currentUser")) continue;
      const loom = await buildLoomModel(source.replaceAll("__PLATFORM__", "node")).catch(
        () => undefined,
      );
      for (const declared of loom?.systems ?? []) {
        if (!declared.user) continue;
        // Every claim may be absent here, so each predicate over one counts.
        const lacking = {
          ...declared,
          roles: undefined,
          user: {
            ...declared.user,
            fields: declared.user.fields.map((f) => ({ ...f, optional: true })),
          },
        } as unknown as SystemIR;
        const all = claimReadingOf(lacking)!;
        const slots = (sys: SystemIR, hit: (slot: string) => void): void => {
          const seen = new Set<object>();
          const visit = (node: object, at: readonly string[]): void => {
            if (seen.has(node)) return;
            seen.add(node);
            const kind = (node as { kind?: unknown }).kind;
            for (const [key, value] of Object.entries(node)) {
              if (key === "origin" || typeof value !== "object" || value === null) continue;
              const step = typeof kind === "string" ? `${kind}:${key}` : key;
              const here = Array.isArray(node) ? at : [...at.slice(-1), step];
              if (typeof value.kind !== "string") visit(value, here);
              else if (admits(value, all) !== value) hit(here.join("."));
              else if (!EXPRESSION.has(value.kind)) visit(value, here);
            }
          };
          visit({ subdomains: sys.subdomains, uis: sys.uis }, []);
        };
        slots(lacking, (s) => rewritten.add(s));
        slots(claimAwareView(lacking), (s) => {
          if (!Object.keys(NOT_A_GRANT).some((k) => s.endsWith(k))) missed.add(`${file}: ${s}`);
        });
      }
    }
    expect([...missed].sort()).toEqual([]);
    const reached = [...rewritten];
    expect(GRANTS.filter((g) => !reached.some((s) => s.endsWith(g)))).toEqual([]);
  }, 600_000);

  it("is the system itself when every caller has every claim", () => {
    const full = { subdomains: [], uis: [], user: { fields: [] } } as unknown as SystemIR;
    expect(claimReadingOf(full)).toBeUndefined();
    expect(claimAwareView(full)).toBe(full);
  });
});

const EXPRESSION = new Set([
  "binary",
  "unary",
  "paren",
  "ternary",
  "member",
  "method-call",
  "exists",
  "literal",
  "ref",
  "coalesce",
  "call",
]);

function admits(e: ExprIR, reading: NonNullable<ReturnType<typeof claimReadingOf>>): ExprIR {
  return EXPRESSION.has(e.kind) || e.kind === "match" ? admitsOnlyOnTrue(e, reading) : e;
}
