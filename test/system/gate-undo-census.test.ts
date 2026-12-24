// The undo table: every way a body, a store or a serializer applies a rule, taken
// out again, and who refuses the result.
//
//   tsc        the generated types: a store takes only what a gated function returned
//   generator  the import table (`restricted-imports.ts`), as a module is written
//   census     the call census (`test/ir/authz-emitted-census.ts`)
//
// Each row states exactly who refuses, so a guard that stops guarding turns its row
// red, and one that starts to is written down.  A row nobody refuses is a finding:
// it says so with a reason.
//
// The gate rows run over bodies converted to the gated functions.  Where the
// generator still writes a gate inline, this file converts the body itself, and
// gives the repository the row types it takes once a body can hold nothing else.

import { beforeAll, describe, expect, it } from "vitest";
import { assertAllowedImports } from "../../src/generator/typescript/restricted-imports.js";
import type { LoomModel } from "../../src/ir/types/loom-ir.js";
import { backendPlatformNames } from "../../src/platform/metadata.js";
import { contextForEmission, systemForEmission } from "../../src/system/deployable-view.js";
import { expectReach } from "../_helpers/census-reach.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { errorsIn } from "../_helpers/generated-tsc.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { LIVE_FENCES } from "../_helpers/live-fences.js";
import {
  aggregateFacts,
  gateFacts,
  gateSites,
  maskFacts,
  maskSweep,
  nodeCallFindings,
  scopeFilterSweep,
  unappliedGates,
  type VariantId,
} from "../ir/authz-emitted-census.js";

const SOURCE = `system Undo {
  roles { agent lead }
  user { id: string  tenantId: string  role: string  permissions: string[] }
  subdomain Desk {
    permissions { unmask }
    tenancy using Org
    context Directory has handlers {
      aggregate Org has crud { name: string }
      policy { write Org requires currentUser.role == lead }
    }
    context Sales has handlers, multitenancy {
      aggregate Order is optimisticallyConcurrent {
        code: string
        cost: int mask unless currentUser.permissions.contains(permissions.unmask)
        open: bool
        create(code: string, cost: int, open: bool) requires currentUser.role == agent { }
        operation ship(carrier: string) requires currentUser.role == agent {
          open := false
          emit Shipped { order: this.id }
        }
        operation reopen() requires currentUser.role == lead && open == false { open := true }
        operation settle() requires !exists Hold as h where h.order == this.id { open := false }
        destroy requires currentUser.role == lead { }
      }
      aggregate Hold has crud { order: Order id }
      event Shipped is tenantOwned { order: Order id }
      projection Shipments keyed by order {
        order: Order id
        times: int
        on(e: Shipped) { times := times + 1 }
      }
      projection OpenOrders { total: int from Order as o where o.open == true select total = count() }
    }
  }
  api DeskApi has routes(of: Desk)
  storage pg { type: postgres }
  resource a { for: Directory, kind: state, use: pg }
  resource b { for: Sales, kind: state, use: pg }
  deployable d {
    platform: __PLATFORM__
    contexts: [Directory, Sales]
    dataSources: [a, b]
    serves: DeskApi
    port: 8080
    auth: required
    tenant: user.tenantId
  }
}

language Domain {
  term Org { plural: Orgs }
  term Order { plural: Orders }
  term Hold { plural: Holds }
  term Shipments { plural: AllShipments }
  term OpenOrders { plural: AllOpenOrders }
}
`;

type Files = Map<string, string>;
/** One change of a file: `from` (once after `after`) becomes `to`. */
interface Edit {
  readonly file: string;
  readonly after?: string;
  readonly from: string | RegExp;
  readonly to: string;
}

/** Applies the edits to a copy.  One that does not apply throws: a row that undid
 *  nothing would prove nothing. */
function edit(files: ReadonlyMap<string, string>, edits: readonly Edit[]): Files {
  const out: Files = new Map(files);
  for (const e of edits) {
    const text = out.get(e.file);
    if (text === undefined) throw new Error(`undo: no ${e.file}`);
    const start = e.after === undefined ? 0 : text.indexOf(e.after);
    if (start < 0) throw new Error(`undo: "${e.after}" not in ${e.file}`);
    const rest = text.slice(start);
    const next = rest.replace(e.from, () => e.to);
    if (next === rest) throw new Error(`undo: "${e.from}" not in ${e.file} after "${e.after}"`);
    out.set(e.file, text.slice(0, start) + next);
  }
  return out;
}

const DISPATCH = "d/sales/dispatch.ts";
const ROUTES = "d/desk-api/routes.ts";
const GATES = "d/sales/order.gates.ts";
const REPOSITORY = "d/sales/order.repository.ts";
const WIRE = "d/sales/order.wire.ts";
const QUERY_PROJECTIONS = "d/host/query-projections.ts";
const FOLDS = "d/host/projections.ts";
const FOLD_STORE = "d/host/projections.store.ts";

const inBody = (act: string) => `export async function dispatch${act}OrderCommand`;
/** An inline guard's whole line. */
const GUARD = /\n *if \(!\(.*throw new ForbiddenError\(.*/;

/** `Sales`' bodies on the gated functions, as a converted generator writes them. */
function converted(files: ReadonlyMap<string, string>): Files {
  const on = (act: string, edits: readonly Omit<Edit, "file" | "after">[]): Edit[] =>
    edits.map((e) => ({ file: DISPATCH, after: inBody(act), ...e }));
  // The entry makes the caller and hands it over; a body may not make one.
  const acting = {
    from: "(db: ",
    to: "(acting: PrincipalScope<User>, nobody: AnonymousScope, db: ",
  };
  const act = (name: string, call: string) => ({
    from: new RegExp(`order\\.${name}\\(.*\\);\\n *await orders\\.save\\(order\\);`),
    to: `await orders.save(await ${call});`,
  });
  return edit(files, [
    {
      file: DISPATCH,
      from: 'import { Order } from "./order";',
      to:
        'import type { AnonymousScope, PrincipalScope } from "../platform/store";\n' +
        'import type { User } from "../platform/auth/user-types";\n' +
        "import { destroyOrder, mayDestroyOrder, mayShipOrder, newOrder, reopenOrder, settleOrder, shipOrder } " +
        'from "./order.gates";',
    },
    ...on("Create", [
      acting,
      { from: GUARD, to: "" },
      { from: "Order.create({", to: "await newOrder(acting, tx, {" },
      { from: "orders.save(order)", to: "orders.insert(order)" },
    ]),
    ...on("Ship", [
      acting,
      { from: GUARD, to: "\n    await mayShipOrder(acting, tx);" },
      act("ship", "shipOrder(acting, tx, order, cmd.carrier)"),
    ]),
    ...on("Reopen", [
      acting,
      { from: GUARD, to: "" },
      act("reopen", "reopenOrder(acting, tx, order)"),
    ]),
    ...on("Settle", [
      acting,
      { from: GUARD, to: "" },
      act("settle", "settleOrder(nobody, tx, order)"),
    ]),
    ...on("Destroy", [
      acting,
      { from: GUARD, to: "\n    await mayDestroyOrder(acting, tx);" },
      {
        from: "orders.delete(order.id, order.rowVersion)",
        to: "orders.remove(await destroyOrder(acting, tx, order), order.rowVersion)",
      },
    ]),
    // The writes that take a marked row, beside the ones they replace.
    {
      file: REPOSITORY,
      from: "\n  async delete(",
      to:
        "\n  async insert(row: NewOrder): Promise<void> {\n    await this.save(row as never);\n  }\n" +
        "\n  async remove(row: RemovedOrder, expectedVersion?: number): Promise<void> {\n" +
        "    await this.delete(row.id, expectedVersion);\n  }\n\n  async delete(",
    },
    {
      file: REPOSITORY,
      from: 'import { Order } from "./order";',
      to: 'import { Order } from "./order";\nimport type { NewOrder, RemovedOrder } from "./order.gates";',
    },
  ]);
}

/** The repository once a body holds nothing but marked rows. */
const CLOSED_REPOSITORY = `import type * as Ids from "./ids";
import type { ChangedOrder, LoadedOrder, NewOrder, RemovedOrder } from "./order.gates";
export declare class OrderRepository {
  constructor(db: unknown, events: unknown);
  findById(id: Ids.OrderId): Promise<LoadedOrder | null>;
  getById(id: Ids.OrderId): Promise<LoadedOrder>;
  save(row: ChangedOrder, expectedVersion?: number): Promise<void>;
  insert(row: NewOrder): Promise<void>;
  remove(row: RemovedOrder, expectedVersion?: number): Promise<void>;
}
`;

// ── who refuses ─────────────────────────────────────────────────────────────

type Refuser = "tsc" | "generator" | "census";
interface App {
  readonly variant: VariantId;
  readonly files: Files;
  readonly model: LoomModel;
  readonly soundTo: Map<string, string[]>;
}

function censusOf(app: App, files: ReadonlyMap<string, string>): string[] {
  const gates = gateFacts(app.model);
  const masks = maskSweep(app.variant, files, maskFacts(app.model), ["Org", "Order", "Hold"]);
  return [
    ...unappliedGates(gates, gateSites(app.variant, files)),
    ...nodeCallFindings(files, gates, app.model),
    ...scopeFilterSweep(app.variant, files, aggregateFacts(app.model)).findings.map(
      (f) => `${f.problem} ${f.aggregate}@${f.scope}`,
    ),
    ...masks.findings,
    ...(masks.masked > 0 ? [] : ["no masked serializer is called"]),
  ];
}

/** The files once a body holds nothing but marked rows, which the serializer then
 *  takes. */
const closed = (files: ReadonlyMap<string, string>): Files =>
  edit(new Map(files).set(REPOSITORY, CLOSED_REPOSITORY), [
    {
      file: WIRE,
      from: 'import type { Order } from "./order";',
      to: 'import type { LoadedOrder as Order } from "./order.gates";',
    },
  ]);

/** Who refuses `undone`, and what each says. */
function refusers(
  app: App,
  undone: ReadonlyMap<string, string>,
): Partial<Record<Refuser, readonly string[]>> {
  const changed = [...undone].filter(([p, t]) => app.files.get(p) !== t).map(([p]) => p);
  const types = app.variant === "node" ? closed : (f: ReadonlyMap<string, string>) => f;
  // A caller of a changed signature is refused where it calls.
  // The project's packages are absent, so only what is NEW beside the sound app counts.
  const checked = [...new Set([...changed, DISPATCH, FOLDS, ROUTES])].filter(
    (p) => p !== REPOSITORY,
  );
  const key = checked.join();
  if (!app.soundTo.has(key)) app.soundTo.set(key, errorsIn(types(app.files), checked));
  const sound = new Set(app.soundTo.get(key));
  const tsc = errorsIn(types(undone), checked).filter((c) => !sound.has(c));
  const generator = changed.flatMap((p) => {
    try {
      assertAllowedImports(p.slice("d/".length), undone.get(p)!);
      return [];
    } catch (err) {
      return [(err as Error).message];
    }
  });
  const census = censusOf(app, undone);
  return {
    ...(tsc.length > 0 ? { tsc } : {}),
    ...(generator.length > 0 ? { generator } : {}),
    ...(census.length > 0 ? { census } : {}),
  };
}

// ── the table ───────────────────────────────────────────────────────────────

interface Row {
  readonly undo: string;
  readonly on: VariantId;
  readonly edits: readonly Edit[];
  readonly refusedBy: readonly Refuser[];
  /** Why nobody refuses it yet, the issue that closes it, and the day it is due. */
  readonly open?: {
    readonly deferred: string;
    readonly blockedBy: string;
    readonly reviewUntil: string;
  };
}

const body = (act: string, from: string | RegExp, to: string): Edit => ({
  file: DISPATCH,
  after: inBody(act),
  from,
  to,
});
const gates = (after: string, from: string | RegExp, to: string): Edit => ({
  file: GATES,
  after,
  from,
  to,
});
/** A body that writes an import it may not. */
const imports = (line: string): Edit => ({
  file: DISPATCH,
  from: "import type * as Ids",
  to: `${line}\nimport type * as Ids`,
});
/** The guard a gated function opens with. */
const OWN_GUARD = /\n *if \(!\(.*throw new ForbiddenError\(.*/;

const ROWS: readonly Row[] = [
  // Gates: the call taken out of a body.
  {
    undo: "create: the class's factory, saved",
    on: "node",
    edits: [
      body("Create", "await newOrder(acting, tx, {", "Order.create({"),
      {
        file: DISPATCH,
        from: "import type * as Ids",
        to: 'import { Order } from "./order";\nimport type * as Ids',
      },
      body("Create", "orders.insert(order)", "orders.save(order)"),
    ],
    refusedBy: ["tsc", "census"],
  },
  {
    undo: "operation: called on the row",
    on: "node",
    edits: [
      body(
        "Ship",
        "await orders.save(await shipOrder(acting, tx, order, cmd.carrier));",
        "order.ship(cmd.carrier);\n    await orders.save(order);",
      ),
    ],
    refusedBy: ["tsc", "census"],
  },
  {
    undo: "operation: called on the row, the type cast away",
    on: "node",
    edits: [
      {
        file: DISPATCH,
        from: "import type * as Ids",
        to: 'import type { Order } from "./order";\nimport type * as Ids',
      },
      body(
        "Reopen",
        "await orders.save(await reopenOrder(acting, tx, order));",
        "(order as unknown as Order).reopen();\n    await orders.save(order as never);",
      ),
    ],
    refusedBy: ["census"],
  },
  {
    undo: "operation: only the early check, the loaded row saved",
    on: "node",
    edits: [body("Ship", "await shipOrder(acting, tx, order, cmd.carrier)", "order")],
    refusedBy: ["tsc", "census"],
  },
  {
    undo: "operation: the act not awaited",
    on: "node",
    edits: [
      body(
        "Settle",
        "await orders.save(await settleOrder(nobody, tx, order));",
        "settleOrder(nobody, tx, order);\n    await orders.save(order);",
      ),
    ],
    refusedBy: ["tsc", "census"],
  },
  {
    undo: "operation: left out, with its save",
    on: "node",
    edits: [body("Reopen", "await orders.save(await reopenOrder(acting, tx, order));", "")],
    refusedBy: ["census"],
  },
  {
    undo: "destroy: the loaded row removed",
    on: "node",
    edits: [body("Destroy", "await destroyOrder(acting, tx, order)", "order")],
    refusedBy: ["tsc", "census"],
  },
  {
    undo: "destroy: deleted by id",
    on: "node",
    edits: [body("Destroy", "remove(await destroyOrder(acting, tx, order)", "delete(order.id")],
    refusedBy: ["tsc", "census"],
  },
  {
    undo: "the caller left out",
    on: "node",
    edits: [body("Ship", "shipOrder(acting, tx, ", "shipOrder(")],
    refusedBy: ["tsc"],
  },
  {
    undo: "a caller who is nobody",
    on: "node",
    edits: [body("Reopen", "reopenOrder(acting,", "reopenOrder(nobody,")],
    refusedBy: ["tsc"],
  },
  {
    undo: "a request's body calls itself a reaction, whose creates run no gate",
    on: "node",
    edits: [
      body("Create", "newOrder(acting,", 'newOrder(reactionScope(currentUser, null, "x"),'),
      imports('import { reactionScope } from "../platform/store";'),
    ],
    refusedBy: ["generator"],
  },
  // Gates: the gated function hollowed out.
  ...(["newOrder", "shipOrder", "reopenOrder", "settleOrder", "destroyOrder"] as const).map(
    (fn): Row => ({
      undo: `${fn} without its guard`,
      on: "node",
      edits: [gates(`function ${fn}`, OWN_GUARD, "")],
      refusedBy: ["census"],
    }),
  ),
  {
    undo: "a guard that never refuses",
    on: "node",
    edits: [gates("function shipOrder", /if \(!\(.*\) throw/, "if (!(true)) throw")],
    refusedBy: ["census"],
  },
  {
    undo: "the guard after the act",
    on: "node",
    edits: [
      gates("function reopenOrder", /\n *if \(!\(.*lead.*/, ""),
      gates(
        "function reopenOrder",
        "writable(order).reopen();",
        'writable(order).reopen();\n    if (!(caller.user.role === "lead" && order.open === false)) throw new ForbiddenError("Forbidden: currentUser.role == \\"lead\\" && open == false");',
      ),
    ],
    refusedBy: ["census"],
  },
  // Gates: a body reaching for what only the gates and the stores may use.
  {
    undo: "a body imports the act runner",
    on: "node",
    edits: [imports('import { gatedAsync } from "../platform/gate";')],
    refusedBy: ["generator"],
  },
  {
    undo: "a body opens the database handle",
    on: "node",
    edits: [imports('import { sqlOf } from "../platform/store";')],
    refusedBy: ["generator"],
  },
  {
    undo: "a body reads the table itself",
    on: "node",
    edits: [
      { file: DISPATCH, from: "import type * as schema", to: "import * as schema" },
      body(
        "Ship",
        "const order = await orders.getById(cmd.id);",
        "const order = await orders.getById(cmd.id);\n    await tx.select().from(schema.orders);",
      ),
    ],
    refusedBy: ["generator", "census"],
  },
  {
    undo: "a module that is no store imports the tables",
    on: "node",
    edits: [
      {
        file: "d/sales/bus.ts",
        from: "import type { DomainEventDispatcher }",
        to: 'import { orders as rows } from "./schema";\nimport type { DomainEventDispatcher }',
      },
    ],
    refusedBy: ["generator"],
  },
  // Scopes.
  {
    undo: "a projection reads without the row scope",
    on: "node",
    edits: [
      { file: QUERY_PROJECTIONS, after: "readQueryOpenOrders(", from: /, orderScope\(\)/, to: "" },
    ],
    refusedBy: ["census"],
  },
  {
    undo: "a projection builds the row scope and drops it",
    on: "node",
    edits: [
      {
        file: QUERY_PROJECTIONS,
        after: "readQueryOpenOrders(",
        from: /, orderScope\(\)\)\);/,
        to: "));\n  void orderScope();",
      },
    ],
    refusedBy: ["census"],
  },
  {
    undo: "a by-id load without the row scope",
    on: "node",
    edits: [{ file: REPOSITORY, after: "async findById(", from: ", orderScope()", to: "" }],
    refusedBy: ["census"],
  },
  {
    undo: "a store opened without its scope",
    on: "node",
    edits: [
      {
        file: FOLDS,
        from: /openShipments\(db, principalScope\(.*?\)\)\)/,
        to: "openShipments(db)",
      },
    ],
    refusedBy: ["tsc", "census"],
  },
  {
    undo: "a store opened with a scope that is cast",
    on: "node",
    edits: [
      {
        file: FOLDS,
        from: /openShipments\(db, principalScope\(.*?\)\)\)/,
        to: "openShipments(db, null as never)",
      },
    ],
    refusedBy: ["census"],
  },
  {
    undo: "a store opened as the system",
    on: "node",
    edits: [
      {
        file: FOLDS,
        from: /openShipments\(db, principalScope\(.*?\)\)\)/,
        to: 'openShipments(db, systemScope("all"))',
      },
      { file: FOLDS, from: "  principalScope,", to: "  principalScope,\n  systemScope," },
    ],
    refusedBy: ["tsc"],
  },
  {
    undo: "a scoped store with one query outside its scope",
    on: "node",
    edits: [
      {
        file: FOLD_STORE,
        after: "async get(",
        from: /and\((eq\(.*?\)), visible\)/,
        to: "undefined",
      },
    ],
    refusedBy: ["census"],
  },
  {
    undo: "a fold's row looked up outside the event's tenant",
    on: "node",
    edits: [
      {
        file: FOLD_STORE,
        after: "function foldIntoShipments",
        from: /, eq\(schema\.\w+\.tenantId, within\.tenant\)/,
        to: "",
      },
    ],
    refusedBy: ["census"],
  },
  {
    undo: "a scoped store that takes no scope",
    on: "node",
    edits: [
      {
        file: FOLD_STORE,
        from: "openShipments(db: Db, within: PrincipalScope<User>)",
        to: "openShipments(db: Db)",
      },
      { file: FOLD_STORE, from: /const visible = .*/, to: "const visible = undefined;" },
      {
        file: FOLDS,
        from: /openShipments\(db, principalScope\(.*?\)\)\)/g,
        to: "openShipments(db)",
      },
    ],
    refusedBy: ["census"],
  },
  {
    undo: "a projection reads without the entity filters",
    on: "mikroorm",
    edits: [
      {
        file: QUERY_PROJECTIONS,
        after: "readQueryOpenOrders(",
        from: /\n *await qb\.applyFilters\(.*/,
        to: "",
      },
    ],
    refusedBy: ["census"],
  },
  {
    undo: "a by-id load switches the tenant filter off",
    on: "mikroorm",
    edits: [
      {
        file: REPOSITORY,
        after: "async findById(",
        from: "findOne(OrderRow, { id: id as string }",
        to: 'findOne(OrderRow, { id: id as string }, { filters: { "tenantOwned": false } }',
      },
    ],
    refusedBy: ["census"],
  },
  // Masks.
  ...(["node", "mikroorm"] as const).flatMap((on): Row[] => [
    {
      undo: "a read answers the unmasked projection",
      on,
      edits: [
        {
          file: DISPATCH,
          after: "dispatchGetOrderByIdQuery",
          from: "orderWire(order, viewer)",
          to: "orderWire(order)",
        },
      ],
      refusedBy: ["tsc"],
    },
    {
      undo: "a read answers the audit trail's copy, which no mask covers",
      on,
      edits: [
        {
          file: DISPATCH,
          after: "dispatchGetOrderByIdQuery",
          from: "orderWire(order, viewer)",
          to: "orderSnapshot(order)",
        },
        {
          file: DISPATCH,
          from: 'import { orderWire } from "./order.wire";',
          to: 'import { orderSnapshot, orderWire } from "./order.wire";',
        },
      ],
      refusedBy: ["tsc", "census"],
    },
    {
      undo: "the serializer forgets the mask",
      on,
      edits: [
        { file: WIRE, from: /cost: currentUser.*? \? order\.cost : null/, to: "cost: order.cost" },
      ],
      refusedBy: ["census"],
    },
    {
      undo: "a read answers the row itself",
      on,
      edits: [
        {
          file: DISPATCH,
          after: "dispatchGetOrderByIdQuery",
          from: "orderWire(order, viewer)",
          to: "order",
        },
      ],
      refusedBy: ["tsc"],
    },
    {
      undo: "a body marks a value as serialized",
      on,
      edits: [imports('import { wire } from "../platform/wire";')],
      refusedBy: ["generator"],
    },
  ]),
];

const APPS = new Map<VariantId, App>();
beforeAll(async () => {
  for (const [variant, platform] of [
    ["node", "node"],
    ["mikroorm", "node { persistence: mikroorm }"],
  ] as const) {
    const source = SOURCE.replace("__PLATFORM__", platform);
    const written = await generateSystemFiles(source);
    const model = await buildLoomModel(source);
    const done = written.get(DISPATCH)?.includes('from "./order.gates"') === true;
    const files = variant === "node" && !done ? converted(written) : new Map(written);
    APPS.set(variant, { variant, files, model: emittedModel(model), soundTo: new Map() });
  }
}, 60_000);

/** The model as its backend emits it. */
function emittedModel<M extends LoomModel>(model: M): M {
  return {
    ...model,
    systems: model.systems.map((sys) => {
      const d = sys.deployables.find((x) => backendPlatformNames().includes(x.platform))!;
      const viewed = systemForEmission(sys, d);
      return {
        ...viewed,
        subdomains: viewed.subdomains.map((sd) => ({
          ...sd,
          contexts: sd.contexts.map((c) => contextForEmission(c, d, viewed.apis)),
        })),
      };
    }),
  };
}

describe("the undo table", () => {
  it.each(["node", "mikroorm"] as const)("%s: the app is sound before anything is undone", (v) => {
    const app = APPS.get(v)!;
    expect(censusOf(app, app.files)).toEqual([]);
    for (const p of [DISPATCH, GATES, REPOSITORY, FOLDS, FOLD_STORE])
      expect(() => assertAllowedImports(p.slice("d/".length), app.files.get(p)!), p).not.toThrow();
  });

  it("the converted bodies compile against marked rows alone", () => {
    const app = APPS.get("node")!;
    // What is left is about packages the check runs without.
    const about = errorsIn(closed(app.files), [DISPATCH]).filter(
      (c) => !/TS(?:2307|7006|2591)/.test(c),
    );
    expect(about).toEqual([]);
  });

  it("covers every way a rule is applied", () => {
    expectReach("undo rows", ROWS.length, 36);
    for (const r of ROWS) expect(r.refusedBy.length === 0, r.undo).toBe(r.open !== undefined);
  });

  it("a row nobody refuses is deferred to live work, for sixty days at most", () => {
    const due = (day: string): number => Date.parse(`${day}T23:59:59Z`) - Date.now();
    for (const { undo, open } of ROWS) {
      if (!open) continue;
      expect(LIVE_FENCES, undo).toHaveProperty([open.blockedBy]);
      expect(due(open.reviewUntil), `${undo}: the deferral is past its day`).toBeGreaterThan(0);
      expect(due(open.reviewUntil), `${undo}: parked too far out`).toBeLessThan(60 * 86_400_000);
    }
  });

  it.each(ROWS.map((r) => [r.on, r.undo, r] as const))("%s: %s", (_on, _undo, row) => {
    const app = APPS.get(row.on)!;
    const told = refusers(app, edit(app.files, row.edits));
    expect(Object.keys(told), JSON.stringify(told, null, 1)).toEqual(row.refusedBy);
  });
});
