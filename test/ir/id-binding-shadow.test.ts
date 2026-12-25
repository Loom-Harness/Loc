import { describe, expect, it } from "vitest";
import { generateSystemFiles, generateSystemFilesOnBackends } from "../_helpers/index.js";
import { buildLoomModel } from "../_helpers/ir.js";

// ---------------------------------------------------------------------------
// F-025 — a binding named `id` must SHADOW the implicit aggregate identity.
//
// `id` is the one magic identifier the GRAMMAR resolves rather than the
// lowerer: `IdRef: {infer IdRef} 'id';` sits in `PrimaryExpr` before `NameRef`,
// so a bare `id` in expression position is never a `NameRef` and never reaches
// `resolveNameRef`.  `Parameter.name` meanwhile admits `id` through
// `LooseName`, so `create(id: WorkOrder id)` declares a binding whose every USE
// the parser has already decided means `this.id`.
//
// The result validated `0 error(s), 0 warning(s)` and emitted, on every backend,
// an implicit-receiver access inside a module-level function that has no
// receiver:
//
//     const wo = await workOrders.getById(this._id);   // hono — does not compile
//     wo = await work_orders.get_by_id(self._id)       // python — ruff F821
//
// Two legs, deliberately:
//
//   1. THE IR INVARIANT (`refKind`).  Loom IR is fully resolved and backends
//      never re-resolve, so the wrong `refKind` at lowering IS the whole defect.
//      Asserting it here catches the class for every backend at once, including
//      ones that do not exist yet.
//
//   2. THE EMITTED SCOPE.  The same shape the frontend `emitted-unbound-
//      identifiers` gate takes, applied to the backends that execute domain
//      logic: a workflow body is a module-level function, so `this` / `self` in
//      it names nothing.  This is what a reader of the bug report sees, and it
//      is what fails if a FUTURE backend renders the `id` marker somewhere the
//      `refKind` assertion cannot reach.
//
// SCOPE — `id` is the ONLY colliding name, and the grammar is why.  The other
// magic identifiers in expression position are `this` (`ThisRef`), `now()`
// (`NowExpr` — needs the parens, so a bare `now` is an ordinary `NameRef`),
// `currentUser` and the ambient resource handles.  Of those, only `currentUser`
// and a resource name are spellable as a parameter name, and both DO reach
// `resolveNameRef`, where their precedence over locals is an explicit,
// documented decision ("always wins over locals so a let-binding can't shadow
// it") rather than a parser accident.  A parameter named after a DECLARED
// aggregate member already shadows correctly, because `resolveNameRef` consults
// `env.locals` before the owner's members — pinned below so it stays that way.
// ---------------------------------------------------------------------------

/** Every object reachable from a value, flattened — deliberately structural
 *  (`Object.values` recursion) rather than a hand-rolled `ExprIR.kind` switch,
 *  which `ir-walk-census` exists to forbid and which would go blind the moment
 *  the IR grows a kind. */
function everyNode(value: unknown, out: Record<string, unknown>[] = []) {
  if (Array.isArray(value)) {
    for (const v of value) everyNode(v, out);
    return out;
  }
  if (value && typeof value === "object") {
    out.push(value as Record<string, unknown>);
    for (const v of Object.values(value)) everyNode(v, out);
  }
  return out;
}

/** The implicit-identity EXPRESSION marker, `{kind:"id"}`.  Distinguished from
 *  the id TYPE (`{kind:"id", targetName}`) — a parameter declared
 *  `id: WorkOrder id` legitimately carries the latter, and a filter that
 *  conflated them would report the fix as still broken. */
const identityMarkers = (nodes: Record<string, unknown>[]) =>
  nodes.filter((n) => n.kind === "id" && !("targetName" in n));

const refKindsNamed = (nodes: Record<string, unknown>[], name: string) =>
  nodes.filter((n) => n.kind === "ref" && n.name === name).map((n) => n.refKind);

describe("a binding named `id` shadows the implicit aggregate identity (F-025)", () => {
  it("a workflow `create` parameter named `id` lowers to a param ref, not the identity marker", async () => {
    const model = await buildLoomModel(`
context Work {
  aggregate WorkOrder {
    title: string
    done: bool
    operation close() { done := true }
  }
  command CloseWorkOrder { id: WorkOrder id }
  commandHandler CloseWorkOrder(cmd: CloseWorkOrder) {
    let o = WorkOrder.get(cmd.id)
    o.close()
  }

  workflow closeOrder {
    create(id: WorkOrder id) {
      send CloseWorkOrder { id: id }
    }
  }
}

language Domain { term WorkOrder { plural: WorkOrders } }
`);
    const wf = model.contexts
      .flatMap((c) => c.workflows ?? [])
      .find((w) => w.name === "closeOrder");
    const nodes = everyNode(wf?.statements ?? []);

    // The defect: the argument lowered to the implicit-identity marker, which
    // every backend renders as `this._id` / `self._id` — inside a module-level
    // function with no receiver.
    expect(identityMarkers(nodes)).toEqual([]);
    // What it must be instead.
    expect(refKindsNamed(nodes, "id")).toEqual(["param"]);
  });

  it("an aggregate operation parameter named `id` shadows the aggregate's own id", async () => {
    const model = await buildLoomModel(`
context Work {
  aggregate WorkOrder {
    title: string
    trace: string
    operation record(id: string) { trace := id }
  }
}

language Domain { term WorkOrder { plural: WorkOrders } }
`);
    const agg = model.contexts.flatMap((c) => c.aggregates).find((a) => a.name === "WorkOrder");
    const op = agg?.operations.find((o) => o.name === "record");
    const nodes = everyNode(op?.statements ?? []);
    expect(nodes.length).toBeGreaterThan(0);
    expect(identityMarkers(nodes)).toEqual([]);
    expect(refKindsNamed(nodes, "id")).toEqual(["param"]);
  });

  it("with NOTHING bound, `id` keeps its magic meaning inside an aggregate", async () => {
    const model = await buildLoomModel(`
context Work {
  aggregate WorkOrder {
    title: string
    trace: string
    operation mark() { trace := string(id) }
  }
}

language Domain { term WorkOrder { plural: WorkOrders } }
`);
    const agg = model.contexts.flatMap((c) => c.aggregates).find((a) => a.name === "WorkOrder");
    const op = agg?.operations.find((o) => o.name === "mark");
    // The fix SHADOWS the marker, it does not remove it: an aggregate body that
    // binds nothing named `id` still means `this.id`.
    expect(identityMarkers(everyNode(op?.statements ?? []))).toHaveLength(1);
  });

  it("a parameter named after a declared member shadows it too (the same rule, already held)", async () => {
    const model = await buildLoomModel(`
context Work {
  aggregate WorkOrder {
    title: string
    trace: string
    operation retitle(title: string) { trace := title }
  }
}

language Domain { term WorkOrder { plural: WorkOrders } }
`);
    const agg = model.contexts.flatMap((c) => c.aggregates).find((a) => a.name === "WorkOrder");
    const op = agg?.operations.find((o) => o.name === "retitle");
    expect(refKindsNamed(everyNode(op?.statements ?? []), "title")).toEqual(["param"]);
  });

  it("an `apply` handler's event parameter named `id` shadows it in the TYPE CHECKER too", async () => {
    // `Parameter.name` is not the only `LooseName` binder: the three inline
    // event-handler params — `Apply.param`, `OnDecl.param`, `ProjectionOn.param`
    // — admit the keyword as well, and all three bind through the same
    // `withLocal(…, "param", …)` the fix reads.
    //
    // This is also the one leg that reaches the PHASE-④ half of the fix
    // (`typeOfExpr`'s `isIdRef` arm in `src/language/type-system.ts`) on its
    // own: `id.label` is a member access on the binding, so what the checker
    // types `id` as decides whether the model validates at all.  Without it the
    // checker types `id` as the enclosing aggregate's identity and
    // `buildLoomModel` throws `'label' is not a member of 'WorkOrder'` — the
    // parse never gets far enough to assert on the IR.
    const model = await buildLoomModel(`
context Work {
  event Closed { label: string }
  aggregate WorkOrder persistedAs: eventLog {
    title: string
    trace: string
    operation close() { emit Closed { label: "x" } }
    apply(id: Closed) { trace := id.label }
  }
}

language Domain { term WorkOrder { plural: WorkOrders } }
`);
    const agg = model.contexts.flatMap((c) => c.aggregates).find((a) => a.name === "WorkOrder");
    const nodes = everyNode(agg?.appliers ?? []);
    expect(nodes.length).toBeGreaterThan(0);
    expect(identityMarkers(nodes)).toEqual([]);
  });

  it("a criterion whose predicate names its `id` parameter still emits", async () => {
    // The HARDEST manifestation of the same root cause, and the reason the fix
    // belongs at the one lowering site rather than in the workflow lowerer: a
    // `where` clause is validated against the declared query vocabulary, and the
    // implicit-identity marker is not in it.  Under the seeded defect this is
    // not a wrong string in the output — Hono's `buildFindWhereClause` throws
    // `QueryEmissionRefusal` / `loom.query-emission-invalid` and codegen dies,
    // on a model `ddd parse` reports as `0 error(s), 0 warning(s)`.
    const files = await generateSystemFiles(`
system FindShadow {
  subdomain Ops {
    context Work has handlers {
      aggregate WorkOrder is optimisticallyConcurrent {
        title: string
        done: bool
      }
      criterion WorkOrdersByTrace(id: string) of WorkOrder = this.title == id
      query ListByTrace { t: string }
      queryHandler ListByTrace(q: ListByTrace): WorkOrder[] {
        let r = WorkOrder.all(WorkOrdersByTrace(q.t))
        return r
      }
    }
  }
  storage pg { type: postgres }
  resource workState { for: Work, kind: state, use: pg }
  api WorkApi has routes(of: Ops)
  deployable honoApi { platform: node contexts: [Work] dataSources: [workState] serves: WorkApi port: 3000 }
}

language Domain { term WorkOrder { plural: WorkOrders } }
`);
    const repo = files.get("hono_api/work/workOrder.repository.ts");
    expect(repo).toBeDefined();
    // The predicate compares the DECLARED column to the parameter…
    expect(repo).toContain("schema.workOrders.title, id)");
    // …not the aggregate's own identity.
    expect(repo).not.toMatch(/async byTrace[\s\S]*?this\._id/);
  });
});

// ---------------------------------------------------------------------------
// Leg 2 — the emitted code, on every backend that executes domain logic.
// ---------------------------------------------------------------------------

const FIVE_BACKENDS = `
system IdShadow {
  subdomain Ops {
    context Work has handlers {
      aggregate WorkOrder is optimisticallyConcurrent {
        title: string
        done: bool
        operation close() { done := true }
      }
      workflow closeOrder {
        create(id: WorkOrder id) {
          send CloseWorkOrder { id: id }
        }
      }
    }
  }
  storage pg { type: postgres }
  resource workState { for: Work, kind: state, use: pg }
  api WorkApi has routes(of: Ops)
  deployable honoApi    { platform: node   contexts: [Work] dataSources: [workState] serves: WorkApi port: 3000 }
}

language Domain { term WorkOrder { plural: WorkOrders } }
`;

/** How each backend spells an implicit-receiver access — the rendering of the
 *  `{kind:"id"}` marker.  Every backend's `id` leaf is `<thisName>.<idAccessor>`
 *  with a `this._id` / `self._id` special case (see each `render-expr.ts`), and
 *  `thisName` is the receiver the emitter assumes: `this` (TS/.NET/Java),
 *  `self` (Python), `record` (Phoenix).  A workflow body is a module-level
 *  function / static handler, so NONE of those are bound in it.
 *
 *  The Phoenix spelling is why this is a pattern over receivers rather than a
 *  list of literals: under the seeded defect Phoenix emits
 *  `Work.get_work_order(record.id)`, which an earlier draft of this regex —
 *  `this._id|self._id|this.Id` — read as clean. */
const UNBOUND_RECEIVER = /this\._id|self\._id|\b(?:this|self|record)\.(?:_?id|_?Id)\b/;

/** One entry per backend the one deployable of `FIVE_BACKENDS` is generated
 *  on: the emitted directory prefix (`serviceSlug` of that variant's deployable name)
 *  and how THAT backend renders the one
 *  statement under test — `let wo = WorkOrder.get(id)`.
 *
 *  Spelled per backend rather than as one loose pattern because the two loose
 *  attempts each went blind on a different backend.  Matching `getById(` /
 *  `get_by_id(` never reached Phoenix, which renders the read as a context
 *  function.  Widening to every file with "workflow" in its path instead swept
 *  in the Phoenix controller's serializer — `"id" => record.id` over a bound
 *  `record` parameter — and reported the FIXED tree as broken.  The coverage
 *  assertion below is what turns a third such omission into a failure. */
const BACKENDS: readonly { dir: string; read: RegExp }[] = [
  { dir: "hono_api/", read: /workOrders\.getById\(/ },
  { dir: "dotnet_api/", read: /_?workOrders\.GetByIdAsync\(/i },
  { dir: "java_api/", read: /workOrderRepository\.getById\(/ },
  { dir: "py_api/", read: /work_orders\.get_by_id\(/ },
  { dir: "phoenix_api/", read: /Work\.get_work_order\(/ },
];

describe("the emitted workflow binds the `id` parameter on every backend (F-025)", () => {
  it("no backend renders an implicit receiver where the parameter was meant", async () => {
    const files = await generateSystemFilesOnBackends(FIVE_BACKENDS, "honoApi", {
      node: "honoApi",
      dotnet: "dotnetApi",
      java: "javaApi",
      python: "pyApi",
      elixir: "phoenixApi",
    });

    const offenders: string[] = [];
    const covered = new Set<string>();
    for (const [path, content] of files) {
      const backend = BACKENDS.find((b) => path.startsWith(b.dir));
      if (!backend) continue;
      for (const line of content.split("\n")) {
        if (!backend.read.test(line)) continue;
        covered.add(backend.dir);
        if (UNBOUND_RECEIVER.test(line)) offenders.push(`${path}: ${line.trim()}`);
      }
    }

    // The gate must actually REACH every backend's lowered read — a leg that
    // inspected four of five would pass on a fifth it never looked at
    // (experience_gathered.md §59/§63).
    expect([...covered].sort()).toEqual(BACKENDS.map((b) => b.dir).sort());
    expect(offenders).toEqual([]);
  });
});
