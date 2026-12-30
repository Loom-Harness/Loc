// Models that validated clean and then broke the generated build because two
// names collided.  Each case pins one collision arm and, beside it, the
// neighbouring spelling that must stay legal (a gate that over-fires would
// pass the negative tests alone):
//
//   - one member namespace per aggregate / part / value object
//     (`loom.member-name-collision`)
//   - the same type name in two contexts one deployable hosts
//     (`loom.hosted-type-name-collision`)
//   - .NET: a domain type spelled like a resource package's root namespace, and
//     two members that differ only in the first letter's case
//     (`loom.dotnet-name-collision`)
//   - .NET: a lower-case commandHandler's emitted type / file names
//   - the emission sink refusing case-only path clashes

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { EmissionClobberError, emissionSink } from "../../src/util/emission-sink.js";
import { dotnetFile } from "../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

/** Phase ⑦ diagnostics (code + message) of a source, AST errors excluded. */
async function irDiagnostics(source: string): Promise<{ code?: string; message: string }[]> {
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)));
}

const TAIL = (platform: string, ctxs: string, ds: string) => `
  api A has routes(of: O)
  storage pg { type: postgres }
${ds}
  deployable d { platform: ${platformSource(platform)}  contexts: [${ctxs}]  serves: A  dataSources: [${ds
    .split("\n")
    .map((l) => l.trim().split(" ")[1])
    .filter(Boolean)
    .join(", ")}]  port: 8080 }`;

const oneContext = (aggregateBody: string, platform = "node"): string => `
system S {
  subdomain O { context C has handlers {
    aggregate Order has crud {
${aggregateBody}
    }
  } }
${TAIL(platform, "C", "  resource st { for: C, kind: state, use: pg }")}
}
language Domain { term Order { plural: Orders } }
`;

describe("loom.member-name-collision — one member namespace per aggregate", () => {
  it("refuses an operation named like a field (the node TS2300 shape)", async () => {
    const { errors } = await parseString(
      oneContext(`qty: int
      operation qty(n: int) { qty := n }`),
    );
    expect(errors.join("\n")).toMatch(
      /operation 'qty' in aggregate 'Order' reuses the name of the field/,
    );
  });

  it("refuses a value object function named like its field", async () => {
    const { errors } = await parseString(`
      system S { subdomain O { context C has handlers {
        valueObject Cost { amt: int  function amt(): int = 1 }
      } } }`);
    expect(errors.join("\n")).toMatch(
      /function 'amt' in value object 'Cost' reuses the name of the field/,
    );
  });

  it("refuses a function named like a derived field and an operation named like a function", async () => {
    const { errors } = await parseString(
      oneContext(`qty: int
      derived dbl: int = qty * 2
      function dbl(): int = qty
      function twice(): int = qty
      operation twice(n: int) { qty := n }`),
    );
    const joined = errors.join("\n");
    expect(joined).toMatch(
      /function 'dbl' in aggregate 'Order' reuses the name of the derived field/,
    );
    expect(joined).toMatch(
      /operation 'twice' in aggregate 'Order' reuses the name of the function/,
    );
  });

  it("refuses a callable named like a containment, and a part's function named like its field", async () => {
    const { errors } = await parseString(
      oneContext(`contains lines: Line[]
      operation lines(n: int) { }
      entity Line { x: int  function x(): int = 1 }`),
    );
    const joined = errors.join("\n");
    expect(joined).toMatch(
      /operation 'lines' in aggregate 'Order' reuses the name of the containment/,
    );
    expect(joined).toMatch(/function 'x' in entity 'Line' reuses the name of the field/);
  });

  it("NON-VACUITY: distinct names, and the canonical create / destroy, stay legal", async () => {
    const { errors } = await parseString(
      oneContext(`qty: int
      operation bump(n: int) { qty := qty + n }
      function double(): int = qty * 2`),
    );
    expect(errors).toEqual([]);
  });
});

const twoContexts = (second: string, depPlatform = "node", sameDeployable = true): string => `
system S {
  subdomain O {
    context Sales has handlers {
      enum Status { open, closed }
      valueObject Cost2 { amt: int }
      event Done { n: int }
      aggregate Order has crud { qty: int }
      workflow place { create(n: int) { precondition n > 0 } }
      command BumpIt { orderId: Order id }
      commandHandler bumpIt(cmd: BumpIt) { let o = Order.get(cmd.orderId) }
      payload Ping { a: int }
      domainService Calc { operation once(a: int): int { return a } }
    }
    context Billing has handlers {
${second}
    }
  }
  api A has routes(of: O)
  storage pg { type: postgres }
  resource s { for: Sales, kind: state, use: pg }
  resource b { for: Billing, kind: state, use: pg }
${
  sameDeployable
    ? `  deployable d { platform: ${platformSource(depPlatform)}  contexts: [Sales, Billing]  serves: A  dataSources: [s, b]  port: 8080 }`
    : `  deployable d { platform: ${platformSource(depPlatform)}  contexts: [Sales]  serves: A  dataSources: [s]  port: 8080 }
  deployable e { platform: ${platformSource(depPlatform)}  contexts: [Billing]  dataSources: [b]  port: 8081 }`
}
}
language Domain { term Order { plural: Orders } }
`;

describe("loom.hosted-type-name-collision — one deployable, one namespace per kind", () => {
  const codes = (ds: { code?: string; message: string }[]) =>
    ds.filter((d) => d.code === "loom.hosted-type-name-collision");

  for (const [label, decl] of [
    ["aggregate", "aggregate Order has crud { amt: int }\n"],
    ["workflow", "workflow place { create(n: int) { precondition n > 1 } }"],
    [
      "handler",
      "aggregate Inv has crud { z: int }\n\n command Raise { i: Inv id }  commandHandler bumpIt(cmd: Raise) { let o = Inv.get(cmd.i) }",
    ],
    ["payload", "payload Ping { b: int }"],
    ["domain service", "domainService Calc { operation twice(a: int): int { return a + a } }"],
  ] as const) {
    it(`refuses a ${label} declared by two contexts the deployable hosts`, async () => {
      const ds = codes(await irDiagnostics(twoContexts(decl)));
      expect(ds).toHaveLength(1);
      expect(ds[0].message).toContain(`${label} `);
      expect(ds[0].message).toContain("context 'Billing'");
      expect(ds[0].message).toContain("context 'Sales'");
    });
  }

  it("reports a scaffolded aggregate once: its scaffolded handlers and routes collide with it", async () => {
    const src = `
system S {
  subdomain O {
    context Sales has handlers { aggregate Order is optimisticallyConcurrent, has crud { n: int } }
    context Billing has handlers { aggregate Order is optimisticallyConcurrent, has crud { n: int } }
  }
  api A has routes(of: O)
  storage pg { type: postgres }
  resource s1 { for: Sales, kind: state, use: pg }
  resource s2 { for: Billing, kind: state, use: pg }
  deployable d { platform: node  contexts: [Sales, Billing]  serves: A  dataSources: [s1, s2]  port: 8080 }
}
language Domain { term Order { plural: Orders } }
`;
    const all = await irDiagnostics(src);
    expect(codes(all).map((d) => d.message.split(" ").slice(0, 2).join(" "))).toEqual([
      "aggregate 'Order'",
    ]);
    expect(all.map((d) => d.code)).not.toContain("loom.serves-route-duplicate");
  });

  it("compares names case-insensitively (a case-insensitive filesystem merges the files)", async () => {
    const ds = codes(await irDiagnostics(twoContexts("payload PING { a: int }")));
    expect(ds).toHaveLength(1);
  });

  it("NON-VACUITY: the same names on SEPARATE deployables, and distinct names, are legal", async () => {
    const decl = "aggregate Order has crud { amt: int }\n";
    expect(codes(await irDiagnostics(twoContexts(decl, "node", false)))).toEqual([]);
    expect(
      codes(await irDiagnostics(twoContexts("aggregate Invoice has crud { amt: int }\n"))),
    ).toEqual([]);
  });

  it("NON-VACUITY: a root-level value object / enum (the shared kernel) used by both contexts is one declaration", async () => {
    const src = `
valueObject Shared { amt: int }
enum Tier { a, b }
${twoContexts("aggregate Invoice has crud { s: Shared  t: Tier }\n").replace(
  "valueObject Cost2 { amt: int }",
  "",
)}`;
    expect(codes(await irDiagnostics(src))).toEqual([]);
  });

  const ROOTS = `payload Contact { email: string }
command Ping { note: string }
query Lookup { term: string }
response Summary { total: int }
error Missing { why: string }
`;
  const sharing = (body: (a: string) => string, platform = "node", roots = ROOTS) => `${roots}
system S {
  subdomain O {
    context Sales has handlers {
${body("A")}
    }
    context Billing has handlers {
${body("B")}
    }
  }
  api A has routes(of: O)
  storage pg { type: postgres }
  resource s { for: Sales, kind: state, use: pg }
  resource b { for: Billing, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)}  contexts: [Sales, Billing]  serves: A  dataSources: [s, b]  port: 8080 }
}`;

  it("a root-level payload / command / query / response / error used by both contexts is one declaration", async () => {
    const src = sharing(
      (a) => `      aggregate Agg${a} has crud { z: int }
      commandHandler Ping${a}(cmd: Ping): Contact or Missing { return Contact { email: cmd.note } }
      queryHandler Look${a}(q: Lookup): Summary { return Summary { total: 1 } }`,
    );
    expect(codes(await irDiagnostics(src))).toEqual([]);
  });

  it("a context's own record named like a root-level one still collides with the other context's copy", async () => {
    const src = sharing((a) =>
      a === "A"
        ? "      payload Contact { n: int }\n      aggregate AggA has crud { z: int }"
        : "      aggregate AggB has crud { z: int }",
    );
    const ds = codes(await irDiagnostics(src));
    expect(ds).toHaveLength(1);
    expect(ds[0].message).toContain("payload 'Contact'");
  });

  it("refuses a root-level record as a workflow create parameter, and accepts the recommended fixes", async () => {
    const wf = (param: string) => (a: string) =>
      `      workflow flow${a} { create(${param}) { let z = 1 } }`;
    const ds = codes(await irDiagnostics(sharing(wf("c: Contact"), "dotnet")));
    expect(ds).toHaveLength(1);
    expect(ds[0].message).toContain("root-level payload 'Contact' is the `create` parameter");
    expect(codes(await irDiagnostics(sharing(wf("email: string"), "dotnet")))).toEqual([]);
    const own = (a: string) =>
      `      payload Contact${a} { email: string }\n${wf(`c: Contact${a}`)(a)}`;
    expect(codes(await irDiagnostics(sharing(own, "dotnet", "")))).toEqual([]);
    // Node declares the shared record's schema once.
    expect(codes(await irDiagnostics(sharing(wf("c: Contact"))))).toEqual([]);
  });

  it("refuses one `T or E` result answered by two contexts on a frozen backend only", async () => {
    const handler = (err: (a: string) => string) => (a: string) =>
      `      error Bad${a} { why: string }\n      command Try${a} { n: string }\n      commandHandler Try${a}(cmd: Try${a}): string or ${err(a)} { return cmd.n }`;
    const shared = handler(() => "Missing");
    const ds = codes(await irDiagnostics(sharing(shared, "dotnet")));
    expect(ds).toHaveLength(1);
    expect(ds[0].message).toContain("same `T or E` result");
    expect(codes(await irDiagnostics(sharing(shared, "node")))).toEqual([]);
    expect(
      codes(
        await irDiagnostics(
          sharing(
            handler((a) => `Bad${a}`),
            "dotnet",
          ),
        ),
      ),
    ).toEqual([]);
  });

  it("a built-in enum or value object two contexts see is one declaration", async () => {
    const shared = `
system S {
  user { id: string  tenantId: Org id  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain O {
    tenancy using Org
    context Sales has handlers {
      aggregate Org is optimisticallyConcurrent, has crud { name: string }
      aggregate Deal is tenantOwned, timestamped, attributed, optimisticallyConcurrent has sharing, crud { total: Money }
      policy { allow share on Deal when currentUser.role == "m"  allow write own on Deal when currentUser.role == "m" }
    }
    context Billing has handlers {
      aggregate Bill is tenantOwned, timestamped, attributed, optimisticallyConcurrent has sharing, crud { total: Money }
      policy { allow share on Bill when currentUser.role == "m"  allow write own on Bill when currentUser.role == "m" }
    }
  }
  api A has routes(of: O)
  storage pg { type: postgres }
  resource s { for: Sales, kind: state, use: pg }
  resource b { for: Billing, kind: state, use: pg }
  deployable d { platform: node  contexts: [Sales, Billing]  serves: A  dataSources: [s, b]  port: 8080  auth: required  tenant: user.tenantId }
}`;
    const loom = lowerModel((await parseString(shared, { validate: false })).model);
    const contexts = loom.systems[0]!.subdomains[0]!.contexts;
    // Non-vacuity: both contexts really carry both built-ins.
    for (const c of contexts) {
      expect(c.enums.map((e) => e.name)).toEqual(
        expect.arrayContaining(["ShareGranteeKind", "Currency"]),
      );
      expect(c.valueObjects.map((v) => v.name)).toContain("Money");
    }
    expect(codes(await irDiagnostics(shared))).toEqual([]);
  });

  it("lets two hosted contexts answer permission queries, except on a frozen backend", async () => {
    const gated = (a: string) => `      aggregate Agg${a} has crud {
        open: bool = true
        operation close() when open { open := false }
      }`;
    expect(codes(await irDiagnostics(sharing(gated, "node", "")))).toEqual([]);
    const ds = codes(await irDiagnostics(sharing(gated, "dotnet", "")));
    expect(ds).toHaveLength(1);
    expect(ds[0].message).toContain("both answer permission queries");
  });

  it("refuses text parsing in two hosted contexts by naming the parse service, not its types", async () => {
    const parse = (a: string) => `      aggregate Agg${a} has crud {
        n: int?
        operation read(raw: string) {
          let i = raw.toInt()
          match i { int v => { n := v }  ParseError e => { n := null } }
        }
      }`;
    // Node keeps the two copies apart; a frozen project does not.
    expect(codes(await irDiagnostics(sharing(parse, "node", "")))).toEqual([]);
    const ds = codes(await irDiagnostics(sharing(parse, "dotnet", "")));
    expect(ds).toHaveLength(1);
    expect(ds[0].message).toContain("both parse text");
    expect(ds[0].message).not.toContain("Rename");
    // The recommended fix: one context parses.
    const one = sharing(
      (a) => (a === "A" ? parse(a) : "      aggregate AggB has crud { z: int }"),
      "dotnet",
      "",
    );
    expect(codes(await irDiagnostics(one))).toEqual([]);
  });

  it("lets two hosted contexts declare durable channels: each serves its own dead letters", async () => {
    const channel = (a: string) =>
      `      event Done${a} { n: int }\n      channel Jobs${a} { carries: Done${a}  delivery: queue  retention: work }`;
    expect(codes(await irDiagnostics(sharing(channel, "node", "")))).toEqual([]);
  });

  it("lets two hosted contexts use the audit store: each serves its own entries", async () => {
    const audit = "      policy { read AuditEntry requires true }";
    expect(codes(await irDiagnostics(sharing(() => audit, "node", "")))).toEqual([]);
  });

  it("reports two colliding shared aggregates once, not their `has sharing` types", async () => {
    const src = `
system S {
  user { id: string  tenantId: Org id  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain O {
    tenancy using Org
    context Sales has handlers {
      aggregate Org is optimisticallyConcurrent, has crud { name: string }
      aggregate Deal is tenantOwned, timestamped, attributed, optimisticallyConcurrent has sharing, crud { title: string }
      policy { allow share on Deal when currentUser.role == "m"  allow write own on Deal when currentUser.role == "m" }
    }
    context Billing has handlers {
      aggregate Deal is tenantOwned, timestamped, attributed, optimisticallyConcurrent has sharing, crud { title: string }
      policy { allow share on Deal when currentUser.role == "m"  allow write own on Deal when currentUser.role == "m" }
    }
  }
  api A has routes(of: O)
  storage pg { type: postgres }
  resource s { for: Sales, kind: state, use: pg }
  resource b { for: Billing, kind: state, use: pg }
  deployable d { platform: node  contexts: [Sales, Billing]  serves: A  dataSources: [s, b]  port: 8080  auth: required  tenant: user.tenantId }
}`;
    const ds = codes(await irDiagnostics(src));
    expect(ds.map((d) => d.message.split(" ").slice(0, 2).join(" "))).toEqual(["aggregate 'Deal'"]);
  });

  // A fold's row type, its file and its handlers all have the projection's name.
  const folds = (first: string, second: string, handlers: string) => {
    const context = (name: string, agg: string, event: string, fold: string) => `
    context ${name} ${handlers} {
      aggregate ${agg} is optimisticallyConcurrent has crud {
        code: string
        operation touch() { emit ${event} { row: id, code: code } }
      }
      ${handlers ? "" : `response ${agg}Response { code: string  rowVersion: int }`}
      event ${event} { row: ${agg} id, code: string }
      projection ${fold} key: ref { ref: ${agg} id  code: string?  on(e: ${event}) by e.row { code := e.code } }
    }`;
    return `
system S {
  subdomain D {${context("Sales", "Order", "Placed", first)}${context("Stock", "Item", "Moved", second)}
  }
  ${handlers ? "api A has routes(of: D)" : ""}
  storage pg { type: postgres }
  resource s { for: Sales, kind: state, use: pg }
  resource b { for: Stock, kind: state, use: pg }
  deployable d { platform: node  contexts: [Sales, Stock]  serves: ${handlers ? "A" : "none"}  dataSources: [s, b]  port: 8080 }
}
language Domain { term Order { plural: Orders } term Item { plural: Items } term Seen { plural: Seens } term Viewed { plural: Vieweds } }`;
  };
  it.each([
    "",
    "has handlers",
  ])("refuses two projections of one name once (%s)", async (handlers) => {
    const names = (ds: { code?: string; message: string }[]) =>
      codes(ds).map((d) => d.message.split(" ").slice(0, 5).join(" "));
    expect(names(await irDiagnostics(folds("Seen", "Seen", handlers)))).toEqual([
      "projection 'Seen' in context 'Stock'",
    ]);
    expect(names(await irDiagnostics(folds("Seen", "Viewed", handlers)))).toEqual([]);
  });

  it("is a refusal, not a crash: generation never reaches the emitters", async () => {
    await expect(
      generateSystemFiles(twoContexts("payload Ping { b: int }", "dotnet")),
    ).rejects.toThrow(/hosted-type-name-collision/);
  });
});

const dotnetMail = (aggName: string, extra = "", platform = "dotnet"): string => `
system P {
  subdomain O {
    context C has handlers {
      aggregate ${aggName} has crud { name: string${extra} }
      workflow remind { create(to: string) { mail.send(to, "Hi", "Hello") } }
    }
  }
  api A has routes(of: O)
  storage pg { type: postgres }
  storage mailServer { type: smtp, config: { from: "no-reply@p.test" } }
  resource st { for: C, kind: state, use: pg }
  resource mail { for: C, kind: mailer, use: mailServer }
  deployable d { platform: ${platformSource(platform)}  contexts: [C]  dataSources: [st, mail]  serves: A  port: 4000 }
}`;

describe("loom.dotnet-name-collision — package namespaces and case-only member pairs", () => {
  const dn = (ds: { code?: string; message: string }[]) =>
    ds.filter((d) => d.code === "loom.dotnet-name-collision");

  it("refuses an aggregate named after the root namespace MailKit's BouncyCastle declares", async () => {
    const ds = dn(await irDiagnostics(dotnetMail("Org")));
    expect(ds).toHaveLength(1);
    expect(ds[0].message).toContain("root namespace is 'Org'");
    expect(ds[0].message).toContain("resource 'mail'");
  });

  it("NON-VACUITY: the same name without the mailer, on node, or a near name is legal", async () => {
    expect(dn(await irDiagnostics(dotnetMail("Org", "", "node")))).toEqual([]);
    expect(dn(await irDiagnostics(dotnetMail("Organisation")))).toEqual([]);
    const noMail = dotnetMail("Org")
      .replace('workflow remind { create(to: string) { mail.send(to, "Hi", "Hello") } }', "")
      .replace("resource mail { for: C, kind: mailer, use: mailServer }", "")
      .replace("dataSources: [st, mail]", "dataSources: [st]");
    expect(dn(await irDiagnostics(noMail))).toEqual([]);
  });

  it("refuses two members C# spells identically (qty / Qty) and leaves other backends alone", async () => {
    const body = (platform: string) =>
      oneContext(
        `qty: int
      function Qty(): int = qty`,
        platform,
      );
    const ds = dn(await irDiagnostics(body("dotnet")));
    expect(ds).toHaveLength(1);
    expect(ds[0].message).toContain("both emits as the C# member 'Qty'");
    expect(dn(await irDiagnostics(body("node")))).toEqual([]);
  });
});

describe("dotnet commandHandler type and file names", () => {
  const src = (handler: string) => `
system S {
  subdomain O { context O has handlers {
    aggregate Order is optimisticallyConcurrent, has crud {
      qty: int
      operation bump(n: int) { qty := qty + n }
    }
    command RaiseQty { orderId: Order id  n: int }
    commandHandler ${handler}(cmd: RaiseQty) {
      let o = Order.get(cmd.orderId)
      o.bump(cmd.n)
    }
  } }
  api A has routes(of: O) { route POST "/orders/{orderId}/bump" send O.RaiseQty }
  storage pg { type: postgres }
  resource s { for: O, kind: state, use: pg }
  deployable d { platform: dotnet  contexts: [O]  serves: A  dataSources: [s]  port: 8080 }
}
language Domain { term Order { plural: Orders } }
`;

  it("PascalCases a lower-case handler, so it replaces the operation's command instead of duplicating it", async () => {
    const files = await generateSystemFiles(src("bump"));
    const commands = [...files.keys()].filter((p) =>
      /Commands\/[Bb]ump(Command|Handler)\.cs$/.test(p),
    );
    expect(commands.sort()).toEqual([
      "d/O/Application/Orders/Commands/BumpCommand.cs",
      "d/O/Application/Orders/Commands/BumpHandler.cs",
    ]);
    // The handler's record (its own `orderId` parameter), not the operation's auto command.
    expect(dotnetFile(files, "d/Application/Orders/Commands/BumpCommand.cs")).toContain(
      "OrderId OrderId",
    );
    expect(dotnetFile(files, "d/Application/Orders/Commands/BumpHandler.cs")).toContain(
      "class BumpHandler",
    );
  });

  it("emits byte-identical output for the PascalCase spelling", async () => {
    const lower = await generateSystemFiles(src("bump"));
    const upper = await generateSystemFiles(src("Bump"));
    expect(dotnetFile(lower, "d/Application/Orders/Commands/BumpCommand.cs")).toBe(
      dotnetFile(upper, "d/Application/Orders/Commands/BumpCommand.cs"),
    );
  });
});

describe("EmissionSink — case-only path clashes", () => {
  it("refuses two paths that differ only by case, naming both", () => {
    const out = emissionSink("probe");
    out.set("Application/BumpCommand.cs", "a");
    expect(() => out.set("Application/bumpCommand.cs", "b")).toThrow(EmissionClobberError);
    try {
      out.set("Application/bumpCommand.cs", "b");
    } catch (e) {
      expect((e as Error).message).toContain('"Application/BumpCommand.cs"');
      expect((e as Error).message).toContain("case-insensitive");
    }
  });

  it("still allows an identical re-write, a deliberate replace, and a path reused after delete", () => {
    const out = emissionSink("probe");
    out.set("a/X.cs", "1");
    expect(() => out.set("a/X.cs", "1")).not.toThrow();
    out.replace("a/X.cs", "2");
    out.delete("a/X.cs");
    expect(() => out.set("a/x.cs", "3")).not.toThrow();
  });
});
