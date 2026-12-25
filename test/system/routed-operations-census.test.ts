// The routed list against the derived one.
//
// An api with `routes(of: S)` writes a route for each operation the compiler
// derives for S (`util/api-surface.ts`).  `routedOperations`
// (`src/ir/plan/routed-operations.ts`) is the list of what the written routes
// serve; consumers move from the derived list to it, so for every slot the two
// must answer alike: method and path, kind, params, response, success status
// and declared error statuses.
//
// Every way they differ is one rule below, with the reason it holds.  A rule
// that matches nothing fails the census, so the change that closes a gap
// deletes its rule.  A slot a hand-written route takes is the author's
// operation and is not compared.

import { describe, expect, it } from "vitest";
import { createRequestFields } from "../../src/ir/plan/create-request.js";
import { polymorphicReadOperations } from "../../src/ir/plan/repo-polymorphic.js";
import { type RoutedOperation, routedOperations } from "../../src/ir/plan/routed-operations.js";
import type { BoundedContextIR, TypeIR } from "../../src/ir/types/loom-ir.js";
import { apiSubdomains } from "../../src/ir/util/api-scope.js";
import {
  type ApiOperationIR,
  type ApiOperationParamIR,
  explicitRouteSlot,
  routeSlot,
  successStatus,
} from "../../src/ir/util/api-surface.js";
import { deriveContextOperations } from "../../src/ir/util/derived-operations.js";
import { routedApiOperations } from "../../src/ir/util/routed-api-operations.js";
import { plural } from "../../src/util/naming.js";
import { expectReach } from "../_helpers/census-reach.js";
import { dddSourceOf, trackedDddFiles } from "../_helpers/ddd-corpus.js";
import { buildLoomModel } from "../_helpers/ir.js";

/** A way the two lists may differ. */
type Rule =
  /** The list read is `list<Aggs>` routed and `all<Agg>` derived. */
  | "id: list read"
  /** An unambiguous multi-word operation is routed under its own name
   *  (`addLine`), and derived under the qualified one (`addLineOrder`). */
  | "id: own operation name";

const RULES: readonly Rule[] = ["id: list read", "id: own operation name"];

function fmtType(t: TypeIR | undefined): string {
  if (!t) return "none";
  switch (t.kind) {
    case "primitive":
      return t.name;
    case "id":
      return `${t.targetName} id`;
    case "entity":
    case "enum":
    case "valueobject":
      return t.name;
    case "array":
      return `${fmtType(t.element)}[]`;
    case "optional":
      return `${fmtType(t.inner)}?`;
    case "genericInstance":
      return `${fmtType(t.arg)} ${t.ctor}`;
    case "union":
      return t.variants.map(fmtType).join(" or ");
    default:
      return t.kind;
  }
}

/** Both lists' params: a routed one may also ride where no derived one does (a
 *  header, a raw body), so the location is compared as text. */
const fmtParams = (
  ps: readonly { readonly location: string; readonly name: string; readonly type: TypeIR }[],
): string => ps.map((p) => `${p.location}:${p.name}:${fmtType(p.type)}`).join(" ");

/** The derived params in the routed spelling: the path id is typed by its
 *  aggregate, and a create's one entity body is the create record's fields. */
function expectedParams(d: ApiOperationIR, ctx: BoundedContextIR): string {
  const agg = ctx.aggregates.find((a) => a.name === d.aggregate)!;
  return fmtParams(
    d.params.flatMap((p): ApiOperationParamIR[] => {
      if (p.location === "path") return [{ ...p, type: { kind: "id", targetName: d.aggregate } }];
      if (d.kind === "create")
        return createRequestFields(ctx.payloads, agg).map((f) => ({
          name: f.name,
          type: f.type,
          location: "body",
        }));
      return [p];
    }),
  );
}

/** Whether the routed answer is the derived one on the wire. */
function sameResponse(d: ApiOperationIR, r: RoutedOperation): boolean {
  const derived = fmtType(d.responseType);
  const routed = fmtType(r.responseType);
  if (derived === routed) return true;
  // A derived create declares the aggregate and answers `{ id }`.
  if (d.kind === "create") return r.success.idOf === d.aggregate;
  // The permission query answers `{ allowed }` in both.
  if (d.kind === "gateProbe") return routed === "CanResult";
  // The routed spelling names the response record of the same rows.
  return routed === derived.replace(d.aggregate, `${d.aggregate}Response`);
}

interface Census {
  readonly files: number;
  readonly slots: number;
  readonly problems: string[];
  readonly used: Set<Rule>;
}

async function census(): Promise<Census> {
  const problems: string[] = [];
  const used = new Set<Rule>();
  let files = 0;
  let slots = 0;
  const population = trackedDddFiles().filter(
    (f) => f.startsWith("test/fixtures/corpus/") || f.startsWith("test/e2e/fixtures/"),
  );
  for (const file of population) {
    const source = dddSourceOf(file);
    if (!source.includes("routes(of")) continue;
    const loom = await buildLoomModel(source);
    files++;
    for (const sys of loom.systems) {
      for (const api of sys.apis) {
        if (!api.sourceModule) continue;
        const covered = apiSubdomains(api, sys.subdomains);
        const contexts = sys.subdomains
          .filter((s) => covered.includes(s.name))
          .flatMap((s) => s.contexts);
        const routed = routedOperations(api, contexts);
        const authored = new Set(api.routes.filter((r) => !r.origin).map(explicitRouteSlot));
        for (const ctx of contexts) {
          // The route-driven list states the same operations, in the same
          // order, as the derived one: every slot it shapes is the derived one.
          const named = routedApiOperations(api.routes, ctx);
          // Put back under the derived id, so the rest of the shape compares.
          const listed = named.map((o) => {
            if (o.kind !== "operation" || o.id !== o.operation?.name) return o;
            used.add("id: own operation name");
            const long = deriveContextOperations(ctx).find(
              (d) => routeSlot(d.method, d.path) === routeSlot(o.method, o.path),
            )!;
            return { ...o, id: long.id, idTokens: long.idTokens };
          });
          const taken = new Set(authored);
          const expected = deriveContextOperations(ctx).filter(
            (d) => !taken.has(routeSlot(d.method, d.path)),
          );
          const show = (ops: readonly ApiOperationIR[]): string =>
            JSON.stringify(
              ops
                .filter((o) => !taken.has(routeSlot(o.method, o.path)))
                .map(({ claimedByExplicitRoute: _, ...o }) => o),
            );
          if (show(listed) !== show(expected))
            problems.push(
              `${file} ${api.name} ${ctx.name}: routed list differs\n${show(listed)}\n${show(expected)}`,
            );
          // The derived surface: each aggregate's own routes, and the reads of a
          // routed polymorphic base.
          const derived = [
            ...deriveContextOperations(ctx),
            ...ctx.aggregates
              .filter((a) => a.isAbstract)
              .flatMap((a) => polymorphicReadOperations(a, ctx)),
          ];
          for (const d of derived) {
            const slot = routeSlot(d.method, d.path);
            if (authored.has(slot)) continue;
            slots++;
            const at = `${file} ${api.name} ${slot}`;
            const r = routed.find((x) => routeSlot(x.method, x.path) === slot);
            if (!r) {
              problems.push(`${at}: no route`);
              continue;
            }
            if (r.kind !== d.kind) problems.push(`${at}: kind ${d.kind} / ${r.kind}`);
            if (r.id !== d.id) {
              if (
                d.kind === "find" &&
                d.find?.name === "all" &&
                r.id === `list${plural(d.aggregate)}`
              )
                used.add("id: list read");
              else if (d.kind === "operation" && r.id === d.operation?.name)
                used.add("id: own operation name");
              else problems.push(`${at}: id ${d.id} / ${r.id}`);
            }
            const params = fmtParams(r.params);
            if (params !== expectedParams(d, ctx))
              problems.push(`${at}: params ${expectedParams(d, ctx)} / ${params}`);
            if (!sameResponse(d, r))
              problems.push(
                `${at}: response ${fmtType(d.responseType)} / ${fmtType(r.responseType)}`,
              );
            if (successStatus(d) !== r.success.status)
              problems.push(`${at}: success ${successStatus(d)} / ${r.success.status}`);
            const statuses = d.errorStatuses.join();
            if (statuses !== r.errorStatuses.join())
              problems.push(`${at}: errors ${statuses} / ${r.errorStatuses.join()}`);
          }
        }
      }
    }
  }
  return { files, slots, problems, used };
}

describe("routed operations against the derived surface", () => {
  it("answers every derived slot alike, but for the named rules", async () => {
    const c = await census();
    expectReach("routes(of:) models", c.files, 500);
    expectReach("derived slots", c.slots, 4000);
    expect(c.problems).toEqual([]);
    expect(RULES.filter((r) => !c.used.has(r))).toEqual([]);
  }, 300_000);
});
