// A seeded generator of RANDOM VALID `.ddd` models (M-T9.22, slice 1).
//
// Every other gate in this repo drives the pipeline with a FIXED fixture set —
// the corpus, the examples, the behavioral systems.  Those prove the compiler
// handles the models someone wrote; they say nothing about the input SPACE
// around them.  This generator is the inverse: it emits valid models the
// pipeline has never seen and asserts the invariant that must hold for all of
// them — a crash on VALID input is always a bug, either a missing validator
// gate or an emitter hole.
//
// Deterministic by construction: a seeded PRNG (no `Math.random`), so a failure
// reproduces from its seed alone and CI never flakes.  The consumer prints the
// seed and the generated source on failure, which is the repro fixture.
//
// The generator is deliberately CONSERVATIVE about validity — it only emits
// type-correct assignments, references that resolve, and criterion reads over
// filterable types.  That matters more than breadth: an INVALID model proves nothing about
// behaviour on valid input, and a generator that emits them turns the gate into
// noise.  Both times this generator produced an invalid model while it was being
// written (a string literal assigned to a `money` field; `literalFor` returning
// `undefined` for an `X id` type), the consumer reported it as loudly as a real
// defect — which is the property that keeps the harness honest as it grows.
//
// Growing it is the point: each new shape is a new region of the input space.
// Today it covers scalar + enum + `X id` fields, optional fields, `derived`,
// `invariant`, containments with their part entity, `crud` vs a hand-written
// `create`, guarded operations, and criterion reads.
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
const int = (r: () => number, lo: number, hi: number): number =>
  lo + Math.floor(r() * (hi - lo + 1));
const shuffled = <T>(r: () => number, xs: readonly T[]): T[] => {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
};

const SCALARS = ["string", "int", "bool", "decimal", "money", "datetime"];
// MULTI-WORD names are load-bearing, not variety.  Every name here used to be
// one word, which made a whole family of defects unreachable BY CONSTRUCTION:
// for a single-word name `lowerFirst(plural(n))` and `snake(plural(n))` are the
// SAME string, so any emitter that disagrees about which spelling it uses
// happens to agree.  `WorkOrder` separates them (`workOrders` vs
// `work_orders`), and likewise crosses `pascal` vs `snake` and the `<name>Id`
// boundary — the seam an e2e slug resolver, a route path and a column name all
// derive from independently.
const NAMES = [
  "Order",
  "Invoice",
  "Ticket",
  "Account",
  "Shipment",
  "Widget",
  "Parcel",
  "Claim",
  "WorkOrder",
  "LineItem",
  "PurchaseOrder",
];
// `amount` is here ON PURPOSE, beside the value object `Amount` in VO_NAMES
// below.  The dotnet backend used to refuse that pair
// (`loom.dotnet-name-collision`), and the deep leg's seeds 45/70/115 all shrank
// to it — but the refusal was an over-fire: the emitted aggregate class names a
// value object only in TYPE position (`public Amount Price`, `new Amount(…)`),
// where member lookup never runs, so the member hides nothing (M-T6.69, corpus
// fixture `member-named-like-vo`).  What the gate still refuses is a member
// named after an AGGREGATE (its own class / parts / id classes are referenced
// in EXPRESSION position); `assertNoTypeNameCollisions` keeps FIELDS disjoint
// from NAMES so a future addition cannot reintroduce that.
const FIELDS = [
  "code",
  "label",
  "amount",
  "charge",
  "quantity",
  "active",
  "note",
  "total",
  "openedAt",
];

/** A literal of the given declared type — the generator only ever emits
 *  type-correct assignments, because an INVALID model proves nothing about the
 *  pipeline's behaviour on valid input. */
const literalFor = (t: string): string | undefined =>
  ({
    string: '"x"',
    int: "1",
    bool: "true",
    decimal: "1.5",
    money: 'money("1.00")',
    datetime: "now()",
    Status: "Status.Closed",
  })[t as keyof Record<string, string>];

/** Types whose `==` comparison is safe in a find's where-clause. */
const FILTERABLE = new Set(["string", "int", "bool", "Status"]);

/** The slice-1 shape: one context of aggregates + repositories, no UI, no
 *  value objects, no workflows.  Kept BYTE-IDENTICAL — `pipeline-fuzz.test.ts`
 *  runs 250 fixed seeds through it in the fast suite, so any drift here silently
 *  moves that gate's whole corpus.  Growth goes in the `deep` arm below. */
function genShallowModel(seed: number): string {
  const r = rng(seed);
  const aggNames = shuffled(r, NAMES).slice(0, int(r, 1, 3));
  const useEnum = r() < 0.5;
  const enumDecl = useEnum ? "      enum Status { Draft Open Closed }\n" : "";
  const parts = [];
  for (const agg of aggNames) {
    // (name, type) pairs — carried together so every downstream use (create
    // params, operation assignments, find filters) stays type-correct.
    const fields = shuffled(r, FIELDS)
      .slice(0, int(r, 1, 4))
      .map((name) => ({ name, type: pick(r, SCALARS) as string }));
    if (useEnum && r() < 0.6) fields.push({ name: "status", type: "Status" });
    // A CROSS-AGGREGATE reference — `X id`, the FK + join-planning path.  Only
    // ever points at an aggregate declared BEFORE this one, so the reference
    // always resolves.
    const earlier = aggNames.slice(0, aggNames.indexOf(agg));
    if (earlier.length > 0 && r() < 0.5) {
      const target = pick(r, earlier);
      fields.push({ name: `${target.toLowerCase()}Id`, type: `${target} id` });
    }

    const crud = r() < 0.6 ? " has crud" : "";
    const decls = fields.map((f) => `        ${f.name}: ${f.type}`).join("\n");

    // A hand-written create when `crud` did not supply one.
    const first = fields[0] as { name: string; type: string };
    const create = crud
      ? ""
      : // A declared create's params ARE the create input, so it lists every
        // (required) field.
        `\n        create(${fields.map((f) => `${f.name}: ${f.type}`).join(", ")}) {\n          ${first.name} := ${first.name}\n        }`;

    // A named operation assigning one field, optionally guarded.
    let ops = "";
    const assignable = fields.filter((f) => literalFor(f.type) !== undefined);
    if (assignable.length > 0 && r() < 0.6) {
      const f = pick(r, assignable);
      const numeric = f.type === "int" || f.type === "decimal";
      const pre = numeric ? `\n          precondition this.${f.name} >= 0` : "";
      ops = `\n        operation touch() {${pre}\n          ${f.name} := ${literalFor(f.type)}\n        }`;
    }

    // A single-row criterion read over a filterable field, through a
    // queryHandler.
    const filterable = fields.filter((f) => FILTERABLE.has(f.type));
    let reads = "";
    if (filterable.length > 0 && r() < 0.6) {
      const f = pick(r, filterable);
      const crit = `${agg}sBy${f.name[0].toUpperCase()}${f.name.slice(1)}`;
      reads =
        `\n      criterion ${crit}(v: ${f.type}) of ${agg} = this.${f.name} == v` +
        `\n      query Get${crit} { v: ${f.type} }` +
        `\n      queryHandler Get${crit}(q: Get${crit}): ${agg} {` +
        `\n        if let x = ${agg}.find(${crit}(q.v)) { return x } else { notFound "not_found" }` +
        `\n      }`;
    }

    // An OPTIONAL field — the null-handling path through every wire mapper.
    const optional = r() < 0.4 ? `\n        memo: string?` : "";

    // A DERIVED field — a pure expression evaluated per read.
    const strField = fields.find((f) => f.type === "string");
    const derived =
      strField && r() < 0.4 ? `\n        derived display: string = ${strField.name}` : "";

    // An INVARIANT — a per-save assertion, and the wire-boundary refine.
    const numField = fields.find((f) => f.type === "int" || f.type === "decimal");
    const invariant = numField && r() < 0.35 ? `\n        invariant ${numField.name} >= 0` : "";

    // A CONTAINMENT — a child entity collection (its own table / jsonb blob,
    // depending on shape) plus the part declaration it needs.
    const contains =
      r() < 0.35
        ? `\n        contains lines: ${agg}Line[]\n        entity ${agg}Line {\n          sku: string\n          qty: int\n        }`
        : "";

    parts.push(
      `      aggregate ${agg}${crud} {\n${decls}${optional}${derived}${invariant}${contains}${create}${ops}\n      }\n` +
        reads,
    );
  }
  return `system Fuzz${seed} {
  subdomain S {
    context C has handlers {
${enumDecl}${parts.join("\n")}
    }
  }
  api A has routes(of: S)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: __PLATFORM__ contexts: [C] dataSources: [st] serves: A port: 4000 }
}
`;
}

// ---------------------------------------------------------------------------
// The DEEP arm (M-T9.22, slice 2).
//
// Slice 1's shape stops at the backend: aggregates, repositories, one
// deployable.  Everything the FRONTEND half of the toolchain owns — pages, the
// body walker, the menu derivation, page objects — and everything the
// orchestration half owns — workflows, sagas, event dispatch — was outside the
// generated input space, so the 250-seed leg could never reach an emitter hole
// there.  Nor could a value object, whose wire shape is a different code path
// from an aggregate's on every backend.
//
// The deep arm adds those regions.  It differs from the shallow one in TWO
// ways, and the second is the one that matters:
//
//   1. Breadth — value objects (with invariants), UI pages carrying real
//      walker primitives (`Table`/`Column`/`QueryView`, `CreateForm`, `Stat`,
//      `Card`, `Heading`, `Text`) plus a frame whose `nav:` links them, workflows (a `create`
//      starter that emits, optionally an `on` reactor correlating on a state
//      field), and the three criterion-read shapes — collection /
//      optional-single / `paged` — over scalar, enum and OPTIONAL fields.
//
//   2. It generates a DECISION RECORD (`ModelSpec`), not a string.  The string
//      is a pure function of that record (`emitModel`).  That is what makes
//      shrinking possible: `ddd-model-shrink.ts` removes whole declarations
//      from the record and re-emits, so a failing model reduces to the two or
//      three declarations that actually carry the bug.  A generator that only
//      ever produced strings could shrink by deleting LINES, which produces
//      models that no longer parse — the shrink would then report "no longer
//      reproduces" at every step, for the wrong reason.
//
// `genModel(seed)` keeps the slice-1 output byte-for-byte; the deep arm is
// behind `genModel(seed, { deep: true })`.  The two share the PRNG and the name
// pools and nothing else, deliberately: the fast leg's corpus must not move
// when this arm grows.
// ---------------------------------------------------------------------------

/** One declared property. `optional` is a separate axis so the shrinker can
 *  un-optional a field without deleting it (`string?` → `string`). */
export type FieldSpec = { name: string; type: string; optional: boolean };

/** A value object — its own wire shape, its own validation surface, and on
 *  every backend a different emission path from an aggregate's. */
export type VoSpec = { name: string; fields: FieldSpec[]; invariants: string[] };

/** A criterion read over one field; `shape` picks collection (`run` in a
 *  `T[]` handler) / optional-single (`find(C)` in an `if let`) / paged (`run`
 *  in a `T paged` handler). */
export type FindSpec = {
  name: string;
  field: string;
  fieldType: string;
  shape: "many" | "single" | "paged";
};

/** A containment — the child entity collection plus its `entity` declaration. */
export type PartSpec = { collection: string; entity: string };

/** A guarded operation assigning one field. */
export type OpSpec = { name: string; field: string; literal: string; precondition: string | null };

export type AggSpec = {
  name: string;
  crud: boolean;
  fields: FieldSpec[];
  derived: { name: string; from: string } | null;
  /** `ruleName` is not decoration: a NAMED invariant is what makes the
   *  backends emit their validation-message catalog at all (node's
   *  `zod-refine`, dotnet's `Localization/LoomMessages.cs`, …).  With every
   *  generated invariant unnamed, that whole file — and the
   *  namespace-relative reference inside it, F-025b — was unreachable by any
   *  seed. */
  invariant: { field: string; ruleName: string | null } | null;
  part: PartSpec | null;
  op: OpSpec | null;
  /** Hand-written `create` over one field, emitted when `crud` is false. */
  createField: string | null;
  finds: FindSpec[];
};

/** A context-level event. Always carries a reference to its aggregate, so a
 *  workflow can correlate on it. */
export type EventSpec = { name: string; agg: string };

/** A workflow: a `create` starter that builds its aggregate and emits, plus
 *  (when `reactor`) an `on(e: Event) by …` continuation correlating on the
 *  workflow's own `item` state field — the saga shape. */
export type WorkflowSpec = { name: string; agg: string; event: string; reactor: boolean };

export type PageSpec = {
  name: string;
  route: string;
  title: string;
  label: string;
  /** `board` = QueryView + Table over the api; `new` = Card + CreateForm;
   *  `overview` = Stat + Card + Text, needing no aggregate at all. */
  kind: "board" | "new" | "overview";
  agg: string | null;
};

export type UiSpec = { name: string; section: string; pages: PageSpec[] };

/** The whole decision record. `emitModel` is a pure function of it, and the
 *  shrinker only ever removes from it — so every intermediate model a shrink
 *  tries is one this generator could itself have produced. */
export type ModelSpec = {
  seed: number;
  enumDecl: boolean;
  vos: VoSpec[];
  aggs: AggSpec[];
  events: EventSpec[];
  workflows: WorkflowSpec[];
  ui: UiSpec | null;
  /** The backend deployable's NAME, and it is load-bearing.  Every seed used to
   *  name it `d`, as do 67 of the corpus fixtures — while `ddd new` scaffolds
   *  `api`.  That one name decides whether the project's root namespace also has
   *  a child of the same name (`Api.Api`), which is the difference between a
   *  namespace-relative C# reference resolving and binding to the wrong thing
   *  (F-025, `CS0234 … in the namespace 'Api.Api'`).  A pool that never says
   *  `api` cannot reach that class at all. */
  deployName: string;
};

const VO_NAMES = ["Amount", "Ratio", "Extent"];

/** A generated FIELD name must never PascalCase onto a generated AGGREGATE name
 *  (value objects are fine — see the note on FIELDS).
 *  Checked at import so the failure names the cause, rather than surfacing 250
 *  seeds later as a `loom.dotnet-name-collision` in the `invalid` tier. */
function assertNoTypeNameCollisions(): void {
  const types = new Set(NAMES.flatMap((n) => [n, `${n}Id`]).map((n) => n.toLowerCase()));
  const clash = FIELDS.filter((f) => types.has(f.toLowerCase()));
  if (clash.length > 0) {
    throw new Error(
      `ddd-model-generator: field name(s) ${clash.join(", ")} collide with a generated ` +
        `aggregate name. The dotnet backend refuses that model (loom.dotnet-name-collision), ` +
        `so every seed carrying the field would be reported as an invalid MODEL rather ` +
        `than telling you anything about the pipeline. Rename the field.`,
    );
  }
}
assertNoTypeNameCollisions();
const VO_FIELDS: readonly FieldSpec[] = [
  { name: "value", type: "decimal", optional: false },
  { name: "currency", type: "string", optional: false },
  { name: "scale", type: "int", optional: false },
];

/** The invariant a VO field carries. Derived from the field, so a shrunk VO
 *  never keeps an invariant over a field it no longer has. */
const voInvariant = (f: FieldSpec): string =>
  f.type === "string" ? `${f.name}.length == 3` : `${f.name} >= 0`;

const lowerFirst = (s: string): string => `${s[0]?.toLowerCase() ?? ""}${s.slice(1)}`;

// ---------------------------------------------------------------------------
// Decision record → source.  Pure; the same spec always yields the same bytes.
// ---------------------------------------------------------------------------

function emitVo(vo: VoSpec): string {
  const fields = vo.fields.map((f) => `        ${f.name}: ${f.type}`).join("\n");
  const invs = vo.invariants.map((i) => `\n        invariant ${i}`).join("");
  return `      valueObject ${vo.name} {\n${fields}${invs}\n      }`;
}

function emitAgg(agg: AggSpec): string {
  const decls = agg.fields
    .map((f) => `        ${f.name}: ${f.type}${f.optional ? "?" : ""}`)
    .join("\n");
  const derived = agg.derived
    ? `\n        derived ${agg.derived.name}: string = ${agg.derived.from}`
    : "";
  const invariant = agg.invariant
    ? `\n        invariant ${agg.invariant.ruleName === null ? "" : `${agg.invariant.ruleName}: `}${agg.invariant.field} >= 0`
    : "";
  const part = agg.part
    ? `\n        contains ${agg.part.collection}: ${agg.part.entity}[]` +
      `\n        entity ${agg.part.entity} {\n          sku: string\n          qty: int\n        }`
    : "";
  const createField = agg.fields.find((f) => f.name === agg.createField);
  const create =
    createField === undefined
      ? ""
      : // A declared create's params ARE the create input: every field.
        `\n        create(${agg.fields.map((f) => `${f.name}: ${f.type}${f.optional ? "?" : ""}`).join(", ")}) {` +
        `\n          ${createField.name} := ${createField.name}\n        }`;
  const op = agg.op
    ? `\n        operation ${agg.op.name}() {` +
      (agg.op.precondition ? `\n          precondition ${agg.op.precondition}` : "") +
      `\n          ${agg.op.field} := ${agg.op.literal}\n        }`
    : "";
  // Every read is a criterion run through the repository by a queryHandler:
  // the single-row form is `find(C)` (first match, `T?`) in an `if let`, the
  // list form `run(C)`; the paged form synthesises the repository's
  // `findAllBy<Criterion>` find.
  const repo = `${agg.name}s`;
  const reads = agg.finds
    .map((f) => {
      const crit = `${repo}${f.name[0]!.toUpperCase()}${f.name.slice(1)}`;
      const head = `\n      criterion ${crit}(v: ${f.fieldType}) of ${agg.name} = this.${f.field} == v`;
      if (f.shape === "single") {
        return (
          head +
          `\n      query Get${crit} { v: ${f.fieldType} }` +
          `\n      queryHandler Get${crit}(q: Get${crit}): ${agg.name} {` +
          `\n        if let x = ${agg.name}.find(${crit}(q.v)) { return x } else { notFound "not_found" }` +
          `\n      }`
        );
      }
      const ret = f.shape === "paged" ? `${agg.name} paged` : `${agg.name}[]`;
      return (
        head +
        `\n      query List${crit} { v: ${f.fieldType} }` +
        `\n      queryHandler List${crit}(q: List${crit}): ${ret} {` +
        `\n        let r = ${agg.name}.all(${crit}(q.v))\n        return r\n      }`
      );
    })
    .join("");
  return (
    `      aggregate ${agg.name}${agg.crud ? " has crud" : ""} {\n` +
    `${decls}${derived}${invariant}${part}${create}${op}\n      }\n` +
    reads
  );
}

const emitEvent = (ev: EventSpec): string =>
  `      event ${ev.name} { item: ${ev.agg} id, at: datetime }`;

/** A workflow's `create` takes one parameter per REQUIRED field of its
 *  aggregate and passes them straight through, so no literal ever has to be
 *  synthesised for a value-object or `X id` field.  Derived from the aggregate
 *  at emit time, so dropping a field in the shrinker fixes the workflow too. */
function emitWorkflow(wf: WorkflowSpec, aggs: readonly AggSpec[]): string {
  const agg = aggs.find((a) => a.name === wf.agg) as AggSpec;
  const required = agg.fields.filter((f) => !f.optional);
  const params = required.map((f) => `${f.name}: ${f.type}`).join(", ");
  const assigns = required.map((f) => `${f.name}: ${f.name}`).join(", ");
  if (!wf.reactor) {
    return (
      `      workflow ${wf.name} {\n` +
      `        create(${params}) {\n` +
      `          let built = send Create${agg.name} { ${assigns} }\n` +
      `          emit ${wf.event} { item: built, at: now() }\n` +
      `        }\n      }`
    );
  }
  // A CORRELATED (reactor) workflow is started FOR an aggregate that already
  // exists — its key is a parameter, so the saga row can be allocated before the
  // body runs.  The generator used to mint the aggregate inside the create and
  // correlate on the new id (`item := built.id`), which phase ⑦ rightly refuses
  // (`loom.workflow-create-correlation-unsupplied`): a key computed in the body
  // is not knowable at allocation time, so it addresses no instance.  That was
  // the generator emitting an unsupported shape, not the validator over-refusing
  // — every assertion on such a seed was vacuous, and it is why this leg stood
  // red at ~2.5% of seeds.
  const keyed = [`item: ${agg.name} id`, params].filter(Boolean).join(", ");
  return (
    `      workflow ${wf.name} {\n` +
    `        item: ${agg.name} id\n` +
    `        attempts: int\n` +
    `        create(${keyed}) {\n` +
    `          emit ${wf.event} { item: item, at: now() }\n` +
    `        }\n` +
    `        on(e: ${wf.event}) by e.item {\n` +
    `          attempts := 1\n` +
    `        }\n      }`
  );
}

function emitPage(p: PageSpec): string {
  const meta =
    `    page ${p.name} {\n` + `      route: "${p.route}"\n` + `      title: "${p.title}"\n`;
  const body =
    p.kind === "board"
      ? `      state { pageNum: int = 1 }\n` +
        `      body: Stack {\n` +
        `        Heading { "${p.title}", level: 2 },\n` +
        `        QueryView { of: A.list${p.agg}(page: pageNum, pageSize: 20), paged: true,\n` +
        `          data: rows => Table { rows: rows.items, page: pageNum, serverPaged: true, totalPages: rows.totalPages, Column { "Id", r => r.id } } }\n` +
        `      }\n`
      : p.kind === "new"
        ? `      body: Card { "${p.title}", CreateForm { A.create${p.agg} } }\n`
        : `      body: Stack {\n` +
          `        Stat { "Records", "0" },\n` +
          `        Card { "About", Text { "generated by seed" } }\n` +
          `      }\n`;
  return `${meta}${body}    }`;
}

function emitUi(ui: UiSpec, backend: string): string {
  const pages = ui.pages.map((p) => emitPage(p)).join("\n");
  // Every page but the overview calls the api.
  const binding = ui.pages.some((p) => p.kind !== "overview") ? ` { A: ${backend} }` : "";
  const links = ui.pages.map((p) => `NavLink { ${p.name}(), label: "${p.label}" }`).join(", ");
  return (
    `  ui ${ui.name} {\n` +
    `    frame: Frame { nav: Nav { label: "${ui.section}", ${links} } }\n` +
    `${pages}\n` +
    `  }\n` +
    `  deployable web { platform: web design: shadcn targets: ${backend} ui: ${ui.name}${binding} port: 5000 }\n`
  );
}

/** Render a decision record as `.ddd` source. */
export function emitModel(spec: ModelSpec): string {
  const decls = [
    spec.enumDecl ? "      enum Status { Draft Open Closed }" : "",
    ...spec.vos.map(emitVo),
    ...spec.events.map(emitEvent),
    ...spec.aggs.map(emitAgg),
    ...spec.workflows.map((w) => emitWorkflow(w, spec.aggs)),
  ].filter((s) => s !== "");
  return `system Fuzz${spec.seed} {
  subdomain S {
    context C has handlers {
${decls.join("\n")}
    }
  }
  api A has routes(of: S)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable ${spec.deployName} { platform: __PLATFORM__ contexts: [C] dataSources: [st] serves: A port: 4000 }
${spec.ui === null ? "" : emitUi(spec.ui, spec.deployName)}}
`;
}

// ---------------------------------------------------------------------------
// Seed → decision record.
// ---------------------------------------------------------------------------

function genDeepSpec(seed: number): ModelSpec {
  const r = rng(seed);
  const aggNames = shuffled(r, NAMES).slice(0, int(r, 1, 3));
  const enumDecl = r() < 0.6;

  // Value objects first — an aggregate may then take one as a field type.
  const vos: VoSpec[] = [];
  for (const name of shuffled(r, VO_NAMES).slice(0, int(r, 0, 2))) {
    const fields = shuffled(r, VO_FIELDS).slice(0, int(r, 1, 3));
    const invariants = fields.filter(() => r() < 0.6).map(voInvariant);
    vos.push({ name, fields, invariants });
  }

  const aggs: AggSpec[] = [];
  for (const name of aggNames) {
    const fields: FieldSpec[] = shuffled(r, FIELDS)
      .slice(0, int(r, 1, 3))
      .map((f) => ({ name: f, type: pick(r, SCALARS) as string, optional: false }));
    if (enumDecl && r() < 0.6) fields.push({ name: "status", type: "Status", optional: false });
    if (vos.length > 0 && r() < 0.5)
      fields.push({ name: "price", type: pick(r, vos).name, optional: false });
    const earlier = aggNames.slice(0, aggNames.indexOf(name));
    if (earlier.length > 0 && r() < 0.5) {
      const target = pick(r, earlier);
      fields.push({ name: `${lowerFirst(target)}Id`, type: `${target} id`, optional: false });
    }
    if (r() < 0.5) fields.push({ name: "memo", type: "string", optional: true });

    const strField = fields.find((f) => f.type === "string" && !f.optional);
    const numField = fields.find((f) => f.type === "int" || f.type === "decimal");
    const assignable = fields.filter((f) => literalFor(f.type) !== undefined && !f.optional);

    // Criterion reads — the three return shapes over a filterable field.
    // Optional fields are filterable too: `this.memo == v` against a
    // non-optional parameter is the null-comparison path through every
    // backend's query builder.
    const filterable = fields.filter((f) => FILTERABLE.has(f.type));
    const finds: FindSpec[] = [];
    for (const f of shuffled(r, filterable).slice(0, int(r, 0, 2))) {
      const shape = pick(r, ["many", "single", "paged"] as const);
      const cap = `${f.name[0]?.toUpperCase() ?? ""}${f.name.slice(1)}`;
      finds.push({
        name: `by${cap}${shape === "paged" ? "Paged" : ""}`,
        field: f.name,
        fieldType: f.type,
        shape,
      });
    }
    // The unfiltered paged read is the implicit `all`, which every aggregate
    // has; the draw that once chose a declared one is kept so the later draws
    // — and the corpus they generate — do not move.
    r();

    const crud = r() < 0.6;
    aggs.push({
      name,
      crud,
      fields,
      derived:
        strField !== undefined && r() < 0.4 ? { name: "display", from: strField.name } : null,
      invariant:
        numField !== undefined && r() < 0.35
          ? {
              field: numField.name,
              // Half the invariants are named, so the validation-message
              // catalog is emitted on roughly half the seeds rather than never.
              ruleName: r() < 0.5 ? `${numField.name}NonNegative` : null,
            }
          : null,
      part: r() < 0.35 ? { collection: "lines", entity: `${name}Line` } : null,
      op:
        assignable.length > 0 && r() < 0.5
          ? (() => {
              const f = pick(r, assignable);
              const numeric = f.type === "int" || f.type === "decimal";
              return {
                name: "touch",
                field: f.name,
                literal: literalFor(f.type) as string,
                precondition: numeric ? `this.${f.name} >= 0` : null,
              };
            })()
          : null,
      createField: crud ? null : (fields[0] as FieldSpec).name,
      finds,
    });
  }

  // Workflows — a starter that builds its aggregate and emits, half of them
  // growing an `on` reactor into a two-step saga.
  const events: EventSpec[] = [];
  const workflows: WorkflowSpec[] = [];
  for (const agg of shuffled(r, aggs).slice(0, int(r, 0, 2))) {
    const evName = `${agg.name}Placed`;
    if (events.some((e) => e.name === evName)) continue;
    events.push({ name: evName, agg: agg.name });
    workflows.push({ name: `place${agg.name}`, agg: agg.name, event: evName, reactor: r() < 0.5 });
  }

  // A UI — always an overview page (which depends on no aggregate at all), plus
  // a board / create pair for the aggregates it picks up.
  let ui: UiSpec | null = null;
  if (r() < 0.7) {
    const pages: PageSpec[] = [
      {
        name: "Overview",
        route: "/",
        title: "Overview",
        label: "Overview",
        kind: "overview",
        agg: null,
      },
    ];
    for (const agg of shuffled(r, aggs).slice(0, int(r, 1, 2))) {
      if (r() < 0.8)
        pages.push({
          name: `${agg.name}Board`,
          route: `/${lowerFirst(agg.name)}`,
          title: `${agg.name} board`,
          label: `${agg.name}s`,
          kind: "board",
          agg: agg.name,
        });
      if (r() < 0.6)
        pages.push({
          name: `${agg.name}Compose`,
          route: `/${lowerFirst(agg.name)}/new`,
          title: `New ${agg.name}`,
          label: `New ${agg.name}`,
          kind: "new",
          agg: agg.name,
        });
    }
    ui = { name: "U", section: "Main", pages };
  }

  // A mounted UI turns every `X id` field into a <Select> over X, so X must
  // carry a `derived display` (`loom.ui-id-ref-no-display`).  Satisfy the gate
  // where the target has a string field to display; `normalizeSpec` drops the
  // reference where it doesn't.  Without this, cross-aggregate references would
  // be reachable only in UI-less seeds — half the deep arm's shapes.
  if (ui !== null) {
    const targets = new Set(
      aggs.flatMap((a) =>
        a.fields.filter((f) => f.type.endsWith(" id")).map((f) => f.type.slice(0, -3)),
      ),
    );
    for (const a of aggs) {
      if (!targets.has(a.name) || a.derived !== null) continue;
      const s = a.fields.find((f) => f.type === "string" && !f.optional);
      if (s !== undefined) a.derived = { name: "display", from: s.name };
    }
  }

  // `api` is the name `ddd new` scaffolds and the one no fixture used; `d` is
  // the historical shape.  Drawing from both means the emitter-namespace class
  // is reachable without losing the old coverage.
  const deployName = r() < 0.5 ? "api" : "d";
  return normalizeSpec({ seed, enumDecl, vos, aggs, events, workflows, ui, deployName });
}

/**
 * Prune every reference a removal could have dangled, and return a spec that
 * still emits valid `.ddd`.
 *
 * The shrinker's whole soundness rests on this: it removes ONE declaration and
 * hands the result here, and what comes back is a model the generator itself
 * could have produced.  Without it, "drop an aggregate" leaves a page bound to
 * a name that no longer resolves — the candidate stops parsing, the predicate
 * says "no longer reproduces", and the shrink stops short of the minimum for a
 * reason that has nothing to do with the bug under study.
 */
export function normalizeSpec(spec: ModelSpec): ModelSpec {
  // A fixpoint, because the prunings feed each other: dropping a field can
  // empty an aggregate, which dangles the `X id` fields pointing at it, which
  // can empty another.  Bounded — each pass only removes, so it converges.
  let current = normalizeOnce(spec);
  for (let i = 0; i < 6; i++) {
    const next = normalizeOnce(current);
    if (emitModel(next) === emitModel(current)) return current;
    current = next;
  }
  return current;
}

function normalizeOnce(spec: ModelSpec): ModelSpec {
  const voNames = new Set(spec.vos.map((v) => v.name));
  const declared = new Set(spec.aggs.map((a) => a.name));

  const pruned = spec.aggs.map((a) => {
    const fields = a.fields.filter((f) => {
      if (f.type === "Status") return spec.enumDecl;
      if (f.type.endsWith(" id")) return declared.has(f.type.slice(0, -3));
      if (voNames.has(f.type)) return true;
      return SCALARS.includes(f.type);
    });
    return { ...a, fields };
  });
  // An aggregate with no fields left has no create input and no wire shape
  // worth emitting; drop it rather than emit an empty one.
  const kept = pruned.filter((a) => a.fields.length > 0);
  const keptNames = new Set(kept.map((a) => a.name));

  const aggs = kept.map((a) => {
    // Re-prune `X id` fields whose target was just dropped for being empty.
    const fields = a.fields.filter(
      (f) => !f.type.endsWith(" id") || keptNames.has(f.type.slice(0, -3)),
    );
    const names = new Set(fields.map((f) => f.name));
    const has = (n: string | null): boolean => n !== null && names.has(n);
    return {
      ...a,
      fields,
      derived: a.derived !== null && has(a.derived.from) ? a.derived : null,
      invariant: a.invariant !== null && has(a.invariant.field) ? a.invariant : null,
      op: a.op !== null && has(a.op.field) ? a.op : null,
      createField: a.crud
        ? null
        : has(a.createField)
          ? a.createField
          : ((fields[0]?.name ?? null) as string | null),
      finds: a.finds.filter((f) => names.has(f.field)),
    };
  });
  // `loom.ui-id-ref-no-display` — an HONEST validator gate, not an emitter
  // hole: a mounted UI renders an `X id` field as a <Select>, so the referenced
  // aggregate must carry a `derived display` for the option labels.  The
  // generator satisfies it by adding the display where it can (see
  // `genDeepSpec`); where it can't (the target has no string field) the
  // reference itself has to go, or every UI-bearing seed would report a
  // GENERATOR bug and drown the real signal.
  const withDisplay = new Set(aggs.filter((a) => a.derived !== null).map((a) => a.name));
  const displaySafe =
    spec.ui === null
      ? aggs
      : aggs.map((a) => ({
          ...a,
          fields: a.fields.filter(
            (f) => !f.type.endsWith(" id") || withDisplay.has(f.type.slice(0, -3)),
          ),
        }));
  const liveAggs = new Set(displaySafe.filter((a) => a.fields.length > 0).map((a) => a.name));
  const events = spec.events.filter((e) => liveAggs.has(e.agg));
  const evNames = new Set(events.map((e) => e.name));
  const workflows = spec.workflows.filter((w) => liveAggs.has(w.agg) && evNames.has(w.event));
  const usedEvents = new Set(workflows.map((w) => w.event));
  let ui: UiSpec | null = null;
  if (spec.ui !== null) {
    const pages = spec.ui.pages.filter((p) => p.agg === null || liveAggs.has(p.agg));
    ui = pages.length > 0 ? { ...spec.ui, pages } : null;
  }
  return {
    ...spec,
    // A value object no field references is dead weight in a shrunk repro.
    vos: spec.vos.filter((v) => displaySafe.some((a) => a.fields.some((f) => f.type === v.name))),
    aggs: displaySafe.filter((a) => a.fields.length > 0),
    // …and so is an event nothing emits.
    events: events.filter((e) => usedEvents.has(e.name)),
    workflows,
    ui,
  };
}

/** The decision record for `seed` — the shrinker's starting point. Pure. */
export const genSpec = (seed: number): ModelSpec => genDeepSpec(seed);

/**
 * A random VALID `.ddd` model for `seed`.
 *
 * `genModel(seed)` is the slice-1 shape and is DETERMINISTIC — the same seed
 * always yields the same model, and 250 fixed seeds of it are the fast suite's
 * fuzz corpus.  That determinism is what makes a failure replayable; it is not
 * a frozen-bytes golden, and no test pins the emitted text (every consumer
 * asserts a PROPERTY of the pipeline, not the corpus's contents).
 *
 * Editing the shared pools (`NAMES`, `FIELDS`, `VO_NAMES`) therefore reshuffles
 * which model each seed produces, on both arms.  That is a real cost — a seed
 * that happened to cover something now covers something else — and it is worth
 * paying only to reach a region the pools could not express at all.  The
 * multi-word names were exactly that case: with eight single-word names,
 * `lowerFirst(plural(n))` and `snake(plural(n))` are the same string for every
 * name in the pool, so no seed could ever separate the two spellings.
 *
 * `genModel(seed, { deep: true })` selects the wider arm above (value objects,
 * UI pages + their frame, workflows, the three find shapes), which the deep leg drives
 * and the shrinker reduces.
 */
export function genModel(seed: number, opts: { deep?: boolean } = {}): string {
  return opts.deep === true ? emitModel(genDeepSpec(seed)) : genShallowModel(seed);
}
