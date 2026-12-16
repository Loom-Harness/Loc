// Default-deny enforcement (auth.md / quickstart §4.3).  Under
// `auth { enforcement: denyByDefault }`, every public aggregate action
// reachable on an `auth: required` backend must declare a `requires` gate;
// `requires true` is the explicit "intentionally public" escape.
// An explicit `enforcement: opt` preserves the per-`requires` opt-in.  (The
// language default is `denyByDefault` since M-T3.1 — pinned by
// `default-deny-language-default.test.ts`.)

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

async function denyErrors(source: string): Promise<string[]> {
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.severity === "error" && d.code === "loom.default-deny-ungated")
    .map((d) => d.message);
}

/** Every diagnostic, any severity and any code — the deadlock cases below turn
 *  on what does NOT fire as an error as much as on what does, and on the code
 *  that replaces it. */
async function allDiags(
  source: string,
): Promise<{ severity: string; code: string; message: string }[]> {
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model))).map((d) => ({
    severity: d.severity,
    code: d.code ?? "",
    message: d.message,
  }));
}

/** The aggregate's read gate — under denyByDefault each ungated read is
 *  otherwise a warning of its own, which would drown the arm a case is about.
 *  Spliced as a repository BODY (`repository R for T { ${reads("T")} }`): it
 *  closes the repository and opens the `policy` block the trailing `}` closes. */
const reads = (agg: string, gate = "requires true"): string =>
  `}\n      policy { read ${agg} ${gate}`;

function sys(opts: { enforcement: string; authRequired: boolean; gate: string }): string {
  return `
system Helpdesk {
  roles { agent admin }
  user { id: string role: string }
  auth { enforcement: ${opts.enforcement} }
  subdomain S {
    context Tickets with scaffoldHandlers {
      aggregate Ticket {
        open: bool
        operation close() { ${opts.gate}open := false }
      }
      repository Tickets for Ticket { ${reads("Ticket")} }
    }
  }
  storage primary { type: postgres }
  resource st { for: Tickets, kind: state, use: primary }
  api SupportApi with scaffoldApi(of: S)
  deployable api { platform: node contexts: [Tickets] serves: SupportApi dataSources: [st] port: 8080${opts.authRequired ? " auth: required" : ""} }
}
`;
}

describe("default-deny enforcement", () => {
  it("rejects an ungated public operation under denyByDefault", async () => {
    const errs = await denyErrors(
      sys({ enforcement: "denyByDefault", authRequired: true, gate: "" }),
    );
    expect(errs.length).toBe(1);
    expect(errs[0]).toContain("Ticket.close");
    expect(errs[0]).toContain("requires");
  });

  it("accepts a real requires gate", async () => {
    const errs = await denyErrors(
      sys({
        enforcement: "denyByDefault",
        authRequired: true,
        gate: "requires currentUser.role == agent\n        ",
      }),
    );
    expect(errs).toEqual([]);
  });

  it("accepts `requires true` as the intentionally-public escape", async () => {
    const errs = await denyErrors(
      sys({ enforcement: "denyByDefault", authRequired: true, gate: "requires true\n        " }),
    );
    expect(errs).toEqual([]);
  });

  it("does not enforce under an explicit `enforcement: opt`", async () => {
    const errs = await denyErrors(sys({ enforcement: "opt", authRequired: true, gate: "" }));
    expect(errs).toEqual([]);
  });

  it("does not enforce when the deployable is not auth: required", async () => {
    const errs = await denyErrors(
      sys({ enforcement: "denyByDefault", authRequired: false, gate: "" }),
    );
    expect(errs).toEqual([]);
  });

  // --- Creates + workflows (the command surface beyond operations/destroys) ---

  /** A system with an aggregate `create` and a command-triggered `workflow` —
   *  commands gated by `gate`, the aggregate's reads by `findGate` (each a
   *  `requires …` clause, or "" for ungated). */
  function commandSys(gate: string, findGate = ""): string {
    return `
system Helpdesk {
  roles { agent admin }
  user { id: string role: string }
  auth { enforcement: denyByDefault }
  subdomain S {
    context Tickets with scaffoldHandlers {
      aggregate Ticket {
        subject: string
        open: bool
        create register(s: string) { ${gate}subject := s open := true }
      }
      repository Tickets for Ticket {
        ${findGate ? reads("Ticket", findGate) : ""}
      }
      workflow openTicket {
        create(s: string) { ${gate}let t = Ticket.register(s) }
      }
    }
  }
  storage primary { type: postgres }
  resource st { for: Tickets, kind: state, use: primary }
  api SupportApi with scaffoldApi(of: S)
  deployable api { platform: node contexts: [Tickets] serves: SupportApi dataSources: [st] port: 8080 auth: required }
}
`;
  }

  const OP_GATE = "requires currentUser.role == agent\n        ";
  const FIND_GATE = "requires currentUser.role == agent ";

  it("rejects an ungated public create under denyByDefault", async () => {
    const errs = await denyErrors(commandSys(""));
    expect(errs.some((m) => m.includes("Ticket.register"))).toBe(true);
  });

  it("rejects an ungated command-triggered workflow under denyByDefault", async () => {
    const errs = await denyErrors(commandSys(""));
    expect(errs.some((m) => m.includes("workflow 'openTicket'"))).toBe(true);
  });

  it("accepts gated creates + workflows + reads (requires on every reachable endpoint)", async () => {
    const errs = await denyErrors(commandSys(OP_GATE, FIND_GATE));
    expect(errs).toEqual([]);
  });

  it("accepts a `requires true` read gate as the intentionally-public escape", async () => {
    const errs = await denyErrors(commandSys(OP_GATE, "requires true "));
    expect(errs).toEqual([]);
  });

  it("flags the auto-`findAll` list read and the by-id read (M-T3.19, Commons F-006)", async () => {
    // Both reads are compiler-derived and gated by the aggregate's
    // `policy { read T requires … }`; under denyByDefault an ungated one is
    // refused at runtime (403) and WARNS — non-breaking for one release (owner
    // decision 2026-10-11), then an error.
    const src = (repoBody: string): string => `
system Helpdesk {
  roles { agent admin }
  user { id: string role: string }
  auth { enforcement: denyByDefault }
  subdomain S {
    context Tickets with scaffoldHandlers {
      aggregate Ticket {
        subject: string
        operation rename(s: string) requires true { subject := s }
      }
      repository Tickets for Ticket { ${repoBody} }
    }
  }
  storage primary { type: postgres }
  resource st { for: Tickets, kind: state, use: primary }
  api SupportApi with scaffoldApi(of: S)
  deployable api { platform: node contexts: [Tickets] serves: SupportApi dataSources: [st] port: 8080 auth: required }
}
`;
    const open = await allDiags(src(""));
    expect(open.filter((d) => d.severity === "error")).toEqual([]);
    const warnings = open.filter((d) => d.severity === "warning");
    expect(
      warnings
        .map((d) => d.code)
        .filter((c) => c.startsWith("loom.default-deny"))
        .sort(),
    ).toEqual(["loom.default-deny-by-id-ungated", "loom.default-deny-list-ungated"]);
    const list = warnings.find((d) => d.code === "loom.default-deny-list-ungated")!;
    expect(list.message).toContain("/api/tickets");
    expect(list.message).toContain("policy { read Ticket requires <expr> }");
    const byId = warnings.find((d) => d.code === "loom.default-deny-by-id-ungated")!;
    expect(byId.message).toContain("/api/tickets/{id}");
    expect(byId.message).toContain("policy { read Ticket requires <expr> }");
    // Gated (here: the explicit public escape), both are satisfied.
    const gated = await allDiags(src(reads("Ticket")));
    expect(gated.filter((d) => d.severity === "error")).toEqual([]);
    expect(gated.filter((d) => d.code.startsWith("loom.default-deny"))).toEqual([]);
  });

  // --- Projections (the last read surface default-deny walked past) ---

  /** A system with one FOLDED and one QUERY-TIME projection, each gated by the
   *  matching argument (a `requires …` clause, or "" for ungated). */
  function projectionSys(foldedGate: string, queryGate: string): string {
    return `
system Helpdesk {
  roles { agent admin }
  user { id: string role: string }
  auth { enforcement: denyByDefault }
  subdomain S {
    context Tickets with scaffoldHandlers {
      aggregate Ticket { subject: string  open: bool }
      repository Tickets for Ticket { ${reads("Ticket")} }
      event Opened { ticket: Ticket id  subject: string }
      projection TicketBook keyed by ticket ${foldedGate}{
        ticket: Ticket id
        subject: string
        on(e: Opened) { ticket := e.ticket  subject := e.subject }
      }
      projection OpenTickets ${queryGate}{
        subject: string
        from Ticket as t
        where t.open == true
        select subject = t.subject
      }
    }
  }
  storage primary { type: postgres }
  resource st { for: Tickets, kind: state, use: primary }
  api SupportApi with scaffoldApi(of: S)
  deployable api { platform: node contexts: [Tickets] serves: SupportApi dataSources: [st] port: 8080 auth: required }
}
`;
  }

  const PROJ_GATE = "requires currentUser.role == agent ";

  it("rejects an ungated FOLDED projection under denyByDefault", async () => {
    // `/projections/ticket_book` and `/projections/ticket_book/{key}` publish
    // the read model's rows to any caller — the same hole as an ungated find,
    // and the one default-deny could not close until a folded projection could
    // both spell and enforce a gate.
    const errs = await denyErrors(projectionSys("", PROJ_GATE));
    expect(errs.some((m) => m.includes("projection 'TicketBook'"))).toBe(true);
    expect(errs.some((m) => m.includes("OpenTickets"))).toBe(false);
  });

  it("rejects an ungated QUERY-TIME projection under denyByDefault", async () => {
    const errs = await denyErrors(projectionSys(PROJ_GATE, ""));
    expect(errs.some((m) => m.includes("projection 'OpenTickets'"))).toBe(true);
    expect(errs.some((m) => m.includes("TicketBook"))).toBe(false);
  });

  it("accepts both projection kinds once gated", async () => {
    expect(await denyErrors(projectionSys(PROJ_GATE, PROJ_GATE))).toEqual([]);
  });

  it("`requires true` is the intentionally-public escape for a projection too", async () => {
    expect(await denyErrors(projectionSys("requires true ", "requires true "))).toEqual([]);
  });

  it("does not enforce projections under `enforcement: opt`", async () => {
    const opt = projectionSys("", "").replace(
      "auth { enforcement: denyByDefault }",
      "auth { enforcement: opt }",
    );
    expect(await denyErrors(opt)).toEqual([]);
  });
});

// An explicit `commandHandler` / `queryHandler` bound through an
// `api { route <M> "<path>" -> <Ctx>.<Handler> }` is a real HTTP endpoint on
// all five backends, but `validateDefaultDeny` used to walk right past it —
// it enumerated aggregate actions, workflow command entries, finds and
// history, and never touched `ctx.commandHandlers` / `ctx.queryHandlers`.
function handlerSys(opts: { gate: string; extern: boolean }): string {
  const handler = opts.extern
    ? opts.gate
      ? `      commandHandler CancelOrder(orderId: Order id): Order id extern { ${opts.gate} }`
      : `      commandHandler CancelOrder(orderId: Order id): Order id extern;`
    : `      commandHandler CancelOrder(orderId: Order id): Order id {
        ${opts.gate}
        let o = Orders.get(orderId)
        o.cancel()
        return o.id
      }`;
  return `
system Shop {
  roles { agent }
  auth { enforcement: denyByDefault }
  user { id: string  role: string }
  subdomain Sales {
    context Ordering with scaffoldHandlers {
      aggregate Order {
        code: string
        status: string
        operation cancel() requires currentUser.role == agent { status := "cancelled" }
      }
      repository Orders for Order { ${reads("Order")} }
${handler}
    }
  }
  api ShopApi with scaffoldApi(of: Sales) {
    route POST "/orders/cancel" -> Ordering.CancelOrder
  }
  storage pg { type: postgres }
  resource st { for: Ordering, kind: state, use: pg }
  deployable d {
    platform: node
    contexts: [Ordering]
    dataSources: [st]
    serves: ShopApi
    port: 4000
    auth: required
  }
}`;
}

describe("default-deny — route-bound explicit handlers", () => {
  it("flags an ungated route-bound commandHandler", async () => {
    const errs = await denyErrors(handlerSys({ gate: "", extern: false }));
    expect(errs.join("\n")).toContain("commandHandler 'Ordering.CancelOrder'");
    expect(errs.join("\n")).toContain('route POST "/orders/cancel"');
  });

  it("accepts a route-bound commandHandler whose body declares a gate", async () => {
    const errs = await denyErrors(
      handlerSys({ gate: "requires currentUser.role == agent", extern: false }),
    );
    expect(errs.join("\n")).not.toContain("CancelOrder");
  });

  it("`requires true` is the intentionally-public escape here too", async () => {
    const errs = await denyErrors(handlerSys({ gate: "requires true", extern: false }));
    expect(errs.join("\n")).not.toContain("CancelOrder");
  });

  // An `extern` handler carries its gate in a gates-only body; the diagnostic
  // names that form, not the bodied handler's "add it to the body".
  it("tells an ungated `extern` handler where its gate goes", async () => {
    const errs = await denyErrors(handlerSys({ gate: "", extern: true }));
    const msg = errs.find((m) => m.includes("CancelOrder"))!;
    expect(msg).toContain("gates-only body");
    expect(msg).toContain("`{ requires <expr> }`");
  });

  it("accepts an `extern` handler whose gates-only body declares a gate", async () => {
    const errs = await denyErrors(
      handlerSys({ gate: "requires currentUser.role == agent", extern: true }),
    );
    expect(errs.join("\n")).not.toContain("CancelOrder");
  });
});

// An `extern` operation carries its gate in its body beside its preconditions,
// so it is declarable under denyByDefault: gated it passes, ungated it is
// refused like any operation.
function externOpSys(gate: string): string {
  return `
system P {
  roles { agent admin }
  user { id: guid  role: string }
  auth { enforcement: denyByDefault  oidc { issuer: env("OIDC_ISSUER") clientId: "p" audience: "p-api" } }
  subdomain S {
    context C with scaffoldHandlers {
      aggregate Invoice {
        amount: decimal
        create() { requires true }
        operation pay() extern {
          ${gate}
          precondition amount > 0
        }
      }
      repository Invoices for Invoice { ${reads("Invoice")} }
    }
  }
  api A with scaffoldApi(of: S)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node  contexts: [C]  dataSources: [st]  serves: A  port: 4000  auth: required }
}`;
}

describe("default-deny — extern operations", () => {
  it("accepts an extern operation whose body declares a gate", async () => {
    const errs = await denyErrors(externOpSys("requires true"));
    expect(errs.join("\n")).not.toContain("pay");
  });

  it("a gated extern operation is a clean model (no error at either layer)", async () => {
    const src = externOpSys("requires true");
    const { errors } = await parseString(src);
    expect(errors).toEqual([]);
    expect((await allDiags(src)).filter((d) => d.severity === "error")).toEqual([]);
  });

  it("flags an ungated extern operation", async () => {
    const errs = await denyErrors(externOpSys(""));
    expect(errs.join("\n")).toContain("pay");
  });
});

// ---------------------------------------------------------------------------
// F-004 — `denyByDefault` × `persistedAs: eventLog`, and where a lifecycle
// gate actually goes.
//
// Both halves of this block are regressions against a REPORTED conclusion, not
// against a hypothetical.  A platform evaluation read the `default-deny-ungated`
// remedy ("Add a `requires <expr>`"), tried it in the header position every
// SIBLING declaration uses, hit `Expecting token of type '{' but found
// \`requires\``, and concluded that `enforcement: denyByDefault` and
// `persistedAs: eventLog` are mutually exclusive — "an event-sourced aggregate
// may have a creation endpoint, or the recommended security posture, not both."
//
// For a STATE-BASED aggregate that was never true: the gate is a body statement
// and always satisfied the check (the suites above have asserted exactly that
// since #2519).  For an EVENT-SOURCED one it was true, for a reason the report
// never reached — two validators demanding contradictory things.
// ---------------------------------------------------------------------------
describe("an event-sourced create under denyByDefault", () => {
  /** `persistedAs: eventLog` + `denyByDefault`, create gated by `gate`. */
  function esSys(gate: string): string {
    return `
system Ledger {
  roles { agent admin }
  user { id: string role: string }
  auth { enforcement: denyByDefault }
  subdomain S {
    context Accounts with scaffoldHandlers {
      event Opened { account: Account id, owner: string }
      aggregate Account persistedAs: eventLog {
        owner: string
        create(owner: string) { ${gate}emit Opened { account: id, owner: owner } }
        apply(e: Opened) { owner := e.owner }
      }
      repository Accounts for Account { ${reads("Account")} }
    }
  }
  storage primary { type: postgres }
  resource st { for: Accounts, kind: state, use: primary }
  resource el { for: Accounts, kind: eventLog, use: primary }
  api LedgerApi with scaffoldApi(of: S)
  deployable api { platform: node contexts: [Accounts] serves: LedgerApi dataSources: [st, el] port: 8080 auth: required }
}
`;
  }

  it("is BUILDABLE ungated — the deadlock, and the finding's headline claim", async () => {
    // Before: gate absent → `loom.default-deny-ungated` (error), gate present →
    // `loom.target-unsupported#lifecycle-guard-event-sourced` (error).  Every option errored, so the
    // two settings really were mutually exclusive for any event-sourced
    // aggregate with a creation endpoint.  The exit is the RECOURSE rule
    // `default-deny-checks.ts` already states for the by-id read: an arm the
    // author cannot satisfy is a warning with its own code, never an error.
    const diags = await allDiags(esSys(""));
    expect(diags.filter((x) => x.severity === "error")).toEqual([]);
    const warn = diags.find((x) => x.code === "loom.default-deny-es-create-ungateable");
    expect(warn).toBeDefined();
    // The warning has to carry the security consequence AND a remedy that
    // exists — the failure mode of the error it replaces was naming one that
    // does not.
    expect(warn!.message).toContain("ANY authenticated caller");
    expect(warn!.message).toContain("persistedAs: eventLog");
    expect(warn!.message).toContain("operation");
  });

  it("keeps the hard error on an ELIXIR host, where the author does have recourse", async () => {
    // The exemption is scoped to "no host can enforce a gate here", not to
    // "event-sourced".  Phoenix hoists a lifecycle gate to its context function
    // (`create_<agg>(attrs, current_user \\ nil)`) and the controller passes the
    // real principal, so on elixir an ES create CAN be gated — pinned by
    // `test/generator/elixir/es-command-principal.test.ts`.  Handing it the
    // warning would quietly drop the gate requirement on the one backend that
    // honours it: a fail-open exemption, which is what this asserts against.
    const diags = await allDiags(
      esSys("").replace("platform: node", "platform: elixir design: coreComponents"),
    );
    const codes = diags.map((x) => x.code);
    expect(codes).not.toContain("loom.default-deny-es-create-ungateable");
    expect(
      diags.filter((x) => x.severity === "error" && x.code === "loom.default-deny-ungated").length,
    ).toBe(1);
  });

  it("accepts a gated create on an ELIXIR host — no refusal, no deny error", async () => {
    // The other half of the same fact: the gate is both REQUIRED and ACCEPTED
    // there, so the elixir model is satisfiable in the ordinary way.
    const diags = await allDiags(
      esSys("requires currentUser.role == admin ").replace(
        "platform: node",
        "platform: elixir design: coreComponents",
      ),
    );
    expect(diags.filter((x) => x.severity === "error")).toEqual([]);
  });

  it("still refuses a gate written in the create body", async () => {
    // The other side of the vice, unchanged: the refusal is right — the ES
    // create body renders into a domain `_init` with no principal in scope.
    // Downgrading the default-deny arm must not have downgraded THIS.
    const diags = await allDiags(esSys("requires currentUser.role == admin "));
    const codes = diags.filter((x) => x.severity === "error").map((x) => x.code);
    expect(codes).toContain("loom.target-unsupported");
  });

  it("does not hand the ungateable warning to a STATE-BASED create", async () => {
    // The over-fire guard.  A state-based create HAS a gate surface, so it must
    // keep the hard error — the exemption is scoped to "no recourse exists",
    // not to "a create".
    const diags = await allDiags(`
system Ledger {
  roles { agent admin }
  user { id: string role: string }
  auth { enforcement: denyByDefault }
  subdomain S {
    context Accounts with scaffoldHandlers {
      aggregate Account {
        owner: string
        create(o: string) { owner := o }
      }
      repository Accounts for Account { ${reads("Account")} }
    }
  }
  storage primary { type: postgres }
  resource st { for: Accounts, kind: state, use: primary }
  api LedgerApi with scaffoldApi(of: S)
  deployable api { platform: node contexts: [Accounts] serves: LedgerApi dataSources: [st] port: 8080 auth: required }
}
`);
    const codes = diags.map((x) => x.code);
    expect(codes).not.toContain("loom.default-deny-es-create-ungateable");
    expect(codes).toContain("loom.default-deny-ungated");
  });
});

describe("the lifecycle arm of `loom.default-deny-ungated` names the POSITION", () => {
  it("sends a hand-written create to the BODY, not the header", async () => {
    // The whole cost of F-004 was one missing clause in this message.  "Add a
    // `requires <expr>`" is true of an `operation`, whose header takes one; on a
    // `create` it routes the reader straight into a parse error, and from there
    // to "the posture is unsatisfiable".
    const errs = await denyErrors(`
system Helpdesk {
  roles { agent admin }
  user { id: string role: string }
  auth { enforcement: denyByDefault }
  subdomain S {
    context Tickets with scaffoldHandlers {
      aggregate Ticket {
        subject: string
        create(s: string) { subject := s }
      }
      repository Tickets for Ticket { ${reads("Ticket")} }
    }
  }
  storage primary { type: postgres }
  resource st { for: Tickets, kind: state, use: primary }
  api SupportApi with scaffoldApi(of: S)
  deployable api { platform: node contexts: [Tickets] serves: SupportApi dataSources: [st] port: 8080 auth: required }
}
`);
    const msg = errs.find((m) => m.includes("Ticket.create"))!;
    expect(msg).toContain("FIRST STATEMENT of the body");
    expect(msg).toContain("create(...) { requires <expr>");
    // and it must SAY the header form does not parse, so nobody tries it twice
    expect(msg).toContain("is a parse error");
  });
});

// A `scaffoldHandlers` handler only dispatches into an aggregate action, so the
// aggregate arm owns its gate: the action is named, the macro-written handler
// is not (its body exists only after `unfold`).  An authored handler stays
// flagged (above).
describe("default-deny — scaffolded handlers defer to the aggregate gate", () => {
  const scaffolded = (gate: string): string => `
system Shop {
  roles { agent admin }
  auth { enforcement: denyByDefault }
  user { id: string  role: string }
  subdomain Sales {
    context Ordering with scaffoldHandlers {
      aggregate Order {
        code: string
        status: string
        operation cancel() { ${gate} status := "cancelled" }
      }
      repository Orders for Order { ${reads("Order")} }
    }
  }
  api ShopApi with scaffoldApi(of: Sales)
  storage pg { type: postgres }
  resource st { for: Ordering, kind: state, use: pg }
  deployable d { platform: node contexts: [Ordering] dataSources: [st] serves: ShopApi port: 4000 auth: required }
}`;

  it("names the ungated action, not the scaffolded handler", async () => {
    const errs = (await denyErrors(scaffolded(""))).join("\n");
    expect(errs).toContain("cancel");
    expect(errs).not.toMatch(/commandHandler 'Ordering\./);
  });

  it("is clean once the action carries its gate", async () => {
    expect(await denyErrors(scaffolded("requires true"))).toEqual([]);
  });
});
