// Macro-layer (AST→AST) scaffolders for page bodies.
//
// Each scaffolder builds a page body as Langium AST, so its output prints to
// literal `.ddd` source and unfolds like any other macro.  `scaffoldList`
// scaffolds a list; `scaffoldNewForm` scaffolds a new-form — the name is the
// spec.  See `https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/unfoldable-page-scaffolding.md`.
//
// Status: this is the ONLY scaffold body path.  The scaffold macro family
// (`_pages.ts`) returns these full AST trees directly as page bodies — `unfold`
// on a scaffolded page reveals real `.ddd` source.  The full family is in place:
// `scaffoldList` (per-type columns + `rowTestid`),
// `scaffoldNewForm`, `scaffoldDetails` (value-object sub-rows + related-entity
// cards), `scaffoldOperations`, `scaffoldWorkflowForm`, the
// workflow-instance list/detail, and the `scaffoldHome` /
// `scaffoldWorkflowsIndex` dashboards.  Each builds its FINAL body here — there
// is no sentinel layer and no later expansion pass.

import { type AstNode, AstUtils } from "langium";
import { apiContexts } from "../../../language/api-subdomain.js";
import type {
  Aggregate,
  Api,
  BoundedContext,
  BuilderCall,
  CommandHandler,
  Containment,
  DerivedProp,
  EntityPart,
  Expression,
  Operation,
  PrimitiveConversion,
  Projection,
  Property,
  TypeAtom,
  TypeRef,
  ValueObject,
  Workflow,
} from "../../../language/generated/ast.js";
import {
  isAggregate,
  isDestroy,
  isEntityPart,
  isEnumDecl,
  isFunctionDecl,
  isMemberSuffix,
  isNameRef,
  isOperation,
  isPayloadDecl,
  isPostfixChain,
  isValueObject,
  isWorkflow,
} from "../../../language/generated/ast.js";
import { hasWrittenPermissionQuery } from "../../../language/op-gate-params.js";
import { isServedOperation, restCreateOpName } from "../../../language/served-operation.js";
import { serverSortable } from "../../../language/server-sortable.js";
import { aggregateServesHistory } from "../../../util/audit-ast.js";
import { CAPABILITIES_TAG } from "../../../util/capability-tag.js";
import { exactDecimalType } from "../../../util/exact-decimal.js";
import { isNeverRead } from "../../../util/field-access.js";
import { isMoneyTypeRef } from "../../../util/money-algebra.js";
import { lowerFirst, plural, snake, upperFirst } from "../../../util/naming.js";
import {
  camelId,
  listCallName,
  opCreate,
  opDestroy,
  opGetById,
  opHandler,
  opOperation,
} from "../../../util/openapi-ids.js";
import { PRINCIPAL_TYPE_NAME } from "../../../util/principal.js";
import { PROVENANCE_VALUE_FIELD } from "../../../util/provenance-carrier.js";
import { routeSegmentFor } from "../../../util/storage-names.js";
import { _setContainer } from "../../api/factories-internals.js";
import {
  binaryExpr,
  boolLit,
  callExpr,
  canExpr,
  cloneTypeHead,
  declaredProperties,
  inheritedDerived,
  intLit,
  lambda,
  listLit,
  memberAccess,
  modelTextExpr,
  nameRefExpr,
  not,
  nullLit,
  stringLit,
  ternaryExpr,
  variantMatch,
} from "../../api/index.js";
import { VERSIONED_TOKEN_FIELD } from "../../prelude.js";
import { flagsDeleted, revives } from "../softDelete/_soft-deletable.js";
import { ROW_COUNT } from "./_dashboard-shared.js";
import { formGate } from "./_form-gate.js";
import {
  canRecordName,
  destroySlotOf,
  hasScaffoldHandler,
  historyHandlerName,
  instanceGetHandlerName,
  instanceListHandlerName,
  isCorrelationCandidate,
  replacedWrites,
  routeSlotOf,
} from "./_handlers-shared.js";
import { crumb, pageLink, type SiteLinks } from "./_links.js";
import type { ListControls } from "./_list-controls.js";
import { operationBaseName } from "./_operation-names.js";
import { policyReadGate } from "./_policy-inline.js";
import { destroyRecordName, ownCommands, type RoutedCommand } from "./_routed-commands.js";

// Model-derived WORDS — a type's name, a field's label, an operation's name —
// are emitted as `label(…)` / `plural(…)` calls, never as English literals, so
// each model fact has ONE identity-keyed catalog entry however many pages show
// it (`src/util/model-text-key.ts`), and `unfold` ejects the call.  Whole
// SENTENCES ("No tasks yet.", "Create task") stay literals: a placeholder
// carries data, never words.

/** The name a page calls `op` by: its handler's, which is the route's. */
function apiCallName(agg: Aggregate, op: Operation): string {
  const long = `${upperFirst(op.name)}${agg.name}`;
  const base = operationBaseName(op.name, agg);
  return base === long ? camelId(opOperation(agg.name, op.name)) : lowerFirst(base);
}

/** `plural(<Type>)` — the type's plural name (its `name.other` key). */
function otherNameOf(type: string): Expression {
  return modelTextExpr("plural", [type]);
}

/** `label(<Type>)` / `label(<Type>.<member>)`. */
function labelOf(type: string, member?: string): Expression {
  return modelTextExpr("label", member === undefined ? [type] : [type, member]);
}
/** `scaffoldNewForm` — scaffolds the create page body:
 *  `Stack(Breadcrumbs, Heading "Create <agg>", Card(CreateForm(of:)))`. */
export function scaffoldNewForm(
  agg: Aggregate,
  links: SiteLinks,
  opts: {
    /** The api the page writes through: the form names its create operation
     *  (`CreateForm { SalesApi.createOrder }`). */
    api: string;
    /** The author's command at the create's route, which the form names instead. */
    command?: RoutedCommand;
    /** The aggregate is the tenant registry: creating one founds a separate
     *  organization the caller can open only as a member, so the page says so
     *  and returns to the list rather than opening a record the caller may not
     *  read. */
    registry?: boolean;
  },
): Expression {
  const aggName = agg.name;
  const slug = routeSegmentFor(aggName);
  const humanAgg = humanize(aggName);
  return callExpr("Stack", [
    {
      value: breadcrumbs(
        links,
        () => otherNameOf(aggName),
        links.to([plural(aggName), "List"]),
        "New",
      ),
    },
    {
      value: callExpr("Heading", [
        { value: stringLit(`Create ${humanAgg.toLowerCase()}`) },
        { name: "level", value: intLit(1) },
      ]),
    },
    ...(opts.registry
      ? [
          {
            value: callExpr("Text", [
              {
                value: stringLit(
                  `This creates a separate ${humanAgg.toLowerCase()}. You can open it only as one of its members.`,
                ),
              },
            ]),
          },
        ]
      : []),
    {
      value: callExpr("Card", [
        {
          value: callExpr("CreateForm", [
            {
              value: opts.command
                ? memberAccess(nameRefExpr(opts.command.api.name), commandCall(opts.command))
                : memberAccess(
                    nameRefExpr(opts.api),
                    camelId(opCreate(aggName, restCreateOpName(agg))),
                  ),
            },
            { name: "testid", value: stringLit(`${slug}-new`) },
            ...(opts.registry
              ? [
                  {
                    name: "then",
                    value: callExpr("navigate", [{ value: stringLit(`/${slug}`) }]),
                  },
                ]
              : []),
          ]),
        },
      ]),
    },
    { name: "testid", value: stringLit(`${slug}-new-page`) },
  ]);
}

/** An operation that takes the record OUT of the reads this Detail page makes —
 *  a parameterless op whose body sets the `softDeletable` flag (`isDeleted :=
 *  true`), i.e. the `softDelete` stdlib macro's operation and anything spelled
 *  like it.
 *
 *  Derived from the body, not from the operation's NAME: the name is the user's
 *  to choose, the assignment is what the read filter actually reacts to.
 *  `restore` writes the same field with `false` and is therefore NOT one of
 *  these — which is why the literal is part of the test. */
function removesRecordFromReads(op: Operation): boolean {
  return op.params.length === 0 && flagsDeleted(op, true);
}

/** The unnamed `destroy` (written, or added by `has crud`) a page may offer. */
function hasCanonicalDestroy(agg: Aggregate): boolean {
  return agg.members.some((m) => m.$type === "Destroy" && !m.name && isServedOperation(m));
}

function softDeletes(agg: Aggregate): boolean {
  return agg.members.some((m) => m.$type === "Operation" && removesRecordFromReads(m));
}

/** One write the Detail page offers a form for. */
interface OfferedWrite {
  /** The api that routes it. */
  readonly api: string;
  /** The page's name for it, and its form's test id. */
  readonly call: string;
  readonly testid: string;
  /** Its button's and dialog's text. */
  readonly label: () => Expression;
  /** The words its result toasts open with ("Ship succeeded"). */
  readonly human: string;
  readonly returnType?: TypeRef;
  /** The context the names of `returnType` are read in. */
  readonly home: Aggregate | CommandHandler;
  /** The api that answers whether the record's state allows it. */
  readonly probe?: string;
  /** What the page does after it. */
  readonly after?: Expression;
}

/** What `actions(of: Task, via: [CoreApi], id: id, from: data)` is given. */
export interface ActionsHost {
  /** The apis the writes go through: each through the first that routes it. */
  readonly via: readonly Api[];
  readonly id: () => Expression;
  readonly record: () => Expression;
  /** The page that lists the aggregate, left for once the record is gone. */
  readonly list: readonly string[] | undefined;
}

/** One thing a page lets its reader do with a record. */
export interface OfferedAction {
  /** What `except:` names it by: an operation, a command, or `destroy`. */
  readonly name: string;
  /** The record is gone from the page after it. */
  readonly removes: boolean;
  /** It stands in the row of buttons; the others stand below it. */
  readonly inRow: boolean;
  readonly write: (emphasis: "primary" | "secondary") => Expression;
}

/** What the apis route on one `agg` record: every served operation, every command of
 *  the author's own on that record, and the hard delete.
 *
 *  A write is a `Modal` that holds its `OperationForm`, behind a button.  A soft delete
 *  is none: the row is then behind the capability's read filter, so the page would read
 *  a record that answers 404.  It is an `Action` that leaves for the list, as
 *  `DestroyForm` does for the hard delete. */
export function offeredActions(agg: Aggregate, host: ActionsHost): OfferedAction[] {
  const slug = routeSegmentFor(agg.name);
  const ctx = agg.$container as BoundedContext;
  /** The first api that routes `record`, at `slot` where one is given. */
  const routedBy = (record: string, slot?: string): string | undefined =>
    host.via.find((api) =>
      (api.routes ?? []).some(
        (r) =>
          r.sends?.record === record &&
          r.sends.context.$refText === ctx.name &&
          (slot === undefined || routeSlotOf(r.method, r.path) === slot),
      ),
    )?.name;
  const from = host.via.find((api) => apiContexts(api).includes(ctx));
  const replaced = from ? replacedWrites(from, agg) : new Set<AstNode>();
  const commands = ownCommands(host.via, agg, replaced);

  const operations = agg.members
    .filter(isOperation)
    .filter((op) => isServedOperation(op) && !replaced.has(op))
    // No page shows a deleted row, so none offers to bring one back.
    .filter((op) => !revives(agg, op))
    // No page offers what only the system principal may do.
    .filter((op) => !formGate(op, agg).systemOnly)
    .flatMap((op): OfferedAction[] => {
      const api = routedBy(operationBaseName(op.name, agg));
      if (api === undefined) return [];
      const testid = `${slug}-op-${op.name}`;
      const removes = removesRecordFromReads(op);
      const write = removes
        ? () =>
            callExpr("Action", [
              { value: memberAccess(host.record(), op.name) },
              {
                name: "then",
                value: callExpr("navigate", [{ value: stringLit(`/${slug}`) }]),
              },
              { name: "testid", value: stringLit(testid) },
            ])
        : (emphasis: string) =>
            writeModal(
              {
                api,
                call: apiCallName(agg, op),
                testid,
                label: () => labelOf(agg.name, op.name),
                human: humanize(op.name),
                returnType: op.returnType,
                home: agg,
                // A `when`-gated write is offered while the probe an api routes allows it.
                probe: hasWrittenPermissionQuery(op)
                  ? routedBy(canRecordName(operationBaseName(op.name, agg)))
                  : undefined,
              },
              host.id,
              emphasis,
            );
      return [{ name: op.name, removes, inRow: true, write }];
    });

  const authored = commands.destroy;
  // The hard delete the api serves (`DELETE /<plural>/{id}`).  A soft-deletable
  // aggregate already offers its delete as an operation, and a second button that
  // destroys the row for good would stand beside it.
  const destroyApi = softDeletes(agg)
    ? undefined
    : authored && commands.destroysAsOwn
      ? authored.api.name
      : hasCanonicalDestroy(agg) && !commands.taken.destroy && ![...replaced].some(isDestroy)
        ? routedBy(destroyRecordName(agg), destroySlotOf(agg))
        : undefined;
  const destroys: OfferedAction[] =
    destroyApi === undefined
      ? []
      : [
          {
            name: "destroy",
            removes: true,
            inRow: false,
            write: () =>
              callExpr("DestroyForm", [
                {
                  value: memberAccess(
                    nameRefExpr(destroyApi),
                    authored ? commandCall(authored) : camelId(opDestroy(agg.name)),
                    { call: true, namedArgs: [{ name: "id", value: host.id() }] },
                  ),
                },
                { name: "testid", value: stringLit(`${slug}-destroy`) },
              ]),
          },
        ];

  const ofCommand = (c: RoutedCommand, removes: boolean): OfferedAction => ({
    name: c.record.name,
    removes,
    inRow: !removes,
    write: (emphasis) =>
      writeModal(
        {
          ...commandOffer(c, slug),
          ...(removes && host.list
            ? { after: callExpr("navigate", [{ value: pageLink(host.list) }]) }
            : {}),
        },
        host.id,
        emphasis,
      ),
  });
  return [
    ...operations,
    ...commands.onRecord.map((c) => ofCommand(c, false)),
    ...destroys,
    // The author's command in the destroy's place: the record may be gone after it.
    ...(authored && !commands.destroysAsOwn ? [ofCommand(authored, true)] : []),
  ];
}

/** `scaffoldOperations` — the entries `actions(…)` writes: a `Group` with a button per
 *  offered write, the first one primary, then the deletes. */
export function scaffoldOperations(offers: readonly OfferedAction[]): Expression[] {
  const row = offers.filter((o) => o.inRow);
  return [
    ...(row.length > 0
      ? [
          callExpr(
            "Group",
            row.map((o, i) => ({ value: o.write(i === 0 ? "primary" : "secondary") })),
          ),
        ]
      : []),
    ...offers.filter((o) => !o.inRow).map((o) => o.write("secondary")),
  ];
}

/** The page's name for a routed command: its handler's. */
const commandCall = ({ handler }: Pick<RoutedCommand, "handler">): string =>
  camelId(opHandler(handler.name));

/** A command is labelled by its own name (`Add Order Line`), as its form is. */
function commandOffer({ api, record, handler }: RoutedCommand, slug: string): OfferedWrite {
  const call = commandCall({ handler });
  return {
    api: api.name,
    call,
    testid: `${slug}-op-${call}`,
    label: () => stringLit(humanize(record.name)),
    human: humanize(record.name),
    returnType: handler.returnType,
    home: handler,
  };
}

/** The dialog of a write, behind its button. */
function writeModal(w: OfferedWrite, id: () => Expression, emphasis: string): Expression {
  const onRecord = () => ({ name: "id", value: id() });
  const write = memberAccess(nameRefExpr(w.api), w.call, { call: true, namedArgs: [onRecord()] });
  return callExpr("Modal", [
    {
      value: callExpr("OperationForm", [
        { value: write },
        ...resultArms(w),
        ...(w.after ? [{ name: "then", value: w.after }] : []),
        { name: "testid", value: stringLit(w.testid) },
      ]),
    },
    { name: "title", value: w.label() },
    {
      name: "trigger",
      value: callExpr("Button", [
        { value: w.label() },
        { name: "emphasis", value: stringLit(emphasis) },
        { name: "testid", value: stringLit(w.testid) },
        ...(w.probe !== undefined
          ? [{ name: "disabled", value: not(canExpr(w.probe, w.call, [onRecord()])) }]
          : []),
      ]),
    },
  ]);
}

/** A write that answers `T or E` matches its result: the success arm toasts
 *  what the form's own default says, each error arm names its failure. */
function resultArms({
  returnType: ret,
  human,
  home,
}: OfferedWrite): { name: string; value: Expression }[] {
  if (!ret || ret.alternatives.length === 0) return [];
  const arm = (variant: TypeRef | TypeAtom, text: string) => ({
    variant: withRecordTarget(cloneTypeHead(variant), home),
    value: callExpr("toast", [{ value: stringLit(text) }]),
  });
  return [
    {
      name: "onResult",
      value: lambda(
        "result",
        variantMatch(nameRefExpr("result"), [
          arm(ret, `${human} succeeded`),
          ...ret.alternatives.map((alt) =>
            arm(alt, `${human} failed: ${humanize(variantName(alt))}`),
          ),
        ]),
      ),
    },
  ];
}

/** `scaffoldWorkflowForm` — scaffolds a workflow's command page body:
 *  `Stack(Breadcrumbs, Heading, Card(WorkflowForm(<Api>.<start>)))`. */
export function scaffoldWorkflowForm(
  wfName: string,
  links: SiteLinks,
  /** The api the page writes through and the start route's name there
   *  (`WorkflowForm { SalesApi.startShip }`). */
  start: { readonly api: string; readonly call: string },
): Expression {
  const wfSlug = snake(wfName);
  return callExpr("Stack", [
    {
      value: callExpr("Breadcrumbs", [
        homeCrumb(links),
        crumb(stringLit("Workflows"), links.workflows()),
        { value: callExpr("Text", [{ value: labelOf(wfName) }]) },
      ]),
    },
    {
      value: callExpr("Heading", [{ value: labelOf(wfName) }, { name: "level", value: intLit(1) }]),
    },
    {
      value: callExpr("Card", [
        {
          value: callExpr("WorkflowForm", [
            { value: memberAccess(nameRefExpr(start.api), start.call) },
            { name: "testid", value: stringLit(`workflow-${wfSlug}`) },
          ]),
        },
      ]),
    },
    { name: "testid", value: stringLit(`workflow-${wfSlug}-page`) },
  ]);
}

/** `scaffoldHome` — the welcome page body: one summary `Card` per non-empty
 *  section (aggregates / workflows).
 *  Counts come from the scaffold macro's gathered inventory. */
export function scaffoldHome(
  counts: { aggregates: number; workflows: number },
  links: SiteLinks,
  /** KPI tiles to render above the summary cards — one entry per aggregate
   *  whose context carries a dashboard projection (`_dashboard-shared.ts`).
   *  Empty ⇒ the welcome page is byte-identical to before, so a system that
   *  never opted into `dashboard` is unchanged. */
  kpis: readonly KpiRow[] = [],
  /** The sidebar's own entries, so the landing page is a LAUNCHER for the
   *  links the shell actually renders (finding C4).  Before this, Home
   *  described the model in metamodel vocabulary — "2 aggregates", "Manage
   *  records of each kind from the sidebar" — which names nothing a user of
   *  the app can look for and goes stale against the sidebar it describes.
   *  Empty ⇒ the summary cards are skipped rather than described in the
   *  abstract. */
  nav: {
    aggregates?: readonly { aggregate: string; label: string }[];
    hasWorkflows?: boolean;
    /** The heading's level: 2 where a frozen frontend renders the page. */
    headingLevel?: number;
  } = {},
): Expression {
  const cards: Array<{ value: Expression }> = [];
  /** One launcher card: the sidebar's own label, plus the link it points at. */
  const launcher = (
    label: Expression,
    linkText: string,
    to: ReturnType<SiteLinks["to"]>,
  ): { value: Expression } => ({
    value: callExpr("Card", [
      {
        value: callExpr("Heading", [{ value: label }, { name: "level", value: intLit(4) }]),
      },
      {
        value: callExpr("Anchor", [{ value: stringLit(linkText) }, to]),
      },
    ]),
  });
  for (const agg of nav.aggregates ?? []) {
    cards.push(
      launcher(
        otherNameOf(agg.aggregate),
        `Open ${agg.label.toLowerCase()} →`,
        links.to([plural(agg.aggregate), "List"]),
      ),
    );
  }
  if (counts.workflows > 0 && (nav.hasWorkflows ?? true)) {
    cards.push(launcher(stringLit("Workflows"), "Open workflows →", links.to(["WorkflowsIndex"])));
  }
  const children: Array<{ name?: string; value: Expression }> = [
    {
      value: callExpr("Heading", [
        { value: stringLit("Welcome") },
        { name: "level", value: intLit(nav.headingLevel ?? 1) },
      ]),
    },
    {
      value: callExpr("Text", [
        {
          value: stringLit(
            cards.length > 0
              ? "Pick a section from the sidebar to start, or jump straight in below."
              : "Pick a section from the sidebar to start.",
          ),
        },
      ]),
    },
    ...kpis.map((k) => ({ value: kpiRow(k) })),
    { value: callExpr("Stack", cards) },
  ];
  children.push({ name: "testid", value: stringLit("home") });
  return callExpr("Stack", children);
}

/** The figures of one aggregate on the landing page. */
export interface KpiRow {
  readonly aggregate: string;
  /** The api operation reading the projection (`SalesApi.getOrderTotals()`). */
  readonly route: { readonly api: string; readonly operationId: string };
  /** How the page names the projection (`Sales.OrderTotals` where two contexts have one). */
  readonly of: string;
  readonly fields: readonly string[];
}

/** One aggregate's KPI row: a `QueryView` over its dashboard projection whose
 *  `data:` lambda holds `stats(of: …)`, a `Stat` per figure.
 *
 *  The read is single-record by construction (a singleton projection returns
 *  one object), which `QueryView` derives from the query itself — the body
 *  never spells `single:`. */
function kpiRow(k: KpiRow): Expression {
  const row = "t";
  return callExpr("QueryView", [
    {
      name: "of",
      value: memberAccess(nameRefExpr(k.route.api), k.route.operationId, { call: true, args: [] }),
    },
    // One skeleton per tile, so the row reserves its space instead of popping
    // in — the tiles sit above the fold on the landing page.
    {
      name: "loading",
      value: callExpr("Skeleton", [{ name: "count", value: intLit(k.fields.length) }]),
    },
    {
      name: "data",
      value: lambda(
        row,
        callExpr("Group", [
          {
            value: callExpr("stats", [
              { name: "of", value: nameRefExpr(k.of) },
              { name: "from", value: nameRefExpr(row) },
            ]),
          },
          { name: "testid", value: stringLit(`${snake(k.aggregate)}-totals`) },
        ]),
      ),
    },
  ]);
}

/** What `stats(of: …, from: …)` writes: a `Stat` per single value of the projection's
 *  row, "—" where the value or the whole row may be `absent` and is.  The row count is
 *  headed by the plural of the aggregate it counts.  A value shows as it does in a
 *  column; a number or a text is the tile's own text. */
export function statEntries(
  of: Projection,
  /** The aggregate whose rows it counts, by name. */
  counted: string | undefined,
  record: () => Expression,
  absent: boolean,
): readonly MacroEntry[] {
  return apiVisible(propertiesOf(of.members)).flatMap((p) => {
    const kind = columnKindForType(p.type);
    if (!kind) return [];
    const name = String(p.name);
    const read = (): Expression => memberAccess(record(), name);
    // The server answers a masked value as an absent one.
    const optional = !!p.type.optional || p.maskUnless !== undefined;
    const value = figure(read, kind, optional, absent ? record : undefined);
    return {
      field: name,
      value: callExpr("Stat", [
        {
          value:
            name === ROW_COUNT && counted
              ? otherNameOf(counted)
              : stringLit(kpiLabel(name, isTotal(of, name))),
        },
        { value },
      ]),
    };
  });
}

/** The value of a tile, "—" where it, or the `record` it is read from, may be absent and
 *  is.  A number, a text and Yes / No are the tile's own text, in its own size; the rest
 *  are the elements a column shows. */
function figure(
  read: () => Expression,
  kind: ColumnKind,
  optional: boolean,
  record: (() => Expression) | undefined,
): Expression {
  const there = (of: () => Expression, shown: Expression, dash: Expression): Expression =>
    ternaryExpr(binaryExpr(of(), "!=", nullLit()), shown, dash);
  if (kind.tag === "numeric" || kind.tag === "text" || kind.tag === "bool") {
    const dash = () => stringLit("—");
    const text =
      kind.tag === "bool"
        ? ternaryExpr(read(), stringLit("Yes"), stringLit("No"))
        : kind.tag === "numeric" && (optional || record)
          ? textOf(read())
          : read();
    const shown = optional ? there(read, text, dash()) : text;
    return record ? there(record, shown, dash()) : shown;
  }
  // `Money` and `FileLink` show "—" themselves.
  const dashes = kind.tag === "money" || kind.tag === "moneyValue" || kind.tag === "file";
  return present(
    record ?? read,
    !!record,
    present(read, optional && !dashes, typedCell(read, kind)),
  );
}

/** `string(value)`. */
const textOf = (value: Expression): Expression => {
  const node = { $type: "PrimitiveConversion", target: "string", value } as PrimitiveConversion;
  _setContainer(value, node, "value");
  return node;
};

/** Whether the projection adds the figure `name` up: it selects a `sum` or a `count`, or
 *  is named after the sum it folds. */
function isTotal(of: Projection, name: string): boolean {
  const selected = of.selects.find((s) => s.field === name)?.expr;
  const head = selected && isPostfixChain(selected) ? selected.head : undefined;
  return head && isNameRef(head)
    ? head.name === "sum" || head.name === "count"
    : /.Sum$/.test(name);
}

/** The heading of a figure: a `total` reads "Total <field>", without the `Sum` of its
 *  name, any other its own name (the `rowCount` tile is the aggregate's `plural(…)`
 *  name instead). */
function kpiLabel(field: string, total: boolean): string {
  if (!total) return upperFirst(humanize(field).toLowerCase());
  const label = humanize(field.replace(/(?<=.)Sum$/, "")).toLowerCase();
  // A field already named `total` would read "Total total".
  return label.startsWith("total") ? upperFirst(label) : `Total ${label}`;
}

/** `scaffoldWorkflowsIndex` — the workflows index page body: Breadcrumbs +
 *  Heading + one `Card` per workflow. */
export function scaffoldWorkflowsIndex(
  workflows: readonly Workflow[],
  links: SiteLinks,
): Expression {
  const cards = workflows.map((wf) => {
    const slug = snake(wf.name);
    return {
      value: callExpr("Card", [
        {
          value: callExpr("Heading", [
            { value: labelOf(wf.name) },
            { name: "level", value: intLit(4) },
          ]),
        },
        {
          value: callExpr("Anchor", [
            { value: stringLit("Run →") },
            links.to([`${upperFirst(wf.name)}Workflow`]),
            { name: "testid", value: stringLit(`workflow-${slug}-run`) },
          ]),
        },
        { name: "testid", value: stringLit(`workflow-card-${slug}`) },
      ]),
    };
  });
  return callExpr("Stack", [
    { value: breadcrumbs(links, () => stringLit("Workflows")) },
    {
      value: callExpr("Heading", [
        { value: stringLit("Workflows") },
        { name: "level", value: intLit(1) },
      ]),
    },
    {
      value: callExpr("Text", [
        { value: stringLit("System-level orchestrations.  Pick one to run.") },
      ]),
    },
    { value: callExpr("Stack", cards) },
    { name: "testid", value: stringLit("workflows-index") },
  ]);
}

/** `scaffoldInstanceList` — scaffolds an observable workflow's running-instances
 *  list page body.  The correlation
 *  column links to the instance detail (an `Anchor`, not an `IdLink`), the rest are
 *  `columns(of: …)`; `rowTestid` keys on the correlation field.  A `paged` read
 *  is shown a page at a time, by the page's `pageNum` state. */
export function scaffoldInstanceList(
  wf: Workflow,
  links: SiteLinks,
  api: string,
  paged = false,
  /** How the page names the workflow (`Sales.Checkout` where two contexts have one). */
  of = wf.name,
): Expression {
  const slug = snake(wf.name);
  const humanWf = humanize(wf.name);
  const lowerWf = humanWf.toLowerCase();
  const corr = workflowCorrelation(wf);
  const corrName = corr ? String(corr.name) : "";

  // The link column, then what `columns` writes of the other fields ({@link columnEntries}).
  const cols: Array<{ name?: string; value: Expression }> = corr
    ? [
        {
          value: callExpr("Column", [
            { value: labelOf(wf.name, corrName) },
            {
              value: lambda(
                "i",
                callExpr("Anchor", [
                  { value: memberAccess(nameRefExpr("i"), corrName) },
                  links.to(
                    [`${upperFirst(wf.name)}InstanceDetail`],
                    [memberAccess(nameRefExpr("i"), corrName)],
                  ),
                ]),
              ),
            },
          ]),
        },
        {
          value: callExpr("columns", [
            { name: "of", value: nameRefExpr(of) },
            { name: "except", value: listLit([nameRefExpr(corrName)]) },
          ]),
        },
      ]
    : [];

  const table = callExpr("Table", [
    ...cols,
    {
      name: "rows",
      value: paged ? memberAccess(nameRefExpr("rows"), "items") : nameRefExpr("rows"),
    },
    ...(paged
      ? [
          { name: "page", value: nameRefExpr("pageNum") },
          { name: "serverPaged", value: boolLit(true) },
          { name: "totalPages", value: memberAccess(nameRefExpr("rows"), "totalPages") },
        ]
      : []),
    { name: "striped", value: boolLit(true) },
    { name: "highlight", value: boolLit(true) },
    { name: "sticky", value: boolLit(true) },
    // ES-workflow instances carry no `id`: the correlation field is the stream
    // key, unique per instance and already the row testid.
    ...(corrName
      ? [{ name: "key", value: lambda("row", memberAccess(nameRefExpr("row"), corrName)) }]
      : []),
    {
      name: "rowTestid",
      value: lambda(
        "row",
        binaryExpr(
          stringLit(`${slug}-instances-row-`),
          "+",
          memberAccess(nameRefExpr("row"), corrName),
        ),
      ),
    },
  ]);

  return callExpr("Stack", [
    {
      value: callExpr("Breadcrumbs", [
        homeCrumb(links),
        { value: callExpr("Text", [{ value: stringLit("Workflows") }]) },
        { value: callExpr("Text", [{ value: stringLit(`${humanWf} instances`) }]) },
      ]),
    },
    {
      value: callExpr("Heading", [
        { value: stringLit(`${humanWf} instances`) },
        { name: "level", value: intLit(1) },
      ]),
    },
    {
      value: callExpr("QueryView", [
        {
          name: "of",
          value: memberAccess(
            nameRefExpr(api),
            camelId(opHandler(instanceListHandlerName(wf.name))),
            {
              call: true,
              namedArgs: paged
                ? [
                    { name: "page", value: nameRefExpr("pageNum") },
                    { name: "pageSize", value: intLit(10) },
                  ]
                : [],
            },
          ),
        },
        ...(paged ? [{ name: "paged", value: boolLit(true) }] : []),
        { name: "loading", value: callExpr("Skeleton", [{ name: "count", value: intLit(5) }]) },
        {
          name: "error",
          value: callExpr("Alert", [{ value: stringLit(`Couldn't load ${lowerWf} instances`) }]),
        },
        {
          name: "empty",
          value: callExpr("Empty", [{ value: stringLit(`No ${lowerWf} instances yet.`) }]),
        },
        { name: "data", value: lambda("rows", callExpr("Paper", [{ value: table }])) },
      ]),
    },
    { name: "testid", value: stringLit(`${slug}-instances-list`) },
  ]);
}

/** `scaffoldInstanceDetails` — scaffolds a workflow instance's detail page body:
 *  an `InstanceView` over the api's instance read. */
export function scaffoldInstanceDetails(wf: Workflow, links: SiteLinks, api: string): Expression {
  const _slug = snake(wf.name);
  const humanWf = humanize(wf.name);

  const view = callExpr("InstanceView", [
    {
      name: "of",
      value: memberAccess(nameRefExpr(api), camelId(opHandler(instanceGetHandlerName(wf.name))), {
        call: true,
        namedArgs: [{ name: "id", value: nameRefExpr("id") }],
      }),
    },
  ]);

  return callExpr("Stack", [
    {
      value: callExpr("Breadcrumbs", [
        homeCrumb(links),
        { value: callExpr("Text", [{ value: stringLit("Workflows") }]) },
        crumb(stringLit(`${humanWf} instances`), links.to([`${upperFirst(wf.name)}InstancesList`])),
        { value: callExpr("Text", [{ value: stringLit("Detail") }]) },
      ]),
    },
    {
      value: callExpr("Heading", [
        { value: stringLit(`${humanWf} instance`) },
        { name: "level", value: intLit(1) },
      ]),
    },
    { value: view },
  ]);
}

/** `scaffoldDetails` — scaffolds an aggregate's read-side Detail section:
 *  `Stack(Breadcrumbs, Heading, QueryView(byId) → Card of field rows + related
 *  cards)`.  Pairs
 *  with `scaffoldOperations` on the Detail page. */
export function scaffoldDetails(
  agg: Aggregate,
  links: SiteLinks,
  opts: { api: string },
): Expression {
  return callExpr("Stack", scaffoldDetailsParts(agg, links, opts));
}

/** Whether the api routes a read of `agg`'s history: `has handlers` writes the
 *  `Get<Agg>History` handler for every aggregate that serves one, and an unfolded
 *  context has it in its source. */
function routesHistory(agg: Aggregate): boolean {
  const ctx = agg.$container as BoundedContext | undefined;
  return (
    ctx !== undefined &&
    aggregateServesHistory(agg) &&
    hasScaffoldHandler(ctx, agg.name, historyHandlerName(agg.name))
  );
}

/** Whether the Detail page of `agg` gets its history a page at a time: in a
 *  context live targets alone serve. */
export function historyPages(
  agg: Aggregate,
  servedLive: ((context: string) => boolean) | undefined,
): boolean {
  return routesHistory(agg) && (servedLive?.((agg.$container as BoundedContext).name) ?? true);
}

/** The history read: the api's route to the context's `Get<Agg>History` handler
 *  (`SalesApi.getOrderHistory(id: id)`). */
function historyRead(agg: Aggregate, api: string, paged: boolean): Expression {
  return memberAccess(nameRefExpr(api), camelId(opHandler(historyHandlerName(agg.name))), {
    call: true,
    namedArgs: [
      { name: "id", value: nameRefExpr("id") },
      ...(paged
        ? [
            { name: "page", value: nameRefExpr(HISTORY_PAGE.state) },
            { name: "pageSize", value: intLit(HISTORY_PAGE_SIZE) },
          ]
        : []),
    ],
  });
}

/** The state field and actions of a Detail page whose History section pages
 *  (`scaffoldHistorySection`). */
export const HISTORY_PAGE = {
  state: "historyPage",
  back: "historyBack",
  next: "historyNext",
} as const;

/** How many entries a page of the History section shows. */
const HISTORY_PAGE_SIZE = 20;

/** The Detail page's History section — a framed `Timeline` over the derived
 *  `history(id)` read (docs/audit.md).
 *
 *  A page-level sibling of the record `QueryView`, not a child of its `data`
 *  lambda: the trail is keyed by the route `id`, not by the loaded record, so
 *  it neither needs nor should wait for the entity read.  The `QueryView`
 *  wrapper is what gives it the same loading / error / empty arms every other
 *  scaffolded read has — an audit trail that silently renders nothing while
 *  in-flight reads as "this entity was never touched", which is a lie. */
function scaffoldHistorySection(
  agg: Aggregate,
  api: string,
  /** The read answers a page of the trail (`AuditEntry paged`), so the section
   *  shows one page at a time. */
  paged = false,
): Expression {
  const slug = routeSegmentFor(agg.name);
  const timeline = callExpr("Timeline", [
    {
      name: "of",
      value: paged ? memberAccess(nameRefExpr("entries"), "items") : nameRefExpr("entries"),
    },
    { name: "testid", value: stringLit(`${slug}-detail-history-timeline`) },
  ]);
  const page = (): Expression => nameRefExpr(HISTORY_PAGE.state);
  const step = (label: string, action: string, disabled: Expression, id: string): Expression =>
    callExpr("Button", [
      { value: stringLit(label) },
      { name: "onClick", value: nameRefExpr(action) },
      { name: "disabled", value: disabled },
      { name: "emphasis", value: stringLit("secondary") },
      { name: "testid", value: stringLit(`${slug}-detail-history-${id}`) },
    ]);
  const shown = paged
    ? callExpr("Stack", [
        { value: timeline },
        {
          value: ternaryExpr(
            binaryExpr(memberAccess(nameRefExpr("entries"), "totalPages"), ">", intLit(1)),
            callExpr("Group", [
              {
                value: step(
                  "Previous",
                  HISTORY_PAGE.back,
                  binaryExpr(page(), "<=", intLit(1)),
                  "previous",
                ),
              },
              {
                value: step(
                  "Next",
                  HISTORY_PAGE.next,
                  binaryExpr(page(), ">=", memberAccess(nameRefExpr("entries"), "totalPages")),
                  "next",
                ),
              },
            ]),
            nullLit(),
          ),
        },
      ])
    : timeline;
  const framed = (content: Expression): Expression =>
    callExpr("Card", [
      {
        value: callExpr("Stack", [
          {
            value: callExpr("Heading", [
              { value: stringLit("History") },
              { name: "level", value: intLit(4) },
            ]),
          },
          { value: content },
        ]),
      },
      { name: "testid", value: stringLit(`${slug}-detail-history`) },
    ]);
  // The paged read is refused (403) to a caller without the grant, who sees no
  // section at all: the card and its heading sit inside the arms that show
  // them, and `forbidden:` and `loading:` have neither.
  const arm = (content: Expression): Expression => (paged ? framed(content) : content);
  const view = callExpr("QueryView", [
    { name: "of", value: historyRead(agg, api, paged) },
    ...(paged ? [{ name: "paged", value: boolLit(true) }] : []),
    { name: "loading", value: callExpr("Skeleton", [{ name: "count", value: intLit(3) }]) },
    {
      name: "error",
      value: arm(callExpr("Alert", [{ value: stringLit("Couldn't load history") }])),
    },
    ...(paged ? [{ name: "forbidden", value: nullLit() }] : []),
    {
      name: "empty",
      value: arm(
        callExpr("Alert", [
          { value: stringLit("No history yet.") },
          { name: "color", value: stringLit("yellow") },
        ]),
      ),
    },
    { name: "data", value: lambda("entries", arm(shown)) },
  ]);
  return paged ? view : framed(view);
}

/** The Detail read-section's `Stack` children — `[Breadcrumbs, Heading,
 *  QueryView]`, plus a History section for an audited aggregate.  Exposed
 *  separately so the Detail page can *flatten* them into
 *  its outer `Stack` alongside the operation modals (flattened into the page Stack rather than nested). */
export function scaffoldDetailsParts(
  agg: Aggregate,
  links: SiteLinks,
  opts: {
    /** The api the page reads through (`pages(of: [SalesApi])`): the record is
     *  read as `SalesApi.getOrderById(id: id)`. */
    api: string;
    /** How the page names the aggregate (`Sales.Order` where two contexts have one). */
    of?: string;
    /** Offer what these apis route on the record. */
    via?: readonly string[];
    /** The api's history route answers a page (`historyPages`): the History
     *  section reads one page and steps through them. */
    pagedHistory?: boolean;
  },
): Array<{ name?: string; value: Expression }> {
  const humanAgg = humanize(agg.name);
  const lowerAgg = humanAgg.toLowerCase();
  const cellVar = "data";

  // The heading, and with it the browser tab, is the record's own name where the
  // model gives it one that every reader of the page is answered.  The card below
  // then leaves it out.
  const named = alwaysAnsweredLabel(agg);
  const ofRecord = (macro: "fields" | "cards"): Expression =>
    callExpr(macro, [
      { name: "of", value: nameRefExpr(opts.of ?? agg.name) },
      { name: "from", value: nameRefExpr(cellVar) },
      ...(named && macro === "fields"
        ? [{ name: "except", value: listLit([nameRefExpr(named)]) }]
        : []),
    ]);
  const card = callExpr("Card", [
    {
      value: callExpr("Stack", [{ value: ofRecord("fields") }]),
    },
  ]);
  // The actions stand INSIDE the `data` lambda (below the record card, only once the
  // record loads), so their forms seed from the loaded record.
  const dataExtras: Expression[] = [ofRecord("cards")];
  if (opts.via)
    dataExtras.push(
      callExpr("actions", [
        { name: "of", value: nameRefExpr(opts.of ?? agg.name) },
        { name: "via", value: listLit(opts.via.map((api) => nameRefExpr(api))) },
        { name: "id", value: nameRefExpr("id") },
        { name: "from", value: nameRefExpr(cellVar) },
      ]),
    );
  const heading = (text: Expression): Expression =>
    callExpr("Heading", [{ value: text }, { name: "level", value: intLit(1) }]);
  const ownHeading = named ? [heading(memberAccess(nameRefExpr(cellVar), named))] : [];
  const dataBody = callExpr(
    "Stack",
    [...ownHeading, card, ...dataExtras].map((value) => ({ value })),
  );

  return [
    {
      value: callExpr("Breadcrumbs", [
        homeCrumb(links),
        crumb(otherNameOf(agg.name), links.to([plural(agg.name), "List"])),
        { value: callExpr("Text", [{ value: stringLit("Detail") }]) },
      ]),
    },
    ...(named ? [] : [{ value: heading(stringLit(`${humanAgg} detail`)) }]),
    {
      value: callExpr("QueryView", [
        {
          name: "of",
          value: memberAccess(nameRefExpr(opts.api), camelId(opGetById(agg.name)), {
            call: true,
            namedArgs: [{ name: "id", value: nameRefExpr("id") }],
          }),
        },
        { name: "single", value: boolLit(true) },
        { name: "loading", value: callExpr("Skeleton", [{ name: "count", value: intLit(3) }]) },
        {
          name: "error",
          value: callExpr("Alert", [{ value: stringLit(`Couldn't load ${lowerAgg}`) }]),
        },
        {
          name: "empty",
          value: callExpr("Alert", [
            { value: stringLit(`No ${lowerAgg} matches that id.`) },
            { name: "color", value: stringLit("yellow") },
          ]),
        },
        { name: "data", value: lambda(cellVar, dataBody) },
      ]),
    },
    // The audit trail, for an aggregate whose history the api routes.
    ...(routesHistory(agg)
      ? [{ value: scaffoldHistorySection(agg, opts.api, opts.pagedHistory) }]
      : []),
  ];
}

/** One entry a page macro writes, and the member of the declaration it shows. */
export interface MacroEntry {
  readonly field: string;
  readonly value: Expression;
}

/** One thing a Detail page shows of a record: a line of the record's own card
 *  (`fields`), or a card below it (`cards`). */
interface ShownEntry extends MacroEntry {
  readonly place: "fields" | "cards";
}

/** How a page names an entity part. */
type SpellPart = (part: EntityPart) => string;

/** Everything a Detail page shows of an `agg` record, each member in the one
 *  place it has there: a value as a `KeyValueRow` (a value object as one per leaf,
 *  a string list as one), and a part or any other list as a `Card`.  Fields first,
 *  then derived values, then what the record contains.  The record is what
 *  `record` reads. */
function shownEntries(
  agg: Aggregate,
  record: () => Expression,
  spell: SpellPart,
  /** The record itself may be absent: each line and card then says so. */
  absent: boolean,
): ShownEntry[] {
  const slug = routeSegmentFor(agg.name);
  const out: ShownEntry[] = [];
  const row = (field: string, value: Expression) =>
    out.push({ field, place: "fields", value: absent ? guardedLine(value, record) : value });
  const card = (field: string, value: Expression) => out.push({ field, place: "cards", value });
  for (const f of userFacingProperties(agg)) {
    const name = String(f.name);
    // A field typed on an entity part (`lines: QuoteLine[]`) is a part on the
    // wire, as `contains lines: QuoteLine[]` is, and shows as the same card.
    const part = entityPartTarget(f.type);
    if (part) {
      const { array, optional } = f.type;
      const held = { name, collection: !!array, optional: !!optional || absent };
      card(name, relatedCard(agg.name, held, part, record, slug, spell));
      continue;
    }
    if (f.type.array) {
      const shown = collectionDetail(agg.name, f, record, slug, absent);
      if (shown?.row) row(name, shown.row);
      if (shown?.card) card(name, shown.card);
      continue;
    }
    const vo = valueObjectTarget(f.type);
    if (vo) {
      const [first, ...rest] = valueObjectRows(fieldRead(f, record), humanize(name), vo);
      if (first)
        row(
          name,
          reshown(first.value, (v) => withLineage(f, v, record, slug)),
        );
      for (const leaf of rest) row(name, leaf.value);
      continue;
    }
    const kind = kindForType(f.type, true)!; // non-array, VO handled above ⇒ always a cell
    const read = fieldRead(f, record);
    const optional = !!f.type.optional || f.maskUnless !== undefined;
    const cell = present(read, optional && needsDash(kind), typedCell(read, kind));
    const valueCell = withLineage(f, cell, record, slug);
    row(
      name,
      callExpr("KeyValueRow", [
        { value: labelOf(agg.name, name) },
        { value: valueCell },
        { name: "testid", value: stringLit(`${slug}-detail-${name}`) },
      ]),
    );
  }

  // Derived values ride the read wire shape after the declared fields
  // (`wireShape`: id, properties, containments, derived), so the loaded record
  // carries them.  They render read-only, after the stored fields, typed like
  // any other cell; a value-object / collection derived has no scalar cell
  // and stays off the card, as a value-object property does on the list.
  for (const d of derivedPropsOf(agg)) {
    const kind = columnKindForType(d.type);
    if (!kind) continue;
    const name = String(d.name);
    const read = () => memberAccess(record(), name);
    const optional = !!d.type.optional || readsMasked(agg, name);
    row(
      name,
      callExpr("KeyValueRow", [
        { value: labelOf(agg.name, name) },
        { value: present(read, optional && needsDash(kind), typedCell(read, kind)) },
        { name: "testid", value: stringLit(`${slug}-detail-${name}`) },
      ]),
    );
  }

  for (const c of containmentsOf(agg.members)) {
    const part = c.partType.ref;
    if (!part) continue;
    const held = { name: c.name, collection: !!c.collection, optional: !!c.optional || absent };
    card(c.name, relatedCard(agg.name, held, part, record, slug, spell));
  }

  return out;
}

/** How the Detail page shows an array field.  String items read as one joined
 *  `KeyValueRow` (`join` takes a string collection); any other element — a
 *  number, an enum, a reference, a value object, money, a date-time, a file —
 *  is a `Card` framing a `Table` with one row per item, each cell typed as a
 *  scalar field of that type is (a value object flattens into its leaf
 *  columns, as a part's does).  An absent list reads "—". */
function collectionDetail(
  aggName: string,
  f: Property,
  record: () => Expression,
  slug: string,
  absent: boolean,
): { row?: Expression; card?: Expression } | undefined {
  const name = String(f.name);
  const items = fieldRead(f, record);
  const element = { ...f.type, array: false } as TypeRef;
  const vo = valueObjectTarget(element);
  const kind = vo ? null : kindForType(element, false);
  if (!vo && !kind) return undefined;
  const base = element.base;
  if (base.$type === "PrimitiveType" && base.name === "string") {
    return {
      row: callExpr("KeyValueRow", [
        { value: labelOf(aggName, name) },
        { value: withLineage(f, joinedText(items, !!f.type.optional), record, slug) },
        { name: "testid", value: stringLit(`${slug}-detail-${name}`) },
      ]),
    };
  }
  const columns: PartColumn[] = vo
    ? valueObjectColumns((row) => row(), humanize(name), vo)
    : [{ label: labelOf(aggName, name), cell: (row) => typedCell(row, kind!) }];
  const table = present(items, !!f.type.optional || absent, tableOf(columns, items()));
  const heading = callExpr("Heading", [
    { value: labelOf(aggName, name) },
    { name: "level", value: intLit(4) },
  ]);
  return {
    card: callExpr("Card", [
      {
        value: callExpr("Stack", [
          { value: withLineage(f, heading, record, slug) },
          { value: table },
        ]),
      },
      { name: "testid", value: stringLit(`${slug}-detail-${snake(name)}`) },
    ]),
  };
}

/** `shown`, and beside it, for a `provenanced` field, the "?" disclosure over the
 *  lineage its wire carrier holds. */
function withLineage(
  f: Property,
  shown: Expression,
  record: () => Expression,
  slug: string,
): Expression {
  if (!f.provenanced) return shown;
  const name = String(f.name);
  return callExpr("Group", [
    { value: shown },
    {
      value: callExpr("ProvenanceInfo", [
        { name: "of", value: record() },
        { name: "field", value: stringLit(name) },
        { name: "testid", value: stringLit(`${slug}-detail-${name}-prov`) },
      ]),
    },
  ]);
}

/** The line `row` of a record that may be absent. */
function guardedLine(row: Expression, record: () => Expression): Expression {
  return reshown(row, (value) => present(record, true, value));
}

/** The `KeyValueRow` `row` with its value shown as `show` makes it. */
function reshown(row: Expression, show: (value: Expression) => Expression): Expression {
  const value = (row as BuilderCall).entries.filter((e) => e.name === undefined)[1]!;
  value.value = show(value.value);
  _setContainer(value.value, value, "value");
  return row;
}

/** Reads `f`'s value off the `holder` record.  A `provenanced` field's wire is the
 *  carrier `{ value, lineage }`, so its value is one member further. */
function fieldRead(f: Property, holder: () => Expression): () => Expression {
  const member = (): Expression => memberAccess(holder(), String(f.name));
  return f.provenanced ? () => memberAccess(member(), PROVENANCE_VALUE_FIELD) : member;
}

/** `shown`, or "—" where the optional value `read` names is absent. */
function present(read: () => Expression, optional: boolean, shown: Expression): Expression {
  return optional
    ? ternaryExpr(
        binaryExpr(read(), "!=", nullLit()),
        shown,
        callExpr("Text", [{ value: stringLit("—") }]),
      )
    : shown;
}

/** Whether a cell of `kind` shows nothing for an absent value: a text, a number or
 *  an enum.  The other cells show "—" themselves. */
const needsDash = (kind: ColumnKind): boolean =>
  kind.tag === "text" || kind.tag === "numeric" || kind.tag === "enum";

/** The items of a string list in one line. */
function joinedText(read: () => Expression, optional: boolean): Expression {
  const joined = memberAccess(read(), "join", { call: true, args: [stringLit(", ")] });
  const value = optional
    ? ternaryExpr(binaryExpr(read(), "==", nullLit()), stringLit("—"), joined)
    : joined;
  return callExpr("Text", [{ value }]);
}

const columnOf = (col: PartColumn): Expression =>
  callExpr("Column", [
    { value: col.label },
    {
      value: lambda(
        "row",
        col.cell(() => nameRefExpr("row")),
      ),
    },
  ]);

const lineOf = (col: PartColumn, record: () => Expression): Expression =>
  callExpr("KeyValueRow", [{ value: col.label }, { value: col.cell(record) }]);

/** A `Table` with one row per item of `rows`. */
function tableOf(columns: readonly PartColumn[], rows: Expression): Expression {
  return callExpr("Table", [
    ...columns.map((col) => ({ value: columnOf(col) })),
    { name: "rows", value: rows },
    { name: "striped", value: boolLit(true) },
  ]);
}

/** One labelled line per column of a single record. */
function linesOf(columns: readonly PartColumn[], record: () => Expression): Expression {
  return callExpr(
    "Stack",
    columns.map((col) => ({ value: lineOf(col, record) })),
  );
}

/** A list inside a part or a value object, in the one cell it has there: strings
 *  joined, other scalars one under the other, value objects as a table. */
function listCell(read: () => Expression, type: TypeRef): Expression {
  const element = { ...type, array: false, optional: false } as TypeRef;
  const optional = !!type.optional;
  const base = element.base;
  if (base.$type === "PrimitiveType" && base.name === "string") return joinedText(read, optional);
  const vo = valueObjectTarget(element);
  const shown = vo
    ? tableOf(
        valueObjectColumns((row) => row(), "", vo),
        read(),
      )
    : callExpr("Stack", [
        {
          value: callExpr("For", [
            { name: "each", value: read() },
            {
              value: lambda(
                "item",
                typedCell(() => nameRefExpr("item"), kindForType(element, true)!),
              ),
            },
          ]),
        },
      ]);
  return present(read, optional, shown);
}

/** One related-entity `Card` for a containment — a framed `Table` over the
 *  collection, or a labelled `KeyValueRow` stack for a single part. */
function relatedCard(
  aggName: string,
  c: { name: string; collection: boolean; optional: boolean },
  part: EntityPart,
  record: () => Expression,
  slug: string,
  spell: SpellPart,
): Expression {
  const heading = callExpr("Heading", [
    { value: labelOf(aggName, c.name) },
    { name: "level", value: intLit(4) },
  ]);
  const testid = { name: "testid", value: stringLit(`${slug}-detail-${snake(c.name)}`) };
  const read = (): Expression => memberAccess(record(), c.name);
  const of = { name: "of", value: nameRefExpr(spell(part)) };
  const shown = c.collection
    ? callExpr("Table", [
        { value: callExpr("columns", [of]) },
        { name: "rows", value: read() },
        { name: "striped", value: boolLit(true) },
        { name: "highlight", value: boolLit(true) },
      ])
    : callExpr("Stack", [{ value: callExpr("fields", [of, { name: "from", value: read() }]) }]);
  return callExpr("Card", [
    {
      value: callExpr("Stack", [{ value: heading }, { value: present(read, c.optional, shown) }]),
    },
    testid,
  ]);
}

/** The columns an entity part shows, in declaration order: one per scalar
 *  field (the list-column dispatch), and one per leaf of a value-object field,
 *  labelled "<Field> <Leaf>" and read through the field — the same flattening
 *  the parent's detail card gives a value object (`valueObjectRows`).  A list
 *  is one cell (`listCell`), and so is a part inside the part. */
function partColumns(part: EntityPart, around: readonly EntityPart[] = []): PartColumn[] {
  const out: PartColumn[] = [];
  const nested = (
    held: { name: string; collection: boolean; optional: boolean },
    inner: EntityPart | undefined,
  ): void => {
    if (!inner || inner === part || around.includes(inner)) return;
    const columns = partColumns(inner, [...around, part]);
    out.push({
      field: held.name,
      label: labelOf(part.name, held.name),
      cell: (row) => {
        const read = (): Expression => memberAccess(row(), held.name);
        const shown = held.collection ? tableOf(columns, read()) : linesOf(columns, read);
        return present(read, held.optional, shown);
      },
    });
  };
  for (const p of apiVisible(propertiesOf(part.members))) {
    const name = String(p.name);
    const { array, optional } = p.type;
    const inner = entityPartTarget(p.type);
    if (inner) {
      nested({ name, collection: !!array, optional: !!optional }, inner);
      continue;
    }
    if (array) {
      out.push({
        field: name,
        label: labelOf(part.name, name),
        cell: (row) => listCell(fieldRead(p, row), p.type),
      });
      continue;
    }
    const vo = valueObjectTarget(p.type);
    if (vo) {
      for (const col of valueObjectColumns((row) => fieldRead(p, row)(), humanize(name), vo))
        out.push({ ...col, field: name });
      continue;
    }
    for (const col of columnsFromProperties([p])) {
      out.push({
        field: col.name,
        label: labelOf(part.name, col.name),
        cell: (row) =>
          typedCell(
            () =>
              col.provenanced
                ? memberAccess(memberAccess(row(), col.name), PROVENANCE_VALUE_FIELD)
                : memberAccess(row(), col.name),
            col.kind,
          ),
      });
    }
  }
  for (const c of containmentsOf(part.members))
    nested({ name: c.name, collection: !!c.collection, optional: !!c.optional }, c.partType.ref);
  return out;
}

interface PartColumn {
  /** The member of the part it shows; absent on a value object's own columns. */
  field?: string;
  label: Expression;
  /** The cell over a row/part receiver. */
  cell: (receiver: () => Expression) => Expression;
}

function valueObjectColumns(
  read: (receiver: () => Expression) => Expression,
  labelPrefix: string,
  vo: ValueObject,
): PartColumn[] {
  const out: PartColumn[] = [];
  for (const lf of apiVisible(propertiesOf(vo.members))) {
    const name = String(lf.name);
    const label = `${labelPrefix} ${humanize(name)}`.trim();
    if (lf.type.array) {
      out.push({
        label: stringLit(label),
        cell: (row) => listCell(() => memberAccess(read(row), name), lf.type),
      });
      continue;
    }
    const nested = valueObjectTarget(lf.type);
    if (nested) {
      out.push(...valueObjectColumns((row) => memberAccess(read(row), name), label, nested));
      continue;
    }
    const kind = kindForType(lf.type, true)!;
    out.push({
      label: stringLit(label),
      cell: (row) => typedCell(() => memberAccess(read(row), name), kind),
    });
  }
  return out;
}

/** Flatten a value-object field into labelled leaf rows, recursing through
 *  nested value objects.  AST twin of `valueObjectRows`; the VO is resolved
 *  straight off the field's type cross-reference. */
function valueObjectRows(
  receiver: () => Expression,
  labelPrefix: string,
  vo: ValueObject,
): Array<{ name?: string; value: Expression }> {
  const out: Array<{ name?: string; value: Expression }> = [];
  for (const lf of apiVisible(propertiesOf(vo.members))) {
    const name = String(lf.name);
    const label = `${labelPrefix} ${humanize(name)}`;
    if (lf.type.array) {
      out.push({
        value: callExpr("KeyValueRow", [
          { value: stringLit(label) },
          { value: listCell(() => memberAccess(receiver(), name), lf.type) },
        ]),
      });
      continue;
    }
    const nested = valueObjectTarget(lf.type);
    if (nested) {
      out.push(...valueObjectRows(() => memberAccess(receiver(), name), label, nested));
      continue;
    }
    const kind = kindForType(lf.type, true)!;
    out.push({
      value: callExpr("KeyValueRow", [
        { value: stringLit(label) },
        { value: typedCell(() => memberAccess(receiver(), name), kind) },
      ]),
    });
  }
  return out;
}

/** The entity part `type` names (a single part or a collection of them). */
function entityPartTarget(type: TypeRef): EntityPart | undefined {
  const base = type.base;
  if (base.$type !== "NamedType") return undefined;
  const ref = base.target.ref;
  return ref?.$type === "EntityPart" ? ref : undefined;
}

/** The `ValueObject` a field's type points at, or `undefined` when it isn't a
 *  value-object reference, or is a `Money` shown as one cell. */
function valueObjectTarget(type: TypeRef): ValueObject | undefined {
  if (type.array || isMoneyTypeRef(type)) return undefined;
  const base = type.base;
  if (base.$type !== "NamedType") return undefined;
  const ref = base.target.ref;
  return ref?.$type === "ValueObject" ? ref : undefined;
}

/** Whether `wf` keeps instances a page can show. */
export const keepsInstances = (wf: Workflow): boolean => workflowCorrelation(wf) !== undefined;

/** A workflow's correlation field — the single id-shaped state property — or
 *  `undefined` when absent/ambiguous (no persisted instance, matching the
 *  enrichment gate). */
function workflowCorrelation(wf: Workflow): Property | undefined {
  const idProps = propertiesOf(wf.members).filter(isCorrelationCandidate);
  return idProps.length === 1 ? idProps[0] : undefined;
}

/** A workflow's persisted-instance properties in wire-shape order — the
 *  correlation field first (the `token`), then the remaining state fields a
 *  read discloses, in declaration order.  Twin of `workflowInstanceWire`; no correlation ⇒ no
 *  instance shape (empty).  Shared by the instance builders. */
function workflowInstanceProperties(wf: Workflow): Property[] {
  const corr = workflowCorrelation(wf);
  if (!corr) return [];
  return [corr, ...apiVisible(propertiesOf(wf.members)).filter((p) => p.name !== corr.name)];
}

/** The display dispatch a list/table column renders through — the
 *  column's type switch, resolved from the aggregate's AST at
 *  scaffold time (see `scalarColumnsForAggregate`) so the builder stays
 *  data-only. */
export type ColumnKind =
  | { tag: "id"; targetName: string }
  | { tag: "datetime" }
  | { tag: "bool"; optional?: boolean }
  | { tag: "numeric" } // decimal / int / long — bare text (plain numbers client-side)
  | { tag: "money" } // money — a decimal.js Decimal client-side, needs the Money formatter
  | { tag: "moneyValue" } // the built-in `Money` value object (amount + currency)
  | { tag: "enum" }
  | { tag: "file" } // File (required or optional) — a `FileLink` download anchor
  //                   (`<a href={ref.url} download>{ref.key}</a>`).  A raw `File`
  //                   is the FileRef object, not a ReactNode; `FileLink` renders
  //                   the anchor and null-guards optional `File?` to an em-dash.
  | { tag: "text" }; // string / guid / json / fallback

export interface ScaffoldColumn {
  name: string;
  kind: ColumnKind;
  /** The property is declared `provenanced`, so its WIRE value is the
   *  `Provenanced<T>` carrier `{ value, lineage }` (M-T6.12) — the cell reads
   *  `<row>.<field>.value`, not `<row>.<field>` (which would render the whole
   *  carrier object). */
  provenanced?: boolean;
  /** The column is on the server's `?sort=` whitelist (`sortableFields`,
   *  src/ir/util/sortable-fields.ts), so a SERVER-paged list may mark it
   *  `sortable:`.  See `serverSortable`. */
  serverSortable?: boolean;
}

/** A type-dispatched cell renderer rooted at an arbitrary receiver — the
 *  type-dispatched cell: ids link, datetimes format, bools render
 *  a Yes/No ternary, enums badge, everything else is plain `Text`.  `receiver`
 *  is a thunk so each call builds fresh AST nodes. */
function typedCell(receiver: () => Expression, kind: ColumnKind): Expression {
  switch (kind.tag) {
    case "id":
      return callExpr("IdLink", [
        { value: receiver() },
        { name: "of", value: nameRefExpr(kind.targetName) },
      ]);
    case "datetime":
      return callExpr("DateDisplay", [{ value: receiver() }]);
    case "bool": {
      // An optional bool is `bool?`, which a ternary condition does not take, and
      // "not set" is neither answer: compare, and dash the absent case.
      const value = kind.optional
        ? ternaryExpr(
            binaryExpr(receiver(), "==", boolLit(true)),
            stringLit("Yes"),
            ternaryExpr(
              binaryExpr(receiver(), "==", boolLit(false)),
              stringLit("No"),
              stringLit("—"),
            ),
          )
        : ternaryExpr(receiver(), stringLit("Yes"), stringLit("No"));
      return callExpr("Text", [{ value }]);
    }
    case "enum":
      return callExpr("EnumBadge", [{ value: receiver() }]);
    case "money":
      // `money` is a decimal.js Decimal client-side — the `Money` primitive's
      // `MoneyValue` helper formats it (accepts the Decimal structurally);
      // rendering it as a bare React child would be a tsc error + runtime crash.
      return callExpr("Money", [{ value: receiver() }]);
    case "moneyValue":
      // `Money(m)` over the built-in value object shows its amount with its own
      // currency, and a dash for an absent one.
      return callExpr("Money", [{ value: receiver() }]);
    case "file":
      // A `File` field is the FileRef object `{ url, key, contentType, size }` —
      // rendering it directly is a non-ReactNode tsc error.  `FileLink` renders a
      // clickable download `<a href={ref.url} download>{ref.key}</a>`, null-guarded
      // so an optional `File?` (null) shows an em-dash instead of a broken anchor.
      return callExpr("FileLink", [{ value: receiver() }]);
    default: // "numeric" | "text"
      return callExpr("Text", [{ value: receiver() }]);
  }
}

/** One table cell accessor `<rowVar>.<field>`, dispatched by type.  A
 *  `provenanced` column reads through the wire carrier's `value` member. */
function columnAccessor(
  fieldName: string,
  kind: ColumnKind,
  rowVar: string,
  provenanced = false,
): Expression {
  return typedCell(
    () =>
      provenanced
        ? memberAccess(memberAccess(nameRefExpr(rowVar), fieldName), PROVENANCE_VALUE_FIELD)
        : memberAccess(nameRefExpr(rowVar), fieldName),
    kind,
  );
}

/** Resolve an aggregate's scalar list columns from its AST — one `ScaffoldColumn`
 *  per non-array `Property`, dispatched by the field's resolved type, skipping
 *  value-object fields (no scalar cell).  It computes, at macro time from the
 *  aggregate's AST, the column kinds a list page needs:
 *  the type kinds it needs (id target, primitive name, enum-vs-VO) are all
 *  reachable through the post-link cross-references. */
export function scalarColumnsForAggregate(agg: Aggregate): ScaffoldColumn[] {
  return columnsFromProperties(userFacingProperties(agg));
}

/** One `ScaffoldColumn` per displayable property — dispatched by type, skipping
 *  value-objects/arrays (the built-in `Money` is one cell).  Drives the aggregate-list columns. */
function columnsFromProperties(props: readonly Property[]): ScaffoldColumn[] {
  const out: ScaffoldColumn[] = [];
  for (const p of props) {
    const kind = columnKindForType(p.type);
    if (kind)
      out.push({
        name: String(p.name),
        kind,
        provenanced: !!p.provenanced,
        serverSortable: serverSortable(p),
      });
  }
  return out;
}

function propertiesOf(members: readonly { $type: string }[]): Property[] {
  return members.filter((m): m is Property => m.$type === "Property");
}

/** Whether the type of a member is written.  Of `note: }` the parser makes a field with
 *  none and reports it; a page has nothing to show it as. */
const isTyped = (m: { readonly type?: TypeRef }): boolean => m.type !== undefined;

/** The parts among `members`, without the ones whose type is still to be written. */
function containmentsOf(members: readonly { $type: string }[]): Containment[] {
  return members.filter(
    (m): m is Containment => m.$type === "Containment" && !!(m as Containment).partType,
  );
}

/** The getters of `agg`, inherited ones first, as its response carries them. */
function derivedPropsOf(agg: Aggregate): DerivedProp[] {
  return [
    ...inheritedDerived(agg),
    ...agg.members.filter((m): m is DerivedProp => m.$type === "DerivedProp"),
  ].filter(isTyped);
}

/** The most columns a scaffolded LIST shows beside its label column.  The list
 *  is a scanning surface: past a handful of columns the table scrolls sideways
 *  and the row stops reading as one record.  The Detail page keeps every
 *  field, so capping here hides nothing that is not one click away. */
const MAX_LIST_COLUMNS = 6;

/** The capability-stamped audit fields a list leaves out.  `updatedAt` and the
 *  two principal ids are bookkeeping — the principal id is not even navigable
 *  (`kindForType`) — while `createdAt` stays, because "when was this opened" is
 *  something a list is sorted and scanned by. */
const AUDIT_LIST_HIDDEN: ReadonlySet<string> = new Set(["updatedAt", "createdBy", "updatedBy"]);

/** The column that names a row and links to its Detail page.  `derived` says
 *  whether it is a `derived` value (not a stored column, so not on the
 *  server's `?sort=` whitelist) or a stored property. */
export interface ListLabel {
  name: string;
  derived: boolean;
  /** The one stored field a derived label reads (`display = name` → `name`),
   *  which orders rows the same way the label does — so the label column sorts
   *  by it.  Absent when the label reads zero or several fields. */
  sortField?: string;
  /** Whether the server's `?sort=` whitelist accepts `sortField`. */
  sortFieldServerSortable?: boolean;
  /** A mask may hide it, so its link needs a text of its own. */
  maskable?: boolean;
}

/** What a scaffolded list renders: the label column (when the aggregate has a
 *  natural one) and the data columns beside it. */
export interface ListShape {
  label?: ListLabel;
  /** Every field with a cell, as `columns(of: …)` writes them. */
  columns: ScaffoldColumn[];
  /** The ones a scaffolded list names in `except:`. */
  leftOut: readonly string[];
}

/** The scaffolded list's columns, derived from the aggregate alone.
 *
 *  - The LABEL is the aggregate's `derived display: string` — the name the
 *    author already gave a record for every `X id` picker and reference
 *    label.  The label cell links to the Detail page, so a list with a label
 *    needs no raw-id column.  No `display` ⇒ the id column stays, since it is
 *    then the only way into a row (guessing a label from the first string
 *    field would as readily pick a foreign key as a name).
 *  - The stored fields `display` reads directly are already on screen inside
 *    the label, so they do not get a column of their own.
 *  - The `timestamped` / `attributed` bookkeeping fields in {@link AUDIT_LIST_HIDDEN} drop.
 *  - The rest stay, in declaration order; a scaffolded list leaves out the ones
 *    past {@link MAX_LIST_COLUMNS} by name (`columns(of: Order, except: [notes])`). */
export function listShapeForAggregate(agg: Aggregate): ListShape {
  const label = listLabelFor(agg);
  const caps = (agg as { [CAPABILITIES_TAG]?: string[] })[CAPABILITIES_TAG] ?? [];
  const stamped = caps.includes("timestamped") || caps.includes("attributed");
  const shown = new Set<string>(label ? [label.name, ...labelReads(agg, label)] : []);
  const props = userFacingProperties(agg);
  const said = new Set(
    props
      .filter(
        (p) =>
          shown.has(String(p.name)) ||
          (stamped && p.access === "stamped" && AUDIT_LIST_HIDDEN.has(String(p.name))),
      )
      .map((p) => String(p.name)),
  );
  const columns = columnsFromProperties(props);
  const listed = new Set(columns.filter((c) => !said.has(c.name)).slice(0, MAX_LIST_COLUMNS));
  return { label, columns, leftOut: columns.filter((c) => !listed.has(c)).map((c) => c.name) };
}

function isPlainRequiredString(type: TypeRef): boolean {
  return (
    !type.array &&
    !type.optional &&
    (type.alternatives?.length ?? 0) === 0 &&
    (type.ctors?.length ?? 0) === 0 &&
    type.base.$type === "PrimitiveType" &&
    type.base.name === "string"
  );
}

function listLabelFor(agg: Aggregate): ListLabel | undefined {
  const display = derivedPropsOf(agg).find(
    (d) => d.name === "display" && isPlainRequiredString(d.type),
  );
  if (!display) return undefined;
  const label: ListLabel = {
    name: "display",
    derived: true,
    ...(readsMasked(agg, "display") ? { maskable: true } : {}),
  };
  const reads = [...new Set(labelReads(agg, label))];
  const only =
    reads.length === 1 ? declaredProperties(agg).find((p) => p.name === reads[0]) : undefined;
  return only
    ? { ...label, sortField: String(only.name), sortFieldServerSortable: serverSortable(only) }
    : label;
}

/** The label of `agg` when no reader is refused it: a label computed from a masked
 *  field is absent for whom the mask refuses. */
function alwaysAnsweredLabel(agg: Aggregate): string | undefined {
  const label = listLabelFor(agg);
  if (!label) return undefined;
  return readsMasked(agg, label.name) ? undefined : label.name;
}

/** Whether the member `name` of `agg` is masked or computed from a masked field, so
 *  that it is absent for a reader the mask refuses. */
function readsMasked(agg: Aggregate, name: string): boolean {
  const masked = new Set(
    declaredProperties(agg).flatMap((p) => (p.maskUnless === undefined ? [] : [String(p.name)])),
  );
  if (masked.size === 0) return false;
  // What it is computed with, through other derived values and functions.
  const computed = new Map<string, AstNode>(
    [...derivedPropsOf(agg), ...agg.members.filter(isFunctionDecl)].map((m) => [String(m.name), m]),
  );
  const open = [name];
  const read = new Set(open);
  for (let member = open.pop(); member !== undefined; member = open.pop()) {
    if (masked.has(member)) return true;
    const body = computed.get(member);
    if (!body) continue;
    for (const node of AstUtils.streamAst(body)) {
      const ref = isNameRef(node) ? node.name : isMemberSuffix(node) ? node.member : undefined;
      if (ref === undefined || read.has(ref)) continue;
      read.add(ref);
      open.push(ref);
    }
  }
  return false;
}

/** The property names a derived label's expression reads by bare name
 *  (`number + " " + subject` → `number`, `subject`).  A stored label reads
 *  only itself. */
function labelReads(agg: Aggregate, label: ListLabel): string[] {
  if (!label.derived) return [];
  const d = derivedPropsOf(agg).find((x) => x.name === label.name);
  if (!d) return [];
  const props = new Set(declaredProperties(agg).map((p) => String(p.name)));
  const out: string[] = [];
  for (const node of AstUtils.streamAst(d.expr)) {
    if (node.$type === "NameRef") {
      const n = (node as { name?: unknown }).name;
      if (typeof n === "string" && props.has(n)) out.push(n);
    }
  }
  return out;
}

/** The aggregate-root properties a scaffold LIST or DETAIL page may render.
 *  The API-read wire shape excludes `internal`/`secret`-access fields
 *  (`forApiRead`, src/ir/enrich/wire-projection.ts), so the client DTO never
 *  carries them — a scaffold that displayed them would reference a column that
 *  doesn't exist on the response type and fail `tsc`.  Capability mixins inject
 *  exactly such fields (`tenantOwned` → `tenantId` internal,
 *  `softDeletable` → `isDeleted` internal), which is why a plain `with
 *  scaffold` over a `tenantOwned`/`softDeletable` aggregate would otherwise
 *  emit an uncompilable frontend.  Applied at the crud aggregate
 *  list/detail sites. */
function apiVisible(props: readonly Property[]): Property[] {
  return props.filter((p) => isTyped(p) && !isNeverRead(p.access));
}

/** The aggregate-root properties a scaffold LIST column / DETAIL row renders:
 *  the API-visible ones minus the optimistic-concurrency counter.  That counter
 *  is transport-only — read to detect a conflict, echoed back as the update's
 *  If-Match / `rowVersion` precondition, never something a user reads or edits
 *  (`updatePreconditions`, src/ir/enrich/wire-projection.ts) — so a "Row Version"
 *  column on every list is noise.  It stays on the wire, the DTOs, and the
 *  update forms' precondition plumbing; only the display bodies drop it. */
function userFacingProperties(agg: Aggregate): Property[] {
  return apiVisible(declaredProperties(agg)).filter((p) => !isConcurrencyToken(agg, p));
}

/** True iff `p` is the field the `versioned` capability contributes (spliced by
 *  default onto every non-event-sourced aggregate): the aggregate is tagged
 *  `versioned` AND the property is that capability's `token`-access
 *  `rowVersion` field.  Derived from facts already on the AST — the expander's
 *  capability tag plus the field's declared access — rather than the name
 *  alone, so a user's own `version` property (plain domain data) always
 *  renders. */
function isConcurrencyToken(agg: Aggregate, p: Property): boolean {
  const caps = (agg as { [CAPABILITIES_TAG]?: string[] })[CAPABILITIES_TAG] ?? [];
  return (
    caps.includes("optimisticallyConcurrent") &&
    p.access === "token" &&
    p.name === VERSIONED_TOKEN_FIELD
  );
}

/** Dispatch a field's display `kind` from its AST type.  Arrays never have a
 *  scalar cell (→ null).  `voAsText` decides value-objects: list/table columns
 *  skip them (`false`, → null),
 *  the detail rows render them as plain `Text` (`true`, the
 *  fallback over a `data.<vo>` receiver).  The built-in
 *  `Money` is one cell. */
function kindForType(type: TypeRef, voAsText: boolean): ColumnKind | null {
  if (type.array) return null; // arrays have no scalar cell
  const base = type.base;
  if (isMoneyTypeRef(type)) return { tag: "moneyValue" };
  if (base.$type === "IdType") {
    // `User id` naming the PRINCIPAL is not a navigable reference.  An `id`
    // cell/row renders as `IdLink(of: <Agg>)`, whose markup is a link to the
    // aggregate's conventional `/<plural-snake>/{id}` detail route — but the
    // principal has no `aggregate User`, so no `/users` route is ever
    // registered and `timestamped` / `attributed`'s `createdBy`/`updatedBy` link straight into
    // the router's catch-all.  (Live today on a checked-in model:
    // `https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/models/claimshub-v3.ddd` emits eight `/users/${…}` links
    // across its list and detail pages.)  Render it for what it is instead —
    // a read-only stamped identity — as plain text.
    //
    // An UNRESOLVED ref whose text is the principal name is the exact
    // discriminator lowering itself uses (`lowerBase`'s PRINCIPAL_TYPE_NAME
    // arm): a model that really declares `aggregate User` resolves `ref` and
    // keeps the ordinary aggregate treatment, link and all.
    //
    // Trade-off, deliberate: `Text` prints the id verbatim where `IdLink`
    // truncated it through the pack's `IdValue` helper.  A non-navigable
    // truncated-id primitive would be the nicer rendering, but there is no
    // such walker primitive today and adding one spans all six frontend
    // targets plus every design pack — disproportionate here, and tracked
    // separately.  A verbatim id beats a link to a route nothing serves.
    if (!base.target.ref && base.target.$refText === PRINCIPAL_TYPE_NAME) {
      return { tag: "text" };
    }
    // A `<Base> id` naming an `abstract` aggregate is not navigable either: a
    // base has no repository and no page of its own (the scaffold skips it), so
    // `/<bases>/{id}` is a route nothing serves.  The id renders as plain text.
    if (base.target.ref?.$type === "Aggregate" && base.target.ref.isAbstract)
      return { tag: "text" };
    return {
      tag: "id",
      targetName: base.target.ref?.name ?? base.target.$refText.split(".").pop()!,
    };
  }
  if (base.$type === "PrimitiveType") {
    switch (exactDecimalType(base).name) {
      case "date":
      case "datetime":
        return { tag: "datetime" };
      case "bool":
        return { tag: "bool", ...(type.optional ? { optional: true } : {}) };
      case "money":
        // `money` deserialises to a decimal.js `Decimal` INSTANCE client-side
        // (moneySchema z.output), NOT a plain number — rendering it as a bare
        // React child is a non-ReactNode tsc error + runtime crash.  The `Money`
        // formatter primitive renders it (its `MoneyValue` accepts the Decimal
        // structurally).  decimal / int / long stay plain numbers → `numeric`.
        return { tag: "money" };
      case "decimal":
      case "int":
      case "long":
        return { tag: "numeric" };
      case "File":
        // Required AND optional `File?` render as a `FileLink` download anchor
        // (see `typedCell` "file") — `FileLink` null-guards, so an optional File
        // that is null shows an em-dash rather than a broken cell.
        return { tag: "file" };
      default: // string / guid / json — plain text
        return { tag: "text" };
    }
  }
  if (base.$type === "NamedType") {
    if (base.target.ref?.$type === "EnumDecl") return { tag: "enum" };
    return voAsText ? { tag: "text" } : null; // value-object
  }
  return voAsText ? { tag: "text" } : null;
}

function columnKindForType(type: TypeRef): ColumnKind | null {
  return kindForType(type, false);
}

/** The aggregate's `policy { read X requires <expr> }` gate, if its context
 *  declares one — the gate guarding `GET /<aggs>`, which is exactly what the
 *  scaffolded List page reads.
 *
 *  Returns the AUTHOR's node; the caller must `cloneExpr` it before attaching
 *  it anywhere (an AST node has one `$container`).  The policy block is a
 *  sibling `ContextMember`, so it is reachable from the aggregate's AST
 *  without lowering.
 */
export function listReadGateForAggregate(agg: Aggregate): Expression | undefined {
  return policyReadGate(agg.$container as BoundedContext, agg);
}

/** What `columns(of: …)` writes: one `Column` per field of `of` that has a cell.  It
 *  leaves none out by itself: a scaffolded list names what it does not show in
 *  `except:` (`listShapeForAggregate`).  `sorts`: the table holds a sort, which every column that can be
 *  sorted joins; where the server sorts (`serverPaged`) those are its whitelist. */
export function columnEntries(
  of: Aggregate | EntityPart | Workflow,
  table: { readonly sorts: boolean; readonly serverPaged: boolean },
): MacroEntry[] {
  if (isWorkflow(of))
    return columnsFromProperties(workflowInstanceProperties(of)).map((c) => ({
      field: c.name,
      value: callExpr("Column", [
        { value: labelOf(of.name, c.name) },
        { value: lambda("i", columnAccessor(c.name, c.kind, "i", c.provenanced)) },
      ]),
    }));
  if (isEntityPart(of))
    return partColumns(of).map((col) => ({ field: col.field!, value: columnOf(col) }));
  return listShapeForAggregate(of).columns.map((c) => ({
    field: c.name,
    value: callExpr("Column", [
      { value: labelOf(of.name, c.name) },
      { value: lambda("row", columnAccessor(c.name, c.kind, "row", c.provenanced)) },
      ...(table.sorts && ((!table.serverPaged && c.kind.tag !== "moneyValue") || c.serverSortable)
        ? [
            { name: "sortable", value: boolLit(true) },
            { name: "field", value: stringLit(c.name) },
          ]
        : []),
    ]),
  }));
}

/** What `fields(of: …, from: …)` writes: a `KeyValueRow` per value of the record,
 *  "—" in each where the record may be `absent` and is. */
export function fieldEntries(
  of: Aggregate | EntityPart,
  record: () => Expression,
  absent: boolean,
): readonly MacroEntry[] {
  if (!isEntityPart(of))
    return shownEntries(of, record, (part) => part.name, absent).filter(
      (e) => e.place === "fields",
    );
  return partColumns(of).map((col) => {
    const line = lineOf(col, record);
    return { field: col.field!, value: absent ? guardedLine(line, record) : line };
  });
}

/** What `cards(of: …, from: …)` writes: a `Card` per part and per list that is no
 *  line of the record's own card. */
export function cardEntries(
  of: Aggregate,
  record: () => Expression,
  spell: SpellPart,
  absent: boolean,
): readonly MacroEntry[] {
  return shownEntries(of, record, spell, absent).filter((e) => e.place === "cards");
}

/** What `of` has under `name`: nothing, a member no response carries, or one a page
 *  may show. */
export function shownStateOf(
  of: Aggregate | EntityPart | Workflow | Projection,
  name: string,
): "unknown" | "hidden" | "visible" {
  const props = isAggregate(of) ? declaredProperties(of) : propertiesOf(of.members);
  const prop = props.find((p) => String(p.name) === name);
  if (prop) return isNeverRead(prop.access) ? "hidden" : "visible";
  const others = [...(isAggregate(of) ? derivedPropsOf(of) : []), ...of.members];
  return others.some(
    (m) =>
      (m.$type === "DerivedProp" || m.$type === "Containment") &&
      String((m as { name: unknown }).name) === name,
  )
    ? "visible"
    : "unknown";
}

/** `scaffoldList` — scaffolds the list page body: breadcrumbs, a toolbar with
 *  a "New <agg>" button, and a `QueryView` over the api's list operation rendering a
 *  Paper-framed `Table`: the column that names the row, and `columns(of: …)`. */
export function scaffoldList(
  aggName: string,
  links: SiteLinks,
  opts: {
    /** The api the page reads through (`pages(of: [SalesApi])`): the list is
     *  read as `SalesApi.listOrders(page: …, pageSize: …, sortKey: …, sortDir: …)`. */
    api: string;
    /** How the page names the aggregate (`Sales.Order` where two contexts have one). */
    of?: string;
    paged?: boolean;
    /** The columns the list leaves out by name (`listShapeForAggregate`). */
    leftOut?: readonly string[];
    /** The ui has the page that creates a row; default yes. */
    creates?: boolean;
    /** The column that names each row and links to its Detail page, in place
     *  of the raw-id column (`listShapeForAggregate`).  Absent ⇒ the id
     *  column is the row's link. */
    label?: ListLabel;
    /** The search box and the filters above the table. */
    controls?: ListControls;
  },
): Expression {
  // Whether the aggregate's implicit `all` is the paged `Paged<T>` findAll
  // (M-T2.6).  Mirrors the enrichment-side exclusion in
  // `ensureFindAll` (src/ir/enrich/enrichments.ts) — a plain single-table
  // relational aggregate pages; document/embedded/event-sourced/inheritance
  // shapes keep the bare `T[]` and a CLIENT-paged list.  Defaults to paged so
  // relational callers that don't classify stay server-paged.
  const serverPagedAll = opts.paged ?? true;
  const slug = routeSegmentFor(aggName);
  const humanLower = humanize(plural(aggName)).toLowerCase();
  const singular = humanize(aggName).toLowerCase();

  // The link column, then what `columns` writes ({@link columnEntries}).
  // A CLIENT-paged table (a non-paged `all`'s bare array) sorts every
  // column in the browser (M-T1.1).  A SERVER-paged one posts the key as
  // `?sort=`, which the backend validates against its whitelist
  // (`sortableFields`) — so there only a whitelisted column is `sortable:`;
  // a `version`, masked, optional or reference column would emit a header
  // the server refuses (M-T1.36 F4).  `field:` names the row property to sort
  // by (the accessor may wrap it — money/date cells — so it's passed
  // explicitly); the ID column sorts by `"id"`, always whitelisted.
  const label = opts.label;
  const leftOut = opts.leftOut ?? [];
  // The row's link column: the natural label as an `Anchor` to the Detail
  // route when the aggregate has one, else the raw id.  A DERIVED label is not
  // a stored column — the server cannot `?sort=` by it and a LiveView row (an
  // Ecto struct) has no key for it — so it sorts by `labelSortField` instead.
  // The row property the label column sorts by: a stored label sorts by
  // itself; a derived label by the single field it reads, and on a
  // server-paged list only when the server's `?sort=` whitelist accepts it.
  const labelSortField = (serverPaged: boolean): string | undefined => {
    if (!label) return undefined;
    if (!label.derived) return label.name;
    if (!label.sortField) return undefined;
    return !serverPaged || label.sortFieldServerSortable ? label.sortField : undefined;
  };
  /** What the link says; a hidden label still opens its record. */
  const labelText = (name: string): Expression => {
    const read = () => memberAccess(nameRefExpr("row"), name);
    return label?.maskable
      ? ternaryExpr(binaryExpr(read(), "!=", nullLit()), read(), stringLit("—"))
      : read();
  };
  const linkColumn = (serverPaged: boolean): { name?: string; value: Expression } =>
    label
      ? {
          value: callExpr("Column", [
            // Headed by the field the label reads when there is exactly one
            // (`display = name` → "Name"): the header names what a click
            // sorts by.  A composite label is headed by the aggregate.
            {
              value: label.sortField ? labelOf(aggName, label.sortField) : labelOf(aggName),
            },
            {
              value: lambda(
                "row",
                callExpr("Anchor", [
                  { value: labelText(label.name) },
                  links.to([plural(aggName), "Detail"], [memberAccess(nameRefExpr("row"), "id")]),
                ]),
              ),
            },
            ...(labelSortField(serverPaged)
              ? [
                  { name: "sortable", value: boolLit(true) },
                  { name: "field", value: stringLit(labelSortField(serverPaged) as string) },
                ]
              : []),
          ]),
        }
      : {
          value: callExpr("Column", [
            { value: stringLit("ID") },
            {
              value: lambda(
                "row",
                callExpr("IdLink", [
                  { value: memberAccess(nameRefExpr("row"), "id") },
                  { name: "of", value: nameRefExpr(aggName) },
                ]),
              ),
            },
            { name: "sortable", value: boolLit(true) },
            { name: "field", value: stringLit("id") },
          ]),
        };
  const makeCols = (serverPaged: boolean): Array<{ name?: string; value: Expression }> => [
    linkColumn(serverPaged),
    {
      value: callExpr("columns", [
        { name: "of", value: nameRefExpr(opts.of ?? aggName) },
        ...(leftOut.length > 0
          ? [{ name: "except", value: listLit(leftOut.map(nameRefExpr)) }]
          : []),
      ]),
    },
  ];

  // The Table for one QueryView `data:` arm.  `serverPaged` (the `all` list,
  // M-T2.6) reads the server's page off the `Paged<T>` envelope: rows are
  // `rows.items`, the pager's page count is `rows.totalPages`, and the sortable
  // headers + pager write `pageNum`/`sortKey`/`sortDir` state that the query's
  // `of:` args feed back for a refetch (no client slice/sort).  A non-paged
  // `all` (a bare `T[]`) stays CLIENT-paged: `rows` is the array, sliced/sorted
  // in the browser.
  const makeTable = (serverPaged: boolean): Expression =>
    callExpr("Table", [
      ...makeCols(serverPaged),
      {
        name: "rows",
        value: serverPaged ? memberAccess(nameRefExpr("rows"), "items") : nameRefExpr("rows"),
      },
      { name: "sortKey", value: nameRefExpr("sortKey") },
      { name: "sortDir", value: nameRefExpr("sortDir") },
      { name: "page", value: nameRefExpr("pageNum") },
      ...(serverPaged
        ? [
            { name: "serverPaged", value: boolLit(true) },
            { name: "totalPages", value: memberAccess(nameRefExpr("rows"), "totalPages") },
          ]
        : [{ name: "pageSize", value: intLit(10) }]),
      { name: "striped", value: boolLit(true) },
      { name: "highlight", value: boolLit(true) },
      { name: "sticky", value: boolLit(true) },
      {
        name: "rowTestid",
        value: lambda(
          "row",
          binaryExpr(stringLit(`${slug}-row-`), "+", memberAccess(nameRefExpr("row"), "id")),
        ),
      },
    ]);

  // The list's QueryView.  `paged` marks the server-paged `all`
  // query (unwrap `.data.items`; the Table reads the envelope).
  const makeQueryView = (ofExpr: Expression, serverPaged: boolean): Expression =>
    callExpr("QueryView", [
      { name: "of", value: ofExpr },
      ...(serverPaged ? [{ name: "paged", value: boolLit(true) }] : []),
      { name: "loading", value: callExpr("Skeleton", [{ name: "count", value: intLit(5) }]) },
      {
        name: "error",
        value: callExpr("Alert", [{ value: stringLit(`Couldn't load ${humanLower}`) }]),
      },
      {
        name: "empty",
        value: callExpr("Empty", [
          // A filter may be why there is none.
          { value: stringLit(opts.controls ? `No ${humanLower} found.` : `No ${humanLower} yet.`) },
        ]),
      },
      {
        name: "data",
        value: lambda("rows", callExpr("Paper", [{ value: makeTable(serverPaged) }])),
      },
    ]);

  // The `all` list is server-paged: the `of:` threads the list's page/sort state
  // (`pageNum`, fixed pageSize 10, `sortKey`, `sortDir`) as the paged findAll's
  // query controls, so a page/sort change refetches the matching server page.
  // A non-paged list answers a bare `T[]`, sliced and sorted in the browser.
  const listRead = memberAccess(nameRefExpr(opts.api), listCallName(aggName), {
    call: true,
    namedArgs: [
      ...(opts.controls?.states ?? []).map((f) => ({
        name: f.name,
        value: nameRefExpr(f.name),
      })),
      ...(serverPagedAll
        ? [
            { name: "page", value: nameRefExpr("pageNum") },
            { name: "pageSize", value: intLit(10) },
            { name: "sortKey", value: nameRefExpr("sortKey") },
            { name: "sortDir", value: nameRefExpr("sortDir") },
          ]
        : []),
    ],
  });

  return callExpr("Stack", [
    { value: breadcrumbs(links, () => otherNameOf(aggName)) },
    {
      value: callExpr("Toolbar", [
        {
          value: callExpr("Heading", [
            { value: otherNameOf(aggName) },
            { name: "level", value: intLit(1) },
          ]),
        },
        ...((opts.creates ?? true)
          ? [
              {
                value: callExpr("Button", [
                  { value: stringLit(`New ${singular}`) },
                  links.to([plural(aggName), "New"]),
                  { name: "testid", value: stringLit(`${slug}-list-create`) },
                ]),
              },
            ]
          : []),
      ]),
    },
    ...(opts.controls ? [{ value: opts.controls.bar("pageNum", slug) }] : []),
    { value: makeQueryView(listRead, serverPagedAll) },
    { name: "testid", value: stringLit(`${slug}-list`) },
  ]);
}

const homeCrumb = (links: SiteLinks): { value: Expression } =>
  crumb(stringLit("Home"), links.home());

/** `Breadcrumbs(Anchor("Home", to: Home()), …)` — a list page ends at a plain
 *  `Text(<plural>)`; the new page links it (`sectionLink`) and adds its own crumb
 *  (`leaf`). */
function breadcrumbs(
  links: SiteLinks,
  section: () => Expression,
  sectionLink?: ReturnType<SiteLinks["to"]>,
  leaf?: string,
): Expression {
  return callExpr("Breadcrumbs", [
    homeCrumb(links),
    crumb(section(), sectionLink),
    ...(leaf ? [{ value: callExpr("Text", [{ value: stringLit(leaf) }]) }] : []),
  ]);
}

// Naming helpers — `plural`/`snake` come from `util/naming` (the single source
// of truth `classifyPage` also consumes, so a scaffolded page's `area` matches
// the classifier's expectation for irregular plurals like `Box`→`boxes`,
// `Day`→`days`, `APIKey`→`api_keys`).  `humanize` stays module-local (display
// labels only, not classifier input).

function humanize(s: string): string {
  const parts = s
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  return parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(" ");
}

/** The name a union variant's type names (`Rejected` in `Order or Rejected`). */
function variantName(t: TypeAtom): string {
  const b = t.base as { $type: string; target?: { $refText: string }; name?: string };
  return b.target?.$refText ?? b.name ?? "";
}

/** A synthesised reference is re-read by name where it lands, and a page sees
 *  no context's records; an error record the operation returns is therefore
 *  carried to its declaration (the operation's context, else the file root).  An
 *  enum or a value object of the context is spelled with it, since another context
 *  the page serves may declare the name too. */
function withRecordTarget(t: TypeRef, home: Aggregate | CommandHandler): TypeRef {
  const base = t.base as { $type: string; target?: { $refText: string; ref?: unknown } };
  if (base.$type !== "NamedType" || !base.target) return t;
  const name = base.target.$refText;
  const ctx = home.$container as { name?: string; members?: readonly AstNode[] } | undefined;
  const value = ctx?.members?.find((m) => (isEnumDecl(m) || isValueObject(m)) && m.name === name);
  if (value) {
    base.target = { $refText: `${ctx!.name}.${name}`, ref: value } as never;
    return t;
  }
  const root = AstUtils.findRootNode(home) as { members?: readonly AstNode[] };
  const decl = [...(ctx?.members ?? []), ...(root.members ?? [])].find(
    (m) => isPayloadDecl(m) && m.name === name,
  );
  if (decl) base.target = { $refText: name, ref: decl } as never;
  return t;
}
