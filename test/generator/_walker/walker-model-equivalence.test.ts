// D-FRONTEND-CONTRACT — The two `WalkerModel` adapters answer alike.
//
// React, Vue, Svelte, Angular, Feliz and Flutter walk their pages on the model
// `walkerModelOfContract` builds from the Frontend Contract; every other target
// walks on the one `walkerModelOf` builds from the enriched contexts.  For every
// tracked model with a contract-built frontend, this serializes both models over the facts a
// page walk and a whole-ui scan read — the type scope a form resolves in, the
// finds and projections a read calls, the create requests, the error records,
// the operations and workflows a form renders, the rules a form validates a
// create or operation request against, and the context each type's identity
// text is keyed under — and requires them equal.  A fact the contract
// does not carry shows up here as a model difference, not as emitted text.

import { describe, expect, it } from "vitest";
import {
  type WalkerHome,
  type WalkerModel,
  type WalkerReach,
  walkerModelOfContract,
} from "../../../src/generator/_walker/walker-model.js";
import { walkerModelOf } from "../../../src/generator/_walker/walker-model-enriched.js";
import {
  buildFrontendContract,
  type FrontendContract,
} from "../../../src/ir/contract/frontend-contract.js";
import { withSharedNames } from "../../../src/ir/plan/shared-names.js";
import type { BoundedContextIR, EnrichedSystemIR } from "../../../src/ir/types/loom-ir.js";
import { deriveContextOperations } from "../../../src/ir/util/derived-operations.js";
import {
  enumPool,
  findValueObjectInScope,
  valueObjectPool,
} from "../../../src/ir/util/reachable-types.js";
import { servedPerContext } from "../../../src/util/builtin-aggregates.js";
import { inLanguageOf } from "../../../src/util/naming.js";
import { expectReach } from "../../_helpers/census-reach.js";
import { CONTRACT_FRAMEWORKS, trackedFrontendModels } from "../../_helpers/frontend-models.js";
import { systemsOf } from "../../_helpers/system-view.js";

/** The contexts the system hands a frontend deployable: its own, with every
 *  abstract base dropped except a polymorphic read home (`ownTable`). */
function frontendContexts(sys: EnrichedSystemIR, contextNames: readonly string[]) {
  const want = new Set(contextNames);
  return sys.subdomains
    .flatMap((sd) => sd.contexts)
    .filter((c) => want.has(c.name))
    .map((c) => ({
      ...c,
      aggregates: c.aggregates.filter((a) => !a.isAbstract || a.inheritanceUsing === "ownTable"),
    })) as BoundedContextIR[];
}

function enrichedModel(contexts: BoundedContextIR[], reach: WalkerReach): WalkerModel {
  if (reach === "contexts") return walkerModelOf({ contexts });
  const bcByAggregate = new Map<string, BoundedContextIR>();
  const bcByWorkflow = new Map<string, BoundedContextIR>();
  for (const c of contexts) {
    for (const a of c.aggregates) bcByAggregate.set(a.name, c);
    for (const w of c.workflows) bcByWorkflow.set(w.name, c);
  }
  return walkerModelOf({ bcByAggregate, bcByWorkflow });
}

/** The type names a walk can ask about: everything the contract names (the
 *  closure of the ui and its wire), plus the enums, aggregates, parts and
 *  workflows the contexts declare. */
function probes(contract: FrontendContract, contexts: readonly BoundedContextIR[]) {
  const w = contract.wire;
  const enums = [
    ...new Set([
      ...w.enums.map((e) => e.name),
      ...contexts.flatMap((c) => enumPool(c).map((e) => e.name)),
    ]),
  ].sort();
  // A walk looks a value object up only by a type it meets in a page body or
  // on the wire, and the contract carries the closure of both; an enum it may
  // also iterate whole (an `EnumBadge` catalogues every declared one).
  const valueObjects = w.valueObjects.map((v) => v.name).sort();
  return {
    enums,
    // A type of another context is met only through a type the home's own
    // declarations name, so a home is asked about the ones it reaches.
    reached: new Map(
      contexts.map((c) => [
        c.name,
        new Set([...enumPool(c), ...valueObjectPool(c)].map((d) => d.name)),
      ]),
    ),
    valueObjects,
    types: [
      ...new Set([
        ...enums,
        ...valueObjects,
        ...contexts.flatMap((c) =>
          c.aggregates.flatMap((a) => [a.name, ...a.parts.map((p) => p.name)]),
        ),
        ...contexts.flatMap((c) => c.workflows.map((x) => x.name)),
      ]),
    ].sort(),
    records: w.records.map((r) => r.name),
    instanceReads: w.workflows.flatMap((x) => (x.instanceReads ?? []).map((r) => r.operation)),
  };
}

function serialize(
  model: WalkerModel,
  p: ReturnType<typeof probes>,
  aggregateNames: readonly string[],
) {
  const reaches = (home: WalkerHome) => (n: string) => p.reached.get(home.name)?.has(n) ?? true;
  const homeFacts = (home: WalkerHome) => ({
    name: home.name,
    // An `EnumBadge` catalogues the text of every enum a home declares; the
    // catalogue is keyed, so the set is what it reads.
    declaredEnums: home.enums.map((e) => e.name).sort(),
    enums: Object.fromEntries(
      p.enums
        .filter(reaches(home))
        .map((n) => [n, enumPool(home).find((e) => e.name === n)?.values ?? null]),
    ),
    valueObjects: Object.fromEntries(
      p.valueObjects.filter(reaches(home)).map((n) => [
        n,
        findValueObjectInScope(home, n)?.fields.map((f) => ({
          name: f.name,
          type: f.type,
          optional: !!f.optional,
          default: sourceFree(f.default ?? null),
        })) ?? null,
      ]),
    ),
    owners: Object.fromEntries(p.types.map((t) => [t, model.modelTextOwner(t, home) ?? null])),
    errorRecords: p.records.filter((r) => model.isErrorRecord(home, r)),
  });
  return {
    homes: model.homes.map(homeFacts),
    ownerless: Object.fromEntries(
      p.types.map((t) => [t, model.modelTextOwner(t, undefined) ?? null]),
    ),
    aggregates: aggregateNames.map((name) => {
      const hit = model.aggregates.get(name);
      const home = model.homeOfAggregate(name);
      const ops = (hit?.agg.operations ?? []).filter((o) => o.visibility === "public");
      return {
        name,
        home: home?.name ?? null,
        operations: ops.map((o) => ({
          name: o.name,
          segment: o.segment,
          ifMatch: o.ifMatch,
          params: o.params.map((x) => ({
            name: x.name,
            type: x.type,
            labelledByAggregate: hit!.agg.fields.some((f) => f.name === x.name),
          })),
          // A form renders these; a param named like a record field prefills
          // from it (a provenanced one through its carrier).
          formParams: o.formParams.map((x) => {
            const field = hit!.agg.fields.find((f) => f.name === x.name);
            return {
              name: x.name,
              type: x.type,
              default: sourceFree(x.default ?? null),
              record: field ? { type: field.type, carrier: !!field.provenanced } : null,
            };
          }),
          gated: o.gated,
          clientGates: sourceFree(o.clientGates ?? null),
          // A form never sends a blank over one of these it cannot show.
          storedParams: o.storedParams ?? [],
          keptParams: o.keptParams ?? [],
          // A form validates its request against these before sending.
          invariants: sourceFree(o.invariants),
        })),
        fields: (hit?.agg.fields ?? []).map((f) => ({
          name: f.name,
          type: f.type,
          optional: !!f.optional,
          provenanced: !!f.provenanced,
        })),
        parts: (hit?.agg.parts ?? []).map((pt) => ({
          name: pt.name,
          provenanced: pt.fields.filter((f) => f.provenanced).map((f) => f.name),
        })),
        contains: hit?.agg.contains ?? [],
        display: hit?.agg.display ?? null,
        destroyable: hit?.agg.destroyable ?? null,
        create: home
          ? model.createRequestFields(home, { name }).map((f) => ({
              name: f.name,
              type: f.type,
              optional: f.optional,
              default: sourceFree(f.default ?? null),
            }))
          : null,
        createInvariants: home ? sourceFree(model.createInvariants(home, { name })) : null,
        pagedAll: model.isPagedAll(name),
      };
    }),
    workflows: [...model.workflows.entries()]
      .map(([name, { wf, home }]) => ({
        name,
        home: home.name,
        workflowHome: model.homeOfWorkflow(name)?.name ?? null,
        startable: wf.startable,
        params: wf.params.map((x) => ({ name: x.name, type: x.type })),
        resultSegment: wf.resultSegment ?? null,
        requestBase: wf.requestBase ?? null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    instanceReads: p.instanceReads.map((operation) => {
      const read = model.instanceRead(operation);
      return { operation, workflow: read?.workflow, home: read?.home.name, fields: read?.fields };
    }),
    readable: [...model.readableProjectionSet].sort(),
    listShaped: [...model.listShapedProjections].sort(),
  };
}

interface Cell {
  file: string;
  deployable: string;
  sys: EnrichedSystemIR;
  contract: FrontendContract;
  contexts: BoundedContextIR[];
}

async function cells(): Promise<Cell[]> {
  const out: Cell[] = [];
  for (const { file, model } of await trackedFrontendModels()) {
    for (const declared of systemsOf(model)) {
      if (declared.uis.length === 0) continue;
      for (const d of declared.deployables) {
        const sys = withSharedNames(declared, d);
        if (!d.uiName || !CONTRACT_FRAMEWORKS.has(d.uiFramework ?? "")) continue;
        // The contract a deployable is emitted from: built over the contexts it reads.
        // The subject is the two adapters, so both models list the same
        // operations: every one the context declares, as the enriched side does.
        const contract = buildFrontendContract(model, sys, new Set(d.contextNames), (ctx) =>
          deriveContextOperations(ctx),
        );
        out.push({
          file,
          deployable: d.name,
          sys,
          contract,
          contexts: frontendContexts(sys, d.contextNames),
        });
      }
    }
  }
  return out;
}

describe("WalkerModel adapters answer alike", () => {
  it("the contract-built model equals the enriched one, for every contract-built frontend", async () => {
    const all = await cells();
    expectReach("contract-built frontend deployables", all.length, 20);
    // A model split across imported files is among them.
    expect(all.some((c) => c.file === "web/src/examples/erp/main.ddd")).toBe(true);
    const diffs: string[] = [];
    for (const c of all) {
      const names = c.contexts.map((x) => x.name);
      const aggregateNames = [
        ...new Set(
          c.contexts.flatMap((x) =>
            // Pages read a per-context built-in through its written routes, so the
            // walker holds none of its operations or finds.
            x.aggregates.filter((a) => !servedPerContext(a)).map((a) => a.name),
          ),
        ),
      ];
      const p = probes(c.contract, c.contexts);
      for (const reach of ["aggregates", "contexts"] as const) {
        // Named by the model's own dictionary, as the emitters are.
        const enriched = inLanguageOf(c.sys, () =>
          serialize(enrichedModel(c.contexts, reach), p, aggregateNames),
        );
        const contract = serialize(
          walkerModelOfContract(c.contract, names, reach),
          p,
          aggregateNames,
        );
        const a = JSON.stringify(enriched);
        const b = JSON.stringify(contract);
        if (a !== b)
          diffs.push(`${c.file} ${c.deployable} (${reach}): ${firstDiff(enriched, contract)}`);
      }
    }
    expect(diffs).toEqual([]);
  }, 900_000);
});

/** `x` without the source spans and macro origins the IR carries, nor the mark of
 *  a written `exposed(…)`, which only the mask check reads; the contract ships none. */
function sourceFree<T>(x: T): T {
  // `exposed(…)` is a mark for the mask check; the contract drops it.
  const dropped = (k: string): boolean => k === "origin" || k === "exposed";
  return JSON.parse(JSON.stringify(x, (k, v) => (dropped(k) ? undefined : v)));
}

/** The first path at which two serialized models disagree. */
function firstDiff(a: unknown, b: unknown, at = "$"): string {
  if (JSON.stringify(a) === JSON.stringify(b)) return "";
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = [...new Set([...Object.keys(a as object), ...Object.keys(b as object)])];
    for (const k of keys) {
      const d = firstDiff(
        (a as Record<string, unknown>)[k],
        (b as Record<string, unknown>)[k],
        `${at}.${k}`,
      );
      if (d) return d;
    }
  }
  return `${at}: enriched ${JSON.stringify(a)?.slice(0, 160)} ≠ contract ${JSON.stringify(b)?.slice(0, 160)}`;
}
