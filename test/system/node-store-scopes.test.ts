// What `storeScopes` accepts and refuses on the stores of memberships, partners,
// history and workflow instances: each safeguard is taken out of the generated store, and the
// census must name that store.

import { beforeAll, describe, expect, it } from "vitest";
import { dddSourceOf } from "../_helpers/ddd-corpus.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { nodeAppsOf } from "../_helpers/node-gate-sites.js";
import { droppedScopes, storeScopes } from "../_helpers/node-store-scopes.js";

const RUNS = { fixture: "workflow-instance-tenancy", store: "d/host/workflows.store.ts" };
const MEMBERS = { fixture: "tenant-source-rung", store: "d/platform/memberships.store.ts" };

const HISTORY = { fixture: "tenant-membership", store: "d/people/history.store.ts" };
const PARTNERS = { fixture: "tenant-links", store: "d/platform/partners.store.ts" };

const DROPS: readonly {
  readonly undo: string;
  readonly at: { readonly fixture: string; readonly store: string };
  readonly after: string;
  readonly from: RegExp;
  readonly to: string;
  readonly found: RegExp;
}[] = [
  {
    undo: "a run loads an instance of any tenant",
    at: RUNS,
    after: "function openReservationRun",
    from: /and\((eq\(schema\.reservations\.planId, key\)), eq\(schema\.reservations\.tenantId, tenant\)\)/,
    to: "$1",
    found: /#openReservationRun: a query of reservations does not use the scope/,
  },
  {
    undo: "a run stores an instance under no tenant",
    at: RUNS,
    after: "function openReservationRun",
    from: /tenantId: tenant \}/,
    to: 'tenantId: "" }',
    found: /#openReservationRun: a query of reservations does not use the scope/,
  },
  {
    undo: "the read of unowned instances names a tenant",
    at: RUNS,
    after: "function openReservationRun",
    from: /eq\(schema\.reservations\.tenantId, "\?"\)/,
    to: 'eq(schema.reservations.tenantId, "acme")',
    found: /#openReservationRun: a query of reservations does not use the scope/,
  },
  {
    undo: "a yes or no about a row's tenant is not compared with the caller's",
    at: RUNS,
    after: "function rivalQuote",
    from: /tenant !== work\.caller\.tenant/,
    to: 'tenant !== "acme"',
    found: /#rivalQuote: a query of quotes does not use the scope/,
  },
  {
    undo: "a yes or no about a row's tenant hands out the tenants",
    at: RUNS,
    after: "function rivalQuote",
    from: /Promise<boolean>/,
    to: "Promise<unknown>",
    found: /#rivalQuote: a query of quotes does not use the scope/,
  },
  {
    undo: "a yes or no about a row's tenant has an answer of its own",
    at: RUNS,
    after: "function rivalQuote",
    from: /\n {2}return /,
    to: "\n  if (tenants.length > 0) return tenants.length > 1;\n  return ",
    found: /#rivalQuote: a query of quotes does not use the scope/,
  },
  {
    undo: "a role is read past the membership's read scope",
    at: MEMBERS,
    after: "function activeRole",
    from: /, (?:schema\.)?\w+Scope\(\)/,
    to: "",
    found: /#activeRole: queries tenant rows and takes no scope/,
  },
  {
    undo: "a read scope drops its tenant",
    at: { ...MEMBERS, store: "d/people/read-scopes.ts" },
    after: "function memberScope",
    from: /eq\(schema\.members\.tenantId, .*?\)/,
    to: "undefined",
    found: /#activeRole: queries tenant rows and takes no scope/,
  },
  {
    undo: "a role is read under the scope of another table",
    at: MEMBERS,
    after: "import",
    from: /\bmemberScope\b/,
    to: "noteScope as memberScope",
    found: /#activeRole: queries tenant rows and takes no scope/,
  },
  {
    undo: "a role is read under a scope told to drop the tenant",
    at: MEMBERS,
    after: "function activeRole",
    from: /memberScope\(\)/,
    to: 'memberScope({ ignoring: "*" })',
    found: /#activeRole: queries tenant rows and takes no scope/,
  },
  {
    undo: "a trail is read by the id of another row the held one names",
    at: HISTORY,
    after: "async trail(row: LoadedMember | ChangedMember | NewMember)",
    from: /String\(row\.id\)/,
    to: "String(row.inviter.id)",
    found: /#openMemberHistory: queries tenant rows and takes no scope/,
  },
  {
    undo: "a trail is read by any id, not by a row the caller holds",
    at: HISTORY,
    after: "async trail(row: LoadedMember | ChangedMember | NewMember)",
    from: /String\(row\.id\)/,
    to: '"01J"',
    found: /#openMemberHistory: queries tenant rows and takes no scope/,
  },
  {
    undo: "a trail takes the id of a row and no row",
    at: HISTORY,
    after: "async trail(",
    from: /row: LoadedMember \| ChangedMember \| NewMember\)/,
    to: "row: { id: string; tenantId: string })",
    found: /#openMemberHistory: queries tenant rows and takes no scope/,
  },
  {
    undo: "a trail takes a row nobody marked",
    at: HISTORY,
    after: "async trail(",
    from: /row: LoadedMember \| ChangedMember \| NewMember\)/,
    to: "row: Member)",
    found: /#openMemberHistory: queries tenant rows and takes no scope/,
  },
  {
    undo: "a partner link of any tenant counts",
    at: PARTNERS,
    after: "function isPartner",
    from: /, (?:schema\.)?\w+Scope\(\)/,
    to: "",
    found: /#isPartner: queries tenant rows and takes no scope/,
  },
];

/** Reads its stream past the tenant, through the repository's one loader. */
const STREAM = "row-rules-ignoring-stream";

const APPS = [RUNS, MEMBERS, HISTORY, PARTNERS];

describe("the scopes of the workflow, membership, history and partner stores", () => {
  const apps = new Map<string, Map<string, string>>();
  beforeAll(async () => {
    for (const fixture of [...APPS.map((a) => a.fixture), STREAM])
      apps.set(
        fixture,
        await generateSystemFiles(dddSourceOf(`test/fixtures/corpus/${fixture}.ddd`)),
      );
  }, 120_000);

  const findings = (files: ReadonlyMap<string, string>): string =>
    nodeAppsOf(files)
      .flatMap((app) => storeScopes(app).findings)
      .join("\n");

  it.each(APPS)("finds nothing in $fixture as generated", ({ fixture, store }) => {
    const files = apps.get(fixture)!;
    expect(files.has(store), store).toBe(true);
    expect(findings(files)).toBe("");
  });

  it.each(DROPS)("$undo", ({ at, after, from, to, found }) => {
    const files = apps.get(at.fixture)!;
    const text = files.get(at.store)!;
    const start = text.indexOf(after);
    expect(start, `${at.store} has no '${after}'`).toBeGreaterThan(-1);
    const rest = text.slice(start);
    expect(rest, "the edit finds its place").toMatch(from);
    const edited = text.slice(0, start) + rest.replace(from, to);
    expect(findings(new Map([...files, [at.store, edited]]))).toMatch(found);
  });

  it("a scope handed to a reader that ignores it is dropped", () => {
    const store = "d/journal/entry.repository.ts";
    const files = apps.get(STREAM)!;
    const dropped = (from: ReadonlyMap<string, string>): string =>
      nodeAppsOf(from).flatMap(droppedScopes).join("\n");
    expect(dropped(files)).toBe("");
    const text = files.get(store)!;
    // `all` hands the scope over itself, beside the reader's own default.
    const handed = text.replace("await this._loadAll()", "await this._loadAll(entryStreamScope())");
    expect(handed, "the edit finds its place").not.toBe(text);
    expect(dropped(new Map([...files, [store, handed]]))).toBe("");
    const edited = handed.replace(", scope ?? undefined))", "))");
    expect(edited, "the edit finds its place").not.toBe(handed);
    expect(dropped(new Map([...files, [store, edited]])).split("\n")).toEqual([
      "journal/entry.repository.ts#_loadAll: entryStreamScope",
      "journal/entry.repository.ts#findAll: entryStreamScope",
    ]);
  });
});
