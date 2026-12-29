// The check of hand-written files (`src/generator/typescript/hand-written.ts`, #8523):
// an `extern` implementation, and whatever hand-written file it imports, is held to
// the import table of the generated modules, whatever the file is called.
import { beforeAll, describe, expect, it } from "vitest";
import {
  type HandWrittenRefusal,
  INSTEAD,
  judgeHandWritten,
} from "../../../src/generator/typescript/hand-written.js";
import { authFile, NODE_FILES } from "../../../src/generator/typescript/layout.js";
import { RESTRICTED_IMPORTS } from "../../../src/generator/typescript/restricted-imports.js";
import { generateSystemResult } from "../../_helpers/generate.js";

const SOURCE = `system S {
  user { id: string  role: string }
  subdomain M {
    context Desk has handlers {
      aggregate Order {
        status: string
        operation ship(carrier: string) { status := carrier }
        operation confirm() extern { precondition status == "draft" }
      }
      aggregate Hold { reason: string }
      command ShipByHand { order: Order id }
      commandHandler ShipByHandHandler(cmd: ShipByHand) extern;
    }
  }
  api DeskApi has routes(of: M) { route POST "/ship-by-hand" send Desk.ShipByHand }
  storage pg { type: postgres }
  resource deskState { for: Desk, kind: state, use: pg }
  deployable d { platform: node  contexts: [Desk]  dataSources: [deskState]  serves: DeskApi  port: 4000 }
}
`;
const HANDLER = "desk/ship-by-hand-handler-impl.ts";
const EXTERN = "desk/order.extern.ts";
const FOLDER = "d/";

let generated: Map<string, string>;
let stubs: Map<string, string>;
beforeAll(async () => {
  const result = await generateSystemResult(SOURCE);
  const own = [...result.files].filter(([p]) => p.startsWith(FOLDER));
  generated = new Map(own.map(([p, text]) => [p.slice(FOLDER.length), text]));
  stubs = new Map([...result.hatches].map(([p, h]) => [p.slice(FOLDER.length), h.stub]));
}, 60_000);

/** The refusals of the stubs with `files` in place of, or beside, them. */
const judge = (files: Record<string, string>): HandWrittenRefusal[] =>
  judgeHandWritten({
    generated,
    roots: [...stubs.keys()],
    read: (p) => files[p] ?? stubs.get(p),
  });
const inHandler = (text: string): HandWrittenRefusal[] => judge({ [HANDLER]: text });

/** Each restricted name, and a module that declares it. */
const MODULES = [
  ...Object.values(NODE_FILES),
  authFile("callers"),
  authFile("middleware"),
  "platform/obs/als.ts",
  "desk/schema.ts",
].map((p) => p.replace(/\.ts$/, ""));
const RESTRICTED = RESTRICTED_IMPORTS.flatMap((rule) => {
  const module = MODULES.find((m) => rule.from(m));
  if (module === undefined) throw new Error(`no module for ${String(rule.names)}`);
  return (rule.names === "*" ? ["orders"] : rule.names).map((name) => ({ name, module }));
});

describe("a hand-written file", () => {
  it("passes as the stub `ddd scaffold` writes", () => {
    expect([...stubs.keys()].sort()).toEqual([EXTERN, HANDLER]);
    expect(judge({})).toEqual([]);
  });

  it.each(RESTRICTED)("may not import $name", ({ name, module }) => {
    const [refusal, ...more] = inHandler(`\nimport { ${name} } from "../${module}";\n`);
    expect(more).toEqual([]);
    expect(refusal).toMatchObject({
      path: HANDLER,
      line: 2,
      code: "loom.handwritten-import-refused",
    });
    expect(refusal!.message).toContain(`imports '${name}' from '../${module}'`);
  });

  it("is told what to write instead, for every restricted name", () => {
    const names = RESTRICTED_IMPORTS.flatMap((r) => (r.names === "*" ? ["*"] : r.names));
    expect(Object.keys(INSTEAD).sort()).toEqual([...new Set(names)].sort());
    const own = inHandler('import { own } from "../platform/work";')[0]!.message;
    expect(own).toContain("`ctx.work`");
    expect(own).toContain("`shipOrder(ctx.work, order, …)`");
  });

  it.each([
    ["a namespace", 'import * as work from "../platform/work";'],
    ["a dynamic import", 'const work = await import("../platform/work");'],
    ["a list over several lines", 'import {\n  own,\n} from "../platform/work";'],
    ["another name", 'import { own as whole } from "../platform/work.js";'],
    ["a re-export", 'export { own } from "../platform/work";'],
  ])("reaches a restricted name by %s", (_, text) => {
    // One refusal per kind of name the module restricts.
    expect([...new Set(inHandler(text).map((r) => r.line))]).toEqual([1]);
  });

  it.each([
    ['import { actAsUser } from "../platform/auth/middleware";', "actAsUser"],
    ['import { runAsUser as run } from "../platform/auth/middleware.js";', "runAsUser"],
    ['import * as auth from "../platform/auth/middleware";', "*"],
    ['import { requestWork } from "../platform/auth/callers";', "requestWork"],
    ['import { registerUserVerifier } from "../platform/auth/verifier";', "registerUserVerifier"],
    ['import { requestLog, requestContext } from "../platform/obs/als";', "requestContext"],
    ['import { requestContextStore } from "../platform/obs/als";', "requestContextStore"],
    ['const als = await import("../platform/obs/als");', "*"],
  ])("does not say who it runs for: %s", (text, name) => {
    const found = inHandler(text);
    expect(found.map((r) => r.code)).toEqual(["loom.handwritten-import-refused"]);
    expect(found[0]!.message).toContain(name === "*" ? "imports all of" : `imports '${name}'`);
    expect(found[0]!.message).toContain("`ctx.work` already carries the caller");
  });

  it("may log, and take a type of those modules", () => {
    expect(
      inHandler(`import { requestLog } from "../platform/obs/als";
import type { RequestContext } from "../platform/obs/als";
import { type EventOrigin } from "../platform/auth/middleware";`),
    ).toEqual([]);
  });

  it("may name one in a comment, and compute a path", () => {
    expect(
      inHandler(
        '// import { own } from "../platform/work";\n/*\nimport { own } from "../platform/work";\n*/\nconst x = await import(name);',
      ),
    ).toEqual([]);
  });

  it("is followed into the hand-written files it imports, by whatever name", () => {
    const refusals = judge({
      [HANDLER]: 'import { rows } from "./x.store";\nimport "../lib/setup";',
      "desk/x.store.ts": 'import { sqlOf } from "../platform/store";\nexport const rows = sqlOf;',
      "lib/setup/index.ts": 'import { withWork } from "../../platform/work";',
      "lib/unused.ts": 'import { own } from "../platform/work";',
    });
    expect(refusals.map((r) => `${r.path}:${r.line}`)).toEqual([
      "desk/x.store.ts:1",
      "lib/setup/index.ts:1",
    ]);
  });
});

describe("a generated store", () => {
  it.each(["import", "import type"])("is refused: %s", (verb) => {
    const refusals = inHandler(`${verb} { OrderRepository } from "./order.repository";`);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]!.message).toContain("as a type, `HandedOrderRepository`");
  });

  it("is not the port that types what a handler holds, nor a file of the author's", () => {
    expect(
      judge({
        [HANDLER]:
          'import type { HandedOrderRepository } from "./repository-ports";\nimport { x } from "./my.store";',
        "desk/my.store.ts": "export const x = 1;",
      }),
    ).toEqual([]);
  });
});

describe("the aggregate's class", () => {
  it.each([
    'import { Order } from "./order";',
    'import type { Order } from "./order";',
    'import { type Order } from "./order";',
    'import { OrderBase } from "./order.base";',
    'import { Order } from "./order.extern";',
    'import type * as order from "./order";',
  ])("is refused in a handler: %s", (text) => {
    const refusals = inHandler(text);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]!.message).toContain("`shipOrder(ctx.work, order, …)`");
    expect(refusals[0]!.message).not.toContain("newHold");
  });

  it("is refused in a helper a handler imports", () => {
    const refusals = judge({
      [HANDLER]: 'import { shipped } from "./help";',
      "desk/help.ts": 'import { Order } from "./order";\nexport const shipped = Order;',
    });
    expect(refusals.map((r) => r.path)).toEqual(["desk/help.ts"]);
  });

  it("is an `extern` operation's own to extend, and no other's", () => {
    const refusals = judge({
      [EXTERN]:
        'import { OrderBase } from "./order.base";\nimport { Hold } from "./hold";\nexport class Order extends OrderBase {}',
    });
    expect(refusals.map((r) => r.line)).toEqual([2]);
    expect(refusals[0]!.message).toContain("imports 'Hold' from './hold'");
  });
});

describe("a cast to a row mark", () => {
  const FROM_GATES = 'import type { ChangedOrder, LoadedOrder } from "./order.gates";\n';
  it.each([
    ["as tsc advises", `${FROM_GATES}save(order as unknown as ChangedOrder);`],
    ["outright", `${FROM_GATES}save(order as ChangedOrder);`],
    ["in brackets", `${FROM_GATES}save(<ChangedOrder>order);`],
    ["as a list", `${FROM_GATES}all(orders as unknown as readonly LoadedOrder[]);`],
    [
      "under another name",
      'import type { ChangedOrder as Done } from "./order.gates";\nsave(order as Done);',
    ],
    [
      "through the module",
      'import type * as gates from "./order.gates";\nsave(order as gates.NewOrder);',
    ],
    [
      "to the kit's own",
      'import type { Changed } from "../platform/row";\nsave(order as Changed<Row>);',
    ],
  ])("is refused %s", (_, text) => {
    expect(inHandler(text)).toMatchObject([{ line: 2, code: "loom.handwritten-cast-refused" }]);
  });

  it("is not a type of the author's own, nor an annotation", () => {
    expect(
      inHandler(
        `${FROM_GATES}type NewCustomer = { name: string };\nconst c = x as NewCustomer;\nconst row: ChangedOrder = await shipOrder(ctx.work, order, "DHL");\nconst s = "order as ChangedOrder";\nfunction f(p: Promise<ChangedOrder>) {}`,
      ),
    ).toEqual([]);
  });
});

describe("hono", () => {
  it.each([
    'import { Hono } from "hono";',
    'import { getContext } from "hono/context-storage";',
    'import { OpenAPIHono } from "@hono/zod-openapi";',
    'const { Hono } = await import("hono");',
  ])("is refused, so no answer is written by hand: %s", (text) => {
    expect(inHandler(`\n${text}`)).toMatchObject([
      { line: 2, code: "loom.handwritten-import-refused" },
    ]);
  });

  it("is not a type of it, a comment, or a `Response` that never leaves", () => {
    expect(
      inHandler(
        'import type { Context } from "hono";\n// import { Hono } from "hono";\nimport { x } from "honolulu";\nconst fake = new Response("{}");',
      ),
    ).toEqual([]);
  });
});
