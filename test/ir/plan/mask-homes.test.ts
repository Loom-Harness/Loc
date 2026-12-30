// Which declaration a name means in a body, for the masks its values carry (`ownerName`,
// `src/ir/enrich/mask-flow.ts`).  A namesake in another context adds no refusal and no
// gate, and takes none away.

import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { homesOf } from "../../../src/ir/plan/mask-scope.js";
import { shareProof } from "../../../src/ir/plan/share-record.js";
import type { EnrichedBoundedContextIR } from "../../../src/ir/types/loom-ir.js";
import { walkExprDeep } from "../../../src/ir/util/walk.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { buildLoomModel } from "../../_helpers/ir.js";

const MASK = " mask unless currentUser.role == agent";

/** `Lockers` opens a locker by the code of a badge of `Rooms`, whose tag is a value
 *  object of `Tags`. */
const model = (o: { badge?: string; first?: string; last?: string }): string => `system H {
  roles { agent staff }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  ${o.first ?? ""}
  subdomain Office {
    context Tags { published valueObject Tag { text: string } }
    context Rooms has handlers {
      aggregate Badge is optimisticallyConcurrent, has crud { code: int${o.badge ?? ""}  tag: Tags.Tag }
    }
    context Lockers has handlers {
      aggregate Locker is optimisticallyConcurrent {
        label: string
        key: int
        create(label: string, key: int) requires exists Rooms.Badge as b where b.code == key {
          label := label
          key := key
        }
      }
    }
  }
  ${o.last ?? ""}
  api OfficeApi has routes(of: Office)
  storage primary { type: postgres }
  resource roomsState { for: Rooms, kind: state, use: primary }
  resource lockersState { for: Lockers, kind: state, use: primary }
  deployable d {
    platform: node  contexts: [Tags, Rooms, Lockers]  resources: [roomsState, lockersState]
    serves: OfficeApi  port: 4000  auth: required
  }
}
language Domain { term Badge { plural: Badges } term Locker { plural: Lockers } }`;

/** A context nothing names, with a badge and a tag of its own. */
const yard = (mask: string): string => `subdomain Yard { context Gates {
    aggregate Badge is optimisticallyConcurrent { code: int${mask} }
    published valueObject Tag { text: string }
  } }`;

const flows = async (source: string): Promise<string[]> =>
  validateLoomModel(await buildLoomModel(source))
    .filter((d) => d.code === "loom.mask-flow" && d.source?.startsWith("Lockers"))
    .map((d) => d.message);

/** The gate of the create, which asks for the mask of what it looks up by. */
const gate = async (source: string): Promise<unknown> => {
  const all = await contextsOf(source);
  const locker = all.find((c) => c.name === "Lockers")!.aggregates[0]!;
  return JSON.parse(
    JSON.stringify(locker.creates![0]!.statements[0], (k, v) => (k === "origin" ? undefined : v)),
  );
};

describe("a namesake of what a lookup reads", () => {
  it.each(["first", "last"] as const)("adds no refusal where nothing names it (%s)", async (at) => {
    expect(await flows(model({}))).toEqual([]);
    expect(await flows(model({ [at]: yard(MASK) }))).toEqual([]);
    expect(await gate(model({ [at]: yard(MASK) }))).toEqual(await gate(model({})));
  });

  it.each(["first", "last"] as const)("is judged by its own read gate (%s)", async (at) => {
    // A criterion that asks for a badge inherits the gate of the read of badges.
    const gated = (gate: string, beside: string) =>
      model({ [at]: beside })
        .replace("context Rooms has handlers {", `context Rooms has handlers { ${gate}`)
        .replace(
          "aggregate Locker is",
          `criterion Open(c: int) of Locker = exists Rooms.Badge as b where b.code == c
      query OpenLockers { code: int }
      queryHandler OpenLockers(q: OpenLockers): Locker[] {
        let r = Locker.all(Open(q.code))
        return r
      }
      aggregate Locker is`,
        );
    const POLICY = "policy { read Badge requires currentUser.role == agent }";
    const asked = async (source: string) =>
      JSON.stringify((await contextsOf(source)).find((c) => c.name === "Lockers")!.queryHandlers);
    const other = yard("").replace("aggregate Badge", `${POLICY} aggregate Badge`);
    expect(await asked(gated(POLICY, yard("")))).toContain('"value":"agent"');
    expect(await asked(gated("", other))).not.toContain('"value":"agent"');
  });

  it.each(["first", "last"] as const)("takes no gate away (%s)", async (at) => {
    const alone = await gate(model({ badge: MASK }));
    expect(alone).toMatchObject({ kind: "requires", maskLookup: true });
    expect(await gate(model({ badge: MASK, [at]: yard("") }))).toEqual(alone);
  });
});

describe("homesOf", () => {
  it("takes the context a name is written with, and every one for a bare name", async () => {
    const all = await contextsOf(model({ last: yard("") }));
    const from = (name: string, owner: string) =>
      homesOf(owner, all.find((c) => c.name === name)!, all).map((c) => c.name);
    expect(from("Lockers", "Rooms.Badge")).toEqual(["Rooms"]);
    expect(from("Gates", "Rooms.Badge")).toEqual(["Rooms"]);
    expect(from("Gates", "Badge")).toEqual(["Gates"]);
    expect(from("Lockers", "Badge")).toEqual(["Rooms", "Gates"]);
  });
});

// Without its context, the asking context's own namesake would answer for the type.
describe("a type of another context", () => {
  it.each([
    "api-call",
    "api-call-auth",
    "exists-cross-context",
    "foreign-id-check",
    "foreign-value-home-ids",
    "query-send",
    "tenant-links-sharing",
  ])("carries that context in %s", async (fixture) => {
    const source = readFileSync(
      path.resolve(__dirname, `../../fixtures/corpus/${fixture}.ddd`),
      "utf8",
    ).replaceAll("__PLATFORM__", "node");
    const all = await contextsOf(source);
    const bare = all.flatMap((c) => bareForeign(c, all).map((name) => `${c.name}: ${name}`));
    expect(bare).toEqual([]);
  });
});

const contextsOf = async (source: string): Promise<EnrichedBoundedContextIR[]> =>
  (await buildLoomModel(source)).systems[0]!.subdomains.flatMap((s) => s.contexts);

type Decl = { name: string; builtin?: true; systemLevel?: boolean };
const declared = (c: EnrichedBoundedContextIR): Decl[] => [
  ...c.aggregates,
  ...c.aggregates.flatMap((a) => a.parts),
  ...c.valueObjects,
  ...c.enums,
  ...c.payloads,
];

/** The entities and value objects a type of `ctx` names without saying whose they are. */
function bareForeign(ctx: EnrichedBoundedContextIR, all: EnrichedBoundedContextIR[]): string[] {
  const own = new Set(declared(ctx).map((d) => d.name));
  const foreign = new Set(
    all.flatMap(declared).flatMap((d) => (d.builtin || d.systemLevel ? [] : [d.name])),
  );
  const out = new Set<string>();
  const visit = (node: unknown): void => {
    if (typeof node !== "object" || node === null) return;
    const t = node as { kind?: unknown; name?: unknown; context?: unknown };
    const names = (t.kind === "entity" || t.kind === "valueobject") && typeof t.name === "string";
    if (names && t.context === undefined && !own.has(t.name as string))
      if (foreign.has(t.name as string)) out.add(t.name as string);
    for (const v of Object.values(node)) visit(v);
  };
  // Copies of other contexts' declarations, each in the terms of its own.
  const { foreignTypes: _, ...rest } = ctx;
  visit(rest);
  return [...out];
}

describe("a rule through another context's share record", () => {
  it("is not proven by the context's own record of that name", async () => {
    const source = readFileSync(
      path.resolve(__dirname, "../../fixtures/corpus/shareable.ddd"),
      "utf8",
    ).replaceAll("__PLATFORM__", "node");
    const ctx = (await contextsOf(source)).find((c) => c.policyRowRules.length > 0)!;
    const proven = ctx.policyRowRules.filter((r) => {
      const proof = shareProof(r, ctx, undefined);
      return proof.ok && proof.records.length > 0;
    });
    expect(proven.length).toBeGreaterThan(0);
    const elsewhere = structuredClone(proven[0]!);
    walkExprDeep(elsewhere.where, (e) => {
      if (e.kind === "exists") e.context = "Elsewhere";
    });
    expect(shareProof(elsewhere, ctx, undefined).ok).toBe(false);
  });
});
