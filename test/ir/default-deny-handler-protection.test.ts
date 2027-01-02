// Under `denyByDefault` a routed handler without its own `requires` passes when
// everything it calls and reads is protected where it is declared
// (`src/ir/plan/handler-protection.ts`).  Each row below is one thing a handler body can
// do: the gated form passes, the open form keeps the error and the message names it.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const GATE = "requires currentUser.role == agent";

/** One handler `H`, whose record is `q` (a query) or `cmd` (a command), in a context with
 *  gated and ungated things beside each other. */
function source(handler: string, more: { policy?: string; draft?: string } = {}): string {
  return `
system S {
  roles { agent }
  user { id: string  role: string  tenant: Org id }
  user Clerk { role: agent }
  auth {
    enforcement: denyByDefault
    oidc { issuer: env("OIDC_ISSUER") clientId: env("OIDC_CLIENT_ID") }
    claims: { role: "access.role" }
  }

  subdomain Main {
    tenancy using Org
    context Tenants has handlers {
      aggregate Org is optimisticallyConcurrent { name: string  create(name: string) ${GATE} { name := name } }

      policy { read Org ${GATE} }
    }
    context Desk has handlers, multitenancy {
      event Pinged { note: string }
      aggregate Note is softDeletable, optimisticallyConcurrent {
        text: string
        owner: string
        open: bool = false
        unique (text)
        create(text: string, owner: string) ${GATE} { }
        operation mark(t: string) ${GATE} { text := t }
        operation loose(t: string) { text := t }
        operation claim(by: string, t: string) requires by == this.owner { text := t }
        operation keyed(by: string) requires true requires by == this.owner { text := by }
        operation mine(by: string) requires by == currentUser.id { text := by }
        operation allowed(t: string) requires mayEdit() { text := t }
        operation anyone(t: string) requires true { text := t }
        internal operation inner(t: string) requires true { text := t }
        internal operation kept(t: string) ${GATE} { text := t }
        operation both(by: string) ${GATE} requires by == this.owner { text := by }
        operation unopened() requires not this.open { open := true }
        destroy ${GATE} { }
      }
      aggregate Draft is optimisticallyConcurrent {
        text: string
        note: Note id
        create(text: string, note: Note id) { }
        operation mark(t: string) ${GATE} { text := t }
        destroy { }
      }
      aggregate Shut is optimisticallyConcurrent {
        text: string
        note: Note id
        create(text: string, note: Note id) ${GATE} { }
      }
      aggregate Seed is optimisticallyConcurrent {
        text: string
        internal create(text: string) requires true { }
      }
      aggregate Gift is optimisticallyConcurrent {
        text: string
        by: string
        create(text: string, by: string) requires by == currentUser.id { }
      }
      policy mayEdit(): bool = currentUser.role == agent
      criterion Texted(t: string) of Note = text == t
      criterion Drafted() of Note = exists Draft as d where d.note == this.id
      criterion ShutIn() of Note = exists Shut as s where s.note == this.id
      criterion Every of Shut = true
      retrieval Newest(t: string) of Note { where Texted(t)  sort: [text asc] }
      domainService Pure { operation twice(n: int): int { return n * 2 } }
      domainService Reads {
        operation notes(t: string): int { let ns = Note.all(Texted(t))  return ns.count }
        operation shuts(): int { let ss = Shut.all(Every)  return ss.count }
      }
      projection Open { from Shut as n  select total = count() }
      projection Closed ${GATE} { from Note as n  select total = count() }
      workflow Flow ${GATE} {
        note: Note id
        create(note: Note id) by note ${GATE} { }
      }
      policy {
        read Note ${GATE}
        read Draft ${more.draft ?? GATE}
        ${more.policy ?? ""}
      }
      query GatedCount { a: string }
      queryHandler GatedCount(q: GatedCount): int ${GATE} { let ns = Note.all(Texted(q.a))  return ns.count }
      query OpenCount { a: string }
      queryHandler OpenCount(q: OpenCount): int { let ss = Shut.all(Every)  return ss.count }
      query Named { by: string  q: string }
      queryHandler Named(q: Named): int requires q.by == currentUser.id { return 1 }
      query Anyone { a: string }
      queryHandler Anyone(q: Anyone): int requires true { return 1 }
      query Unrouted { a: string }
      queryHandler Unrouted(q: Unrouted): int requires true { return 1 }
      query Secret { word: string }
      queryHandler Secret(q: Secret): int requires q.word == "sesame" { return 1 }
      query Relay { by: string }
      queryHandler Relay(q: Relay): int { let n = send Named { by: q.by, q: "x" }  return n }
      query NoteCount { a: string }
      queryHandler NoteCount(q: NoteCount): int { let ns = Note.all(Texted(q.a))  return ns.count }
      command Ping { a: string  note: Note id  draft: Draft id }
      query Ask { a: string  note: Note id  draft: Draft id }
      ${handler}
    }
  }
  api A has routes(of: Main) { route POST "/h" send Desk.${/queryHandler/.test(handler) ? "Ask" : "Ping"}  route GET "/anyone" send Desk.Anyone }
  storage pg { type: postgres }
  storage disk { type: localDisk }
  resource tenantState { for: Tenants, kind: state, use: pg }
  resource st { for: Desk, kind: state, use: pg }
  resource files { for: Desk, kind: objectStore, use: disk }
  deployable d {
    platform: node
    contexts: [Tenants, Desk]
    resources: [tenantState, st, files]
    serves: A
    port: 4000
    auth: required
    tenant: user.tenant
  }
}
language Domain {
  term Note { plural: Notes }  term Seed { plural: Seeds }  term Draft { plural: Drafts }  term Shut { plural: Shuts }  term Org { plural: Orgs }
}
`.replace("route POST", /queryHandler/.test(handler) ? "route GET" : "route POST");
}

/** The `loom.default-deny-ungated` messages about `H`. */
async function aboutH(src: string, but?: string): Promise<string[]> {
  const { model, errors } = await parseString(src);
  expect(errors, "the model itself must parse and validate").toEqual([]);
  const found = validateLoomModel(enrichLoomModel(lowerModel(model)));
  const others = found.filter(
    (d) => d.severity === "error" && d.code !== but && !d.code?.startsWith("loom.default-deny"),
  );
  expect(others.map((d) => `${d.code}: ${d.message}`)).toEqual([]);
  return found
    .filter((d) => d.code === "loom.default-deny-ungated" && d.message.includes("Desk.H'"))
    .map((d) => d.message);
}

const command = (body: string, answer = ""): string =>
  `commandHandler H(cmd: Ping)${answer} { ${body} }`;
const query = (body: string, answer = ": int"): string =>
  `queryHandler H(q: Ask)${answer} { ${body} }`;

const ACCEPTED: Readonly<Record<string, string>> = {
  "a gated operation on a loaded row": command(`let n = Note.get(cmd.note)  n.mark(cmd.a)`),
  "a gated create": command(`let n = Note.create(text: cmd.a, owner: cmd.a)`),
  "a gated destroy": command(`let n = Note.get(cmd.note)  Note.remove(n)`),
  "a gated operation in a branch and a loop": command(
    `if cmd.a == "x" { for n in Note.all(Texted(cmd.a)) { n.mark("y") } }`,
  ),
  "a gated by-id read": query(`let n = Note.get(q.note)  return n.text`, ": string"),
  "an optional read": query(`if let n = Note.find(q.note) { return 1 } else { return 0 }`),
  "a criterion and its count": query(`let ns = Note.all(Texted(q.a))  return ns.count`),
  "a criterion that looks at a gated aggregate": query(
    `let ns = Note.all(Drafted())  return ns.count`,
  ),
  "a retrieval": query(`let ns = Note.all(Newest(q.a))  return ns.count`),
  "a gated projection": query(`let r = Closed.get()  return r.total`),
  "gated workflow instances": query(`let r = Flow.instance(q.note)  return 1`),
  "a domain service that reads what is gated": query(`return Reads.notes(q.a)`),
  "the caller's own input, for a gate that compares it with the caller": command(
    `let n = Note.get(cmd.note)  n.mine(cmd.a)`,
  ),
  "a filled input, where another gate asks who is calling": command(
    `let n = Note.get(cmd.note)  n.both("x")`,
  ),
  "a gate behind a policy function": command(`let n = Note.get(cmd.note)  n.allowed("x")`),
  "an operation open to everyone by `requires true`": command(
    `let n = Note.get(cmd.note)  n.anyone("x")`,
  ),
  "an internal operation that asks who is calling": command(
    `let n = Note.get(cmd.note)  n.kept("x")`,
  ),
  "a send to a routed handler open to everyone": query(`let n = send Anyone { a: "x" }  return n`),
  "the caller's own input for a create": command(`let g = Gift.create(text: "x", by: cmd.a)`),
  "the caller's own input in a send": query(`let n = send Named { by: q.a, q: "x" }  return n`),
  "the caller's own input in two sends": query(`let n = send Relay { by: q.a }  return n`),
  "a send to a gated handler": query(`let n = send GatedCount { a: q.a }  return n`),
  "a send to a handler that is itself protected": query(
    `let n = send NoteCount { a: q.a }  return n`,
  ),
  "the caller's own block": command(
    `let n = Note.get(cmd.note)  with currentUser = cause { n.mark("x") }`,
  ),
};

const REFUSED: Readonly<Record<string, readonly [handler: string, names: string, but?: string]>> = {
  "an open operation": [
    command(`let n = Note.get(cmd.note)  n.loose(cmd.a)`),
    "calls 'Note.loose'",
  ],
  "an open operation in one branch": [
    command(`let n = Note.get(cmd.note)  if cmd.a == "x" { n.mark("y") } else { n.loose("y") }`),
    "calls 'Note.loose'",
  ],
  "an open operation in a loop": [
    command(`for n in Note.all(Texted(cmd.a)) { n.loose("y") }`),
    "calls 'Note.loose'",
  ],
  "an open create": [
    command(`let d = Draft.create(text: cmd.a, note: cmd.note)`),
    "creates 'Draft'",
  ],
  "an open destroy": [command(`let d = Draft.get(cmd.draft)  Draft.remove(d)`), "removes 'Draft'"],
  "a read no policy line names": [query(`let s = Shut.all(Every)  return s.count`), "reads 'Shut'"],
  "a criterion that looks at another aggregate": [
    query(`let ns = Note.all(ShutIn())  return ns.count`),
    "reads 'Shut'",
  ],
  "an open projection": [query(`let r = Open.get()  return r.total`), "reads projection 'Open'"],
  "a domain service that reads what is open": [query(`return Reads.shuts()`), "reads 'Shut'"],
  "a send to an open handler": [
    query(`let n = send OpenCount { a: q.a }  return n`),
    "reads 'Shut'",
  ],
  "a row's field for the secret the gate asks for": [
    command(`let n = Note.get(cmd.note)  n.claim(n.owner, cmd.a)`),
    "calls 'Note.claim', whose `requires` does not ask who is calling",
  ],
  "the caller's input for a gate that never asks who is calling": [
    command(`let n = Note.get(cmd.note)  n.claim(cmd.a, "x")`),
    "calls 'Note.claim', whose `requires` does not ask who is calling",
  ],
  "a gate on the row's own state": [
    command(`let n = Note.get(cmd.note)  n.unopened()`),
    "calls 'Note.unopened', whose `requires` does not ask who is calling",
  ],
  "`requires true` beside a gate that never asks": [
    command(`let n = Note.get(cmd.note)  n.keyed("root")`),
    "calls 'Note.keyed', whose `requires` does not ask who is calling",
  ],
  "an internal operation with `requires true`": [
    command(`let n = Note.get(cmd.note)  n.inner("x")`),
    "calls 'Note.inner', whose `requires` does not ask who is calling",
  ],
  "an internal create with `requires true`": [
    command(`let s = Seed.create(text: "x")`),
    "creates 'Seed', whose `create` has a `requires` that does not ask who is calling",
    // The tenant rule refuses this one as well.
    "loom.anonymous-route-tenant-data",
  ],
  "a send to an unrouted handler with `requires true`": [
    query(`let n = send Unrouted { a: "x" }  return n`),
    "sends to 'Desk.Unrouted', whose `requires` does not ask who is calling",
  ],
  "the caller filled in": [
    command(`let n = Note.get(cmd.note)  n.mine(currentUser.id)`),
    "calls 'Note.mine', whose `requires` compares the caller with 'by'",
  ],
  "a `let` the gate compares with the caller": [
    command(`let n = Note.get(cmd.note)  let by = cmd.a  n.mine(by)`),
    "calls 'Note.mine', whose `requires` compares the caller with 'by'",
  ],
  "the caller filled in for a create": [
    command(`let g = Gift.create(text: cmd.a, by: currentUser.id)`),
    "creates 'Gift', whose `create` has a `requires` that compares the caller with 'by'",
  ],
  "a send to a gate that never asks who is calling": [
    query(`let n = send Secret { word: q.a }  return n`),
    "sends to 'Desk.Secret', whose `requires` does not ask who is calling",
  ],
  "the caller filled in for a send": [
    query(`let n = send Named { by: currentUser.id, q: q.a }  return n`),
    "sends to 'Desk.Named', whose `requires` compares the caller with 'by'",
  ],
  "the caller filled in one send further": [
    query(`let n = send Relay { by: currentUser.id }  return n`),
    "sends to 'Desk.Named', whose `requires` compares the caller with 'by'",
  ],
  "an emit": [
    command(`let n = Note.get(cmd.note)  n.mark("x")  emit Pinged { note: cmd.a }`),
    "emits 'Pinged'",
  ],
  "a stored file": [
    command(`let n = Note.get(cmd.note)  n.mark("x")  files.put("k", cmd.a)`),
    "calls 'files.put'",
  ],
  "a stored file read without a gate": [
    query(`let f = files.list("")  return f.count`),
    "reads 'files'",
  ],
  "a hand-written body": [`commandHandler H(cmd: Ping) extern;`, "`extern requires <expr>;`"],
  "a read past the tenant": [
    query(`let ns = Note.all(Texted(q.a)) ignoring tenantOwned  return ns.count`),
    "past its filters",
  ],
  "a by-id read past the tenant": [
    query(`if let n = Note.find(q.note) ignoring tenantOwned { return 1 } else { return 0 }`),
    "past its filters",
  ],
  "a block that runs as somebody else": [
    command(`with currentUser = Clerk { let n = Note.get(cmd.note)  n.mark("x") }`),
    "runs a block as 'Clerk'",
  ],
  "a block that runs in another tenant": [
    command(`with currentTenant = cmd.a { let n = Note.get(cmd.note)  n.mark("x") }`),
    "in another tenant",
  ],
  "nothing that is gated": [query(`return Pure.twice(2)`), "calls and reads nothing"],
};

describe("default-deny — a handler without its own `requires`", () => {
  it.each(Object.entries(ACCEPTED))("passes with %s", async (_name, handler) => {
    expect(await aboutH(source(handler))).toEqual([]);
  });

  it.each(Object.entries(REFUSED))("is refused with %s", async (_name, [handler, names, but]) => {
    const found = await aboutH(source(handler), but);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(names);
  });

  it("passes with an open read: `requires true` is the author's word", async () => {
    const handler = query(`let ns = Note.all(Drafted())  return ns.count`);
    const open = source(handler, { draft: "requires true" });
    // The derived reads of a tenant's rows cannot be open; the handler is what is asked here.
    expect(await aboutH(open, "loom.anonymous-route-tenant-data")).toEqual([]);
  });

  it("a stored file passes behind its own `read` line", async () => {
    const handler = query(`let f = files.list("")  return f.count`);
    expect(await aboutH(source(handler, { policy: `read files ${GATE}` }))).toEqual([]);
  });
});
