// ---------------------------------------------------------------------------
// Ruling D1 (docs/decisions.md D-REACTOR-SYSTEM-PRINCIPAL): an event reactor —
// a workflow's event-triggered `create(e) by …` starter or `on(e)`
// subscription — runs as the SYSTEM principal, and gates are evaluated
// against it.  Two things become statically knowable, and the IR validator
// reports both:
//
//   - `loom.reactor-gate-unsatisfiable` (warning): the reactor reaches a
//     `requires` that reads `currentUser` and never admits `isSystem`.  With
//     every claim empty that gate refuses every event.
//   - `loom.timer-tenant-read` (error): a reactor on a TIMER tick reads a
//     tenant-owned aggregate without `ignoring tenantOwned`.  A tick has no
//     tenant, so the filter would match nothing.
//
// Plus the language surface itself: `currentUser.isSystem` types as `bool`,
// and `isSystem` / `causedBy` are reserved claim names.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { resolveToSource } from "../../src/ir/types/origin.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

async function diags(source: string) {
  const { model, doc } = await parseString(source);
  const ast = (doc.diagnostics ?? []).filter((d) => d.severity === 1).map((d) => d.message);
  const ir = validateLoomModel(enrichLoomModel(lowerModel(model)));
  return { ast, ir };
}

/** An event-triggered starter sends a command whose handler runs an operation's
 *  gate, which reads the caller's permissions. */
const reactor = (gate: string, trigger = "create(e: Shipped) by e.order") => `
system S {
  user { id: guid  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    permissions { close }
    context Ord has handlers {
      aggregate Order has crud {
        code: string
        done: bool
        derived display: string = code
        operation finish() requires ${gate} {
          done := true
        }
      }
      event Shipped is tenantOwned { order: Order id, at: datetime }
      aggregate Box has crud {
        label: string
        derived display: string = label
        operation ship(o: Order id) { emit Shipped { order: o, at: now() } }
      }
      workflow closeOrder {
        orderRef: Order id
        ${trigger} {
          send FinishOrder { id: ${trigger.startsWith("create(orderRef") ? "orderRef" : "e.order"} }
        }
      }
    }
  }
  storage primary { type: postgres }
  resource st { for: Ord, kind: state, use: primary }
  deployable api { platform: node, contexts: [Ord], resources: [st], port: 3000, auth: required, serves: none }
}
language Domain { term Order { plural: Orders } term Box { plural: Boxes } }
`;

const CLAIMS_GATE = "currentUser.permissions.contains(permissions.close)";

describe("loom.seed-gate-unsatisfiable", () => {
  /** A state-based create and an event-sourced one behind `gate`, seeded. */
  const seeded = (gate: string, raw = "") => `
system S {
  user { id: guid  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    permissions { close }
    context Ord has handlers {
      aggregate Rule { name: string  create(name: string) requires ${gate} { name := name } }
      event Opened { book: Book id, owner: string }
      aggregate Book persistedAs: eventLog {
        owner: string
        create open(owner: string) requires ${gate} { emit Opened { book: id, owner: owner } }
        apply(e: Opened) { owner := e.owner }
      }
      seed default ${raw} { Rule { ${raw && `id: "11111111-1111-1111-1111-111111111111", `}name: "a" } }
      ${raw ? "" : 'seed default { Rule { name: "b" }  Book { owner: "o" } }'}
    }
  }
  storage primary { type: postgres }
  resource st { for: Ord, kind: state, use: primary }
  resource lg { for: Ord, kind: eventLog, use: primary }
  deployable api { platform: node, contexts: [Ord], resources: [st, lg], port: 3000, auth: required, serves: none }
}
language Domain { term Rule { plural: Rules } term Book { plural: Books } }
`;
  const hits = async (source: string) => {
    const { ast, ir } = await diags(source);
    expect(ast).toEqual([]);
    return ir.filter((d) => d.code === "loom.seed-gate-unsatisfiable");
  };

  it("refuses a seed behind a gate the system principal never passes, once per aggregate", async () => {
    const found = await hits(seeded(CLAIMS_GATE));
    expect(found.map((d) => d.severity)).toEqual(["error", "error"]);
    expect(found.map((d) => /'(\w+)' is created/.exec(d.message)?.[1])).toEqual(["Rule", "Book"]);
    // Both ways out.
    expect(found[0]!.message).toContain(`requires currentUser.isSystem or ${CLAIMS_GATE}`);
    expect(found[0]!.message).toContain("seed … raw");
  });

  it("takes either way out, and leaves a gate that depends on the row to run time", async () => {
    expect(await hits(seeded(`currentUser.isSystem or ${CLAIMS_GATE}`))).toEqual([]);
    expect(await hits(seeded(CLAIMS_GATE, "raw"))).toEqual([]);
    const taken = 'currentUser.isSystem and not exists Rule as r where r.name == "a"';
    expect(await hits(seeded(taken))).toEqual([]);
  });
});

describe("loom.observe-gate-unsatisfiable", () => {
  /** Two observers that append a row whose create is behind `gate`. */
  const observed = (
    gate: string,
    observers = `observe onUpdate { Line.create(note: title) }
        observe onDelete { Line.create(note: title) }`,
  ) => `
system S {
  user { id: guid  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    permissions { close }
    context Ord has handlers {
      aggregate Line is appendOnly { note: string  create(note: string) requires ${gate} { } }
      aggregate Order has crud {
        title: string
        ${observers}
      }
    }
  }
  storage primary { type: postgres }
  resource st { for: Ord, kind: state, use: primary }
  deployable api { platform: node, contexts: [Ord], resources: [st], port: 3000, auth: required, serves: none }
}
language Domain { term Line { plural: Lines } term Order { plural: Orders } }
`;
  const hits = async (gate: string, observers?: string) => {
    const { ast, ir } = await diags(observed(gate, observers));
    expect(ast).toEqual([]);
    return ir.filter((d) => d.code === "loom.observe-gate-unsatisfiable");
  };

  it("refuses an observer whose row the system may never create, once per target", async () => {
    const found = await hits(CLAIMS_GATE);
    expect(found.map((d) => d.severity)).toEqual(["error"]);
    expect(found[0]!.message).toContain(`requires currentUser.isSystem or ${CLAIMS_GATE}`);
  });

  it("refuses a read observer the same way: every read of the row would fail", async () => {
    const reads = "observe onRead { Line.create(note: served.id) }";
    expect(await hits(CLAIMS_GATE, reads)).toHaveLength(1);
    expect(await hits(`currentUser.isSystem or ${CLAIMS_GATE}`, reads)).toEqual([]);
  });

  it("takes a gate that admits the system, for some rows or for all", async () => {
    expect(await hits(`currentUser.isSystem or ${CLAIMS_GATE}`)).toEqual([]);
    expect(await hits(`(currentUser.isSystem and note != "x") or ${CLAIMS_GATE}`)).toEqual([]);
    expect(await hits('note != "x"')).toEqual([]);
  });
});

describe("loom.reactor-gate-unsatisfiable (ruling D1)", () => {
  it("refuses a sent command whose claims gate has no isSystem disjunct", async () => {
    const { ast, ir } = await diags(reactor(CLAIMS_GATE));
    expect(ast).toEqual([]);
    const hit = ir.filter((d) => d.code === "loom.reactor-gate-unsatisfiable");
    expect(hit).toHaveLength(1);
    expect(hit[0]!.severity).toBe("error");
    expect(hit[0]!.message).toContain("closeOrder.create(e: Shipped)");
    expect(hit[0]!.message).toContain("the command 'FinishOrder'");
    expect(hit[0]!.message).toContain(`currentUser.isSystem or ${CLAIMS_GATE}`);
  });

  it("only warns about the reactor's own gate", async () => {
    const src = reactor("true").replace(
      "create(e: Shipped) by e.order {",
      `create(e: Shipped) by e.order requires ${CLAIMS_GATE} {`,
    );
    const { ir } = await diags(src);
    const hit = ir.filter((d) => d.code === "loom.reactor-gate-unsatisfiable");
    expect(hit.map((d) => d.severity)).toEqual(["warning"]);
  });

  it("asks the same of an `on(e)` subscription", async () => {
    const src = reactor(CLAIMS_GATE).replace(
      "create(e: Shipped) by e.order {",
      "create(orderRef: Order id) { }\n        on(e: Shipped) by e.order {",
    );
    const { ir } = await diags(src);
    const hit = ir.filter((d) => d.code === "loom.reactor-gate-unsatisfiable");
    expect(hit.map((d) => d.message.includes("closeOrder.on(e: Shipped)"))).toEqual([true]);
  });

  it("is not satisfied when `isSystem` stands beside a claim test it cannot satisfy", async () => {
    // The claim is absent for the system principal, so neither conjunct order
    // nor a negation lets it through; mentioning `isSystem` is not enough.
    for (const gate of [`currentUser.isSystem and not ${CLAIMS_GATE}`, `not ${CLAIMS_GATE}`]) {
      const { ir } = await diags(reactor(gate));
      expect(ir.filter((d) => d.code === "loom.reactor-gate-unsatisfiable")).toHaveLength(1);
    }
  });

  it("fires when the sent handler loads a row behind a read gate", async () => {
    const src = (read: string) =>
      reactor("true").replace(
        "      event Shipped is",
        `      policy { read Order requires ${read} }\n      event Shipped is`,
      );
    const { ast, ir } = await diags(src(CLAIMS_GATE));
    expect(ast).toEqual([]);
    const hit = ir.filter((d) => d.code === "loom.reactor-gate-unsatisfiable");
    expect(hit).toHaveLength(1);
    // The operation admits the system; the rule on the row is what stops it.
    expect(hit[0]!.message).toContain(`The rule \`read Order requires ${CLAIMS_GATE}\` stops`);
    expect(hit[0]!.message).toContain("the command 'FinishOrder'");
    expect(hit[0]!.message).toContain(
      `\`read Order requires currentUser.isSystem or ${CLAIMS_GATE}\``,
    );
    const at = resolveToSource(hit[0]!.origin)?.span.start;
    expect(src(CLAIMS_GATE).slice(0, at)).toMatch(/policy \{ read Order $/);
    const admitted = await diags(src(`currentUser.isSystem or ${CLAIMS_GATE}`));
    expect(admitted.ast).toEqual([]);
    expect(admitted.ir.filter((d) => d.code === "loom.reactor-gate-unsatisfiable")).toEqual([]);
  });

  it("spells a role as the model does, by its bare name", async () => {
    const roles = (gate: string) =>
      reactor(gate)
        .replace("system S {", "system S {\n  roles { boss }")
        .replace("permissions: string[] }", "role: string  permissions: string[] }");
    const { ast, ir } = await diags(roles("currentUser.role == boss"));
    expect(ast).toEqual([]);
    const hit = ir.filter((d) => d.code === "loom.reactor-gate-unsatisfiable");
    expect(hit).toHaveLength(1);
    expect(hit[0]!.message).toContain(
      "`requires currentUser.isSystem or currentUser.role == boss`",
    );
  });

  it("is silent once the gate admits the system principal", async () => {
    const { ast, ir } = await diags(reactor(`currentUser.isSystem or ${CLAIMS_GATE}`));
    expect(ast).toEqual([]);
    expect(ir.filter((d) => d.code === "loom.reactor-gate-unsatisfiable")).toEqual([]);
    expect(ir.filter((d) => d.severity === "error")).toEqual([]);
  });

  it("is silent for a COMMAND-triggered workflow (a request principal exists)", async () => {
    const { ir } = await diags(reactor(CLAIMS_GATE, "create(orderRef: Order id)"));
    expect(ir.filter((d) => d.code === "loom.reactor-gate-unsatisfiable")).toEqual([]);
  });

  it("is silent for a gate that never reads the principal", async () => {
    const { ir } = await diags(reactor('this.code != ""'));
    expect(ir.filter((d) => d.code === "loom.reactor-gate-unsatisfiable")).toEqual([]);
  });
});

describe("loom.reactor-gate-unsatisfiable across contexts", () => {
  const OPEN = 'currentUser.id != ""';
  /** A timer's tick in `Clock` sends a command into `P` for each tenant, and a
   *  reaction in `Q` sends one whose handler saves a row naming a `P.T`. */
  const model = (o: {
    read?: string;
    field?: string;
    send?: string;
    platform?: string;
    /** `Row` is a stream; `Q` keeps its log alone, or beside a state. */
    stream?: "log" | "both";
  }) => `
system S {
  roles { janitor  auditor }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  user Janitor { role: janitor }
  subdomain D {
    tenancy using Org { }
    context Dir has handlers { aggregate Org has crud { name: string } }
    context P has handlers, multitenancy {
      aggregate T { n: int  create(n: int) { }  operation bump() requires currentUser.isSystem { n := n + 1 } }
      policy { read T requires ${o.read ?? OPEN} }
      criterion Every() of T = this.n >= 0
      published command BumpAll { by: int }
      commandHandler BumpAll(cmd: BumpAll) requires currentUser.isSystem { for t in T.all(Every()) { t.bump() } }
    }
    context Clock {
      event Tick { at: datetime }
      workflow Nightly { on(t: Tick) { for o in Org.all() { with currentTenant = o.id { send P.BumpAll { by: 1 } } } } }
    }
    context Q has handlers, multitenancy {
      event Done is tenantOwned { t: P.T id, org: Dir.Org id }
      ${
        o.stream
          ? `event Kept is tenantOwned { row: Row id  t: P.T id }
      aggregate Row persistedAs: eventLog {
        t: P.T id
        create(t: P.T id, org: Dir.Org id) { emit Kept { row: id, t: t } }
        apply(k: Kept) { t := k.t }
      }`
          : `aggregate Row { t: ${o.field ?? "P.T id"}  org: Dir.Org id  create(t: P.T id${/\?/.test(o.field ?? "") ? "?" : ""}, org: Dir.Org id) { } }`
      }
      command Keep { t: P.T id${/\?/.test(o.field ?? "") ? "?" : ""}, org: Dir.Org id }
      commandHandler Keep(cmd: Keep) requires currentUser.isSystem { let r = Row.create(cmd.t, cmd.org) }
      workflow Follow { ref: P.T id  create(e: Done) by e.t { ${o.send ?? "send Keep { t: e.t, org: e.org }"} } }
    }
  }
  storage pg { type: postgres }
  resource a { for: Dir, kind: state, use: pg }
  resource b { for: P, kind: state, use: pg }
  resource c { for: Clock, kind: state, use: pg }
  ${o.stream === "log" ? "" : "resource q { for: Q, kind: state, use: pg }"}
  ${o.stream ? "resource l { for: Q, kind: eventLog, use: pg }" : ""}
  deployable d { platform: ${o.platform ?? "node"}, contexts: [Dir, P, Clock, Q], resources: [${{ log: "a, b, c, l", both: "a, b, c, q, l", state: "a, b, c, q" }[o.stream ?? "state"]}], port: 3000, auth: required, serves: none }
}`;
  const hits = async (o: Parameters<typeof model>[0]) => {
    const { ast, ir } = await diags(model(o));
    expect(ast).toEqual([]);
    return ir.filter((d) => d.code === "loom.reactor-gate-unsatisfiable");
  };

  it("refuses a timer's send into another context, naming listener, command and gate", async () => {
    const found = (await hits({})).filter((d) => d.source === "Clock/Nightly");
    expect(found.map((d) => d.severity)).toEqual(["error"]);
    expect(found[0]!.message).toContain("Nightly.on(t: Tick)");
    expect(found[0]!.message).toContain("the command 'P.BumpAll'");
    expect(found[0]!.message).toContain(`requires ${OPEN}`);
  });

  it("refuses a reaction whose save names a row it may not read, and only that reference", async () => {
    const found = (await hits({})).filter((d) => d.source === "Q/Follow");
    // `Row.org` names the registry, whose read gate a save never asks.
    expect(found.map((d) => d.severity)).toEqual(["error"]);
    expect(found[0]!.message).toContain("Follow.create(e: Done)");
    expect(found[0]!.message).toContain("'Row.t'");
    expect(found[0]!.message).toContain("'P.T'");
  });

  it.each([
    "log",
    "both",
  ] as const)("admits a reaction whose save appends to a stream, which asks it no read gate (%s)", async (stream) => {
    const found = await hits({ stream });
    expect(found.map((d) => d.source)).toEqual(["Clock/Nightly"]);
  });

  it("still refuses a stream's save that runs as a service principal the gate shuts out", async () => {
    const saves = async (role: string) => {
      const { ir } = await diags(
        model({
          stream: "log",
          send: "with currentUser = Janitor { send Keep { t: e.t, org: e.org } }",
          read: `currentUser.isSystem or currentUser.role == ${role}`,
        }),
      );
      return ir.filter(
        (d) => d.code === "loom.service-gate-unsatisfiable" && d.message.includes("saves 'Row.t'"),
      );
    };
    expect((await saves("auditor")).map((d) => d.severity)).toEqual(["error"]);
    expect(await saves("janitor")).toEqual([]);
  });

  it("is silent once the read gate admits the system principal", async () => {
    expect(await hits({ read: `currentUser.isSystem or ${OPEN}` })).toEqual([]);
  });

  it("leaves a reference that may be empty to run time", async () => {
    const found = await hits({ field: "P.T id?", send: "send Keep { t: e.t, org: e.org }" });
    expect(found.map((d) => d.source)).toEqual(["Clock/Nightly"]);
  });

  it("asks nothing of a send that runs as the user behind the event", async () => {
    const found = await hits({
      send: "with currentUser = cause { send Keep { t: e.t, org: e.org } }",
    });
    expect(found.map((d) => d.source)).toEqual(["Clock/Nightly"]);
  });
});

describe("currentUser.isSystem — the language surface", () => {
  it("types as bool: assignable to a bool field, no unknown-claim diagnostic", async () => {
    const src = reactor(`currentUser.isSystem or ${CLAIMS_GATE}`).replace(
      "done := true",
      "done := currentUser.isSystem",
    );
    const { ast, ir } = await diags(src);
    expect(ast).toEqual([]);
    expect(ir.filter((d) => d.severity === "error")).toEqual([]);
    // The LOWERED member carries its type too — every backend renders off it.
    const { model } = await parseString(src);
    const found: unknown[] = [];
    const visit = (n: unknown): void => {
      if (Array.isArray(n)) for (const x of n) visit(x);
      else if (n && typeof n === "object") {
        const o = n as Record<string, unknown>;
        if (o.kind === "member" && o.member === "isSystem") found.push(o.memberType);
        for (const v of Object.values(o)) visit(v);
      }
    };
    visit(lowerModel(model));
    expect(found.length).toBeGreaterThan(0);
    for (const t of found) expect(t).toEqual({ kind: "primitive", name: "bool" });
  });

  it("reserves `isSystem` and `causedBy` as claim names", async () => {
    for (const name of ["isSystem", "causedBy"]) {
      const src = reactor(`currentUser.isSystem or ${CLAIMS_GATE}`).replace(
        "user { id: guid  permissions: string[] }",
        `user { id: guid  permissions: string[]  ${name}: string }`,
      );
      const { ir } = await diags(src);
      expect(
        ir
          .filter((d) => d.code === "loom.user-reserved-field")
          .map((d) => d.message.includes(name)),
      ).toEqual([true]);
    }
  });

  it("reserves `operatingTenant` in a system with tenancy, on every platform", async () => {
    const src = (tenancy: string, platform: string) => `
system S {
  user { id: string  tenantId: Org id  operatingTenant: string }
  subdomain D { ${tenancy}
    context C has handlers { aggregate Org is optimisticallyConcurrent { name: string } }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${platform} contexts: [C] resources: [st] serves: A port: 4000 }
}`;
    const reserved = async (source: string): Promise<string[]> =>
      (await diags(source)).ir
        .filter((d) => d.code === "loom.user-reserved-field")
        .map((d) => d.message);
    for (const platform of ["node", "dotnet", "java", "python", "elixir"]) {
      const found = await reserved(src("tenancy using Org { }", platform));
      expect(found.length, platform).toBe(1);
      expect(found[0]).toContain("'operatingTenant'");
    }
    // Without tenancy it is an ordinary claim name.
    expect(await reserved(src("", "node"))).toEqual([]);
  });
});

/** A timer tick (tenant-less: a timer fires with no tenant) drives an event starter
 *  that reads a tenant-owned aggregate. */
const timer = (read: "scoped" | "anyTenant" | "findScoped" | "findAnyTenant") => `
system Sweeper {
  user { id: guid  tenantId: Organization id }
  auth { provider: keycloak  enforcement: opt }
  subdomain Ops {
    tenancy using Organization
    context Jobs has handlers {
      aggregate Sweep { runId: string }
      criterion EverySweep of Sweep = true
      event SweepTick { at: datetime }
      aggregate Job is tenantOwned has crud {
        code: string
        done: bool
        derived display: string = code
        operation close() { done := true }
      }
      criterion ByCode(c: string) of Job = this.code == c
      workflow sweepRun {
        on(t: SweepTick) {
          ${
            read === "scoped" || read === "anyTenant"
              ? `let js = Job.all(ByCode("x"))${read === "anyTenant" ? " ignoring tenantOwned" : ""}
          for j in js { ${read === "anyTenant" ? "with currentTenant = j.tenant { send CloseJob { id: j.id } }" : "send CloseJob { id: j.id }"} }`
              : `let j = Job.find(ByCode("x"))${read === "findAnyTenant" ? " ignoring tenantOwned" : ""}
          if let k = j { ${read === "findAnyTenant" ? "with currentTenant = k.tenant { send CloseJob { id: k.id } }" : "send CloseJob { id: k.id }"} }`
          }
        }
      }
    }
    context Accounts has handlers {
      aggregate Organization has crud { name: string }
      policy { write Organization requires currentUser.isSystem }
    }
  }
  storage pg { type: postgres }
  resource js { for: Jobs, kind: state, use: pg }
  resource acc { for: Accounts, kind: state, use: pg }
  deployable api { platform: node, contexts: [Jobs, Accounts], resources: [js, acc], port: 4000, auth: required, tenant: user.tenantId, serves: none }
  timerSource nightly { for: SweepTick, cron: "0 3 * * *" }
}
language Domain { term Sweep { plural: Sweeps } term Job { plural: Jobs } term Organization { plural: Organizations } }
`;

describe("loom.timer-tenant-read (ruling D1)", () => {
  it("refuses a tenant-scoped read from a timer-driven reactor", async () => {
    const { ast, ir } = await diags(timer("scoped"));
    expect(ast).toEqual([]);
    const hit = ir.filter((d) => d.code === "loom.timer-tenant-read");
    expect(hit).toHaveLength(1);
    expect(hit[0]!.severity).toBe("error");
    expect(hit[0]!.message).toContain("timer 'nightly'");
    expect(hit[0]!.message).toContain("Jobs.all(findAllByByCode)");
  });

  it("names the surface verb for a let-bound id read, never the IR method", async () => {
    // A tick carries no id, so the reaction gets one from a row it looped over.
    const src = timer("scoped")
      .replace(
        "aggregate Sweep { runId: string }",
        "aggregate Sweep { runId: string  job: Job id }",
      )
      .replace(
        `let js = Job.all(ByCode("x"))
          for j in js { send CloseJob { id: j.id } }`,
        `for s in Sweep.all(EverySweep, page: { offset: 0, limit: 10 }) {
            let j = Job.get(s.job)
            send CloseJob { id: j.id }
          }`,
      );
    const { ir } = await diags(src);
    const hit = ir.filter((d) => d.code === "loom.timer-tenant-read");
    expect(hit).toHaveLength(1);
    expect(hit[0]!.message).toContain("Jobs.get(…)");
    expect(hit[0]!.message).not.toContain("getById");
  });

  it("accepts the read once it is explicitly cross-tenant (`ignoring tenantOwned`)", async () => {
    const { ir } = await diags(timer("anyTenant"));
    expect(ir.filter((d) => d.code === "loom.timer-tenant-read")).toEqual([]);
    expect(ir.filter((d) => d.severity === "error")).toEqual([]);
  });

  it("refuses a `let`-bound single-row read that keeps the tenant filter", async () => {
    const { ir } = await diags(timer("findScoped"));
    expect(ir.filter((d) => d.code === "loom.timer-tenant-read")).toHaveLength(1);
  });

  it("accepts a `let`-bound single-row read widened with `ignoring tenantOwned`", async () => {
    const { ir } = await diags(timer("findAnyTenant"));
    expect(ir.filter((d) => d.code === "loom.timer-tenant-read")).toEqual([]);
    expect(ir.filter((d) => d.severity === "error")).toEqual([]);
  });

  it("does not fire for the same read when no timer drives the event", async () => {
    const src = timer("scoped").replace(
      `  timerSource nightly { for: SweepTick, cron: "0 3 * * *" }\n`,
      "",
    );
    const { ir } = await diags(src);
    expect(ir.filter((d) => d.code === "loom.timer-tenant-read")).toEqual([]);
  });
});

/** Every way a timer reactor's body reaches a repository. */
describe("loom.timer-tenant-read reads every read form", () => {
  const withBody = (body: string, members = "") =>
    timer("scoped")
      .replace(
        `let js = Job.all(ByCode("x"))
          for j in js { send CloseJob { id: j.id } }`,
        body,
      )
      .replace("workflow sweepRun {", `${members}\n      workflow sweepRun {`);
  const hits = async (src: string) => {
    const { ast, ir } = await diags(src);
    expect(ast).toEqual([]);
    expect(ir.filter((d) => d.severity === "error" && d.code !== "loom.timer-tenant-read")).toEqual(
      [],
    );
    return ir.filter((d) => d.code === "loom.timer-tenant-read").map((d) => d.message);
  };
  const service = (widen: string) =>
    `domainService Counting { operation open(): int { let js = Job.all(ByCode("x"))${widen}  return js.count } }`;

  it.each([
    ["an `if let` criterion source", `if let j = Job.find(ByCode("x")) { let c = j.code }`],
    ["a read nested in `if`", `if t.at > now() { let js = Job.all(ByCode("x")) }`],
  ])("refuses %s", async (_name, body) => {
    expect(await hits(withBody(body))).toHaveLength(1);
  });

  it("accepts an `if let` source widened with `ignoring tenantOwned`", async () => {
    const body = `if let j = Job.find(ByCode("x")) ignoring tenantOwned {
            with currentTenant = j.tenant { send CloseJob { id: j.id } }
          }`;
    expect(await hits(withBody(body))).toEqual([]);
  });

  it("judges an `if let` over a bound local by the read that bound it", async () => {
    const body = `let x = Job.find(ByCode("x")) ignoring tenantOwned
          if let j = x {
            with currentTenant = j.tenant { send CloseJob { id: j.id } }
          }`;
    expect(await hits(withBody(body))).toEqual([]);
  });

  it("refuses a read a called domain service makes, and accepts it widened", async () => {
    const found = await hits(withBody("let n = Counting.open()", service("")));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("Counting.open → Jobs.all(…)");
    const widened = service(" ignoring tenantOwned");
    expect(await hits(withBody("let n = Counting.open()", widened))).toEqual([]);
  });

  it("accepts a read inside `with currentTenant`", async () => {
    const body = `let all = Job.all(ByCode("x")) ignoring tenantOwned
          for o in all {
            with currentTenant = o.tenant {
              let js = Job.all(ByCode("y"))
              for j in js { send CloseJob { id: j.id } }
            }
          }`;
    expect(await hits(withBody(body))).toEqual([]);
  });

  it("holds a shared-event reaction to the same read list", async () => {
    // No timer: the event itself carries no tenant, so the reaction has no tenant.
    const src = withBody(`if let j = Job.find(ByCode("x")) { let c = j.code }`).replace(
      `  timerSource nightly { for: SweepTick, cron: "0 3 * * *" }\n`,
      "",
    );
    const { ir } = await diags(src);
    expect(
      ir.filter((d) => d.code === "loom.tenantless-tenant-work").map((d) => d.message),
    ).toEqual([expect.stringContaining("reads 'Job' outside a tenant scope")]);
  });
});
