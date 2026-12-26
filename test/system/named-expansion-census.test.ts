// Gate for D-WIRE-RECORDS (docs/decisions).
// Census: phase ② adds to a model only what its source names.
//
// Every node the expander puts into a document carries the clause that asked
// for it (`macroCallSiteOf`): a `has` / `is` item or a `tenancy using` entry the
// author wrote.  A node with neither source text nor such a clause is something
// nobody wrote: response records given to a context for being hosted, a pager
// put into a table.  The author cannot see it, and `unfold` cannot print it.
//
// This walks every tracked model after expansion and refuses such a node.  The
// toolchain's own library declarations are the exceptions, listed below with
// what in the source brings each in; an entry no model reaches is stale.

import type { AstNode } from "langium";
import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { headerCalls, hostHeader } from "../../src/language/decl-header.js";
import {
  isAggregate,
  isAppliedCapability,
  isBoundedContext,
  isCapability,
  isPayloadDecl,
  isRepository,
  isSubdomain,
  type Model,
  type PayloadDecl,
} from "../../src/language/generated/ast.js";
import { macroCallSiteOf } from "../../src/language/macro-origin.js";
import { builtinCapabilities } from "../../src/macros/prelude.js";
import { QUEUE_STATS_TYPE } from "../../src/util/queue-stats.js";
import { expectReach } from "../_helpers/census-reach.js";
import { dddSourceOf, trackedDddFiles } from "../_helpers/ddd-corpus.js";
import { parseString } from "../_helpers/parse.js";

/** Does the `tenancy using <Registry>` block around `node` name what it is: the
 *  registry's own marker and founding, or its search and founding event? */
function fromTenancyBlock(node: AstNode): boolean {
  const registries = (AstUtils.getContainerOfType(node, isSubdomain)?.tenancies ?? []).map(
    (t) => t.registry.$refText,
  );
  const agg = AstUtils.getContainerOfType(node, isAggregate);
  if (agg) return registries.includes(agg.name);
  const name = (node as { name?: unknown }).name;
  const context = AstUtils.getContainerOfType(node, isBoundedContext);
  return (context?.members ?? []).some(
    (m) =>
      isAggregate(m) &&
      registries.includes(m.name) &&
      typeof name === "string" &&
      (name === `${m.name}Founded` || /^Search\w+$/.test(name)),
  );
}

const LIBRARY: Record<string, (node: AstNode) => boolean> = {
  // An aggregate is read through its own name (`Order.all(…)`), and the read
  // surface behind that name is a repository node, which no source can spell.
  "the read surface of an aggregate": isRepository,
  // `Account.events(id)` or the type `AccountEvent` names the built-in union.
  "the event union a stream read names": (n) =>
    isPayloadDecl(n) && n.variants.length > 0 && n.name.endsWith("Event"),
  // `<queue>.stats()` names the built-in record.
  "the registry a `tenancy using` block names": fromTenancyBlock,
  "the record of a queue's `stats()`": (n) =>
    isPayloadDecl(n) && (n as PayloadDecl).name === QUEUE_STATS_TYPE,
};

/** The topmost nodes of `model` that stand in no source text. */
function added(model: Model): AstNode[] {
  return AstUtils.streamAllContents(model)
    .filter((n) => n.$cstNode === undefined && n.$container?.$cstNode !== undefined)
    .toArray();
}

/** What each capability of `model` holds, as labels: the members `is <name>` gives. */
function capabilityMembers(model: Model): (name: string) => ReadonlySet<string> {
  const own = AstUtils.streamAllContents(model).filter(isCapability).toArray();
  const members = new Map(
    [...builtinCapabilities().values(), ...own].map((c) => [c.name, new Set(c.members.map(label))]),
  );
  return (name) => members.get(name) ?? new Set();
}

/** Does a header around `node` name a capability that holds it?  A capability's
 *  members are copied without their clause, so they are matched by content. */
function fromCapability(
  node: AstNode,
  holds: (capability: string) => ReadonlySet<string>,
): boolean {
  for (let host: AstNode | undefined = node.$container; host; host = host.$container) {
    const named = headerCalls(hostHeader(host)).map((c) => c.name);
    // A macro the header names may apply one (`has multitenancy`).
    const applied = ((host as { members?: AstNode[] }).members ?? [])
      .filter((m) => isAppliedCapability(m))
      .filter((m) => macroCallSiteOf(m) !== undefined)
      .map((m) => m.cap);
    if ([...named, ...applied].some((c) => holds(c).has(label(node)))) return true;
  }
  return false;
}

const label = (n: AstNode): string =>
  `${n.$type} ${(n as { name?: unknown }).name ?? (isAppliedCapability(n) ? n.cap : "")}`.trim();

function unnamed(model: Model, reached: Set<string>): string[] {
  const holds = capabilityMembers(model);
  return added(model)
    .filter((n) => macroCallSiteOf(n) === undefined && !fromCapability(n, holds))
    .filter((n) => {
      const entry = Object.keys(LIBRARY).find((why) => LIBRARY[why]!(n));
      if (entry) reached.add(entry);
      return entry === undefined;
    })
    .map(label);
}

describe("named-expansion census", () => {
  it("adds nothing to any tracked model that its source does not name", async () => {
    const reached = new Set<string>();
    const offenders: string[] = [];
    let checked = 0;
    let named = 0;
    for (const file of trackedDddFiles()) {
      const { model, doc } = await parseString(dddSourceOf(file));
      if (doc.parseResult.parserErrors.length > 0) continue;
      checked++;
      named += added(model).filter((n) => macroCallSiteOf(n) !== undefined).length;
      for (const what of unnamed(model, reached)) offenders.push(`${file}: ${what}`);
    }
    expect(offenders).toEqual([]);
    expect(
      Object.keys(LIBRARY).filter((why) => !reached.has(why)),
      "stale entries",
    ).toEqual([]);
    expectReach("models", checked, 100);
    expectReach("named additions", named, 1000);
  }, 600_000);

  // A table with no pager, kept apart so the paging codemod leaves it as it is.
  const TABLE = `QueryView { of: TasksApi.Task.all, data: rows => Table { rows: rows, Column { "T", o => o.title } } }`;

  it("leaves a hosted context and a hand-written page as written", async () => {
    const { model } = await parseString(`
system S {
  subdomain D {
    context C {
      aggregate Task { title: string }
      response TaskResponse { title: string }
    }
  }
  api TasksApi { route GET "/x" send C.X }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  ui Web {
    page Tasks {
      route: "/tasks"
      body: ${TABLE}
    }
  }
  deployable be { platform: node contexts: [C] dataSources: [st] serves: none port: 3000 }
}`);
    expect(added(model).map(label)).toEqual(["Repository TaskRepository"]);
  });
});
