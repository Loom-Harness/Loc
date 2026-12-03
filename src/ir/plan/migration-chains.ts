// The migration chains a system records — the units the migration builder
// derives a generation for, the snapshot store keys a baseline by, and the
// system orchestrator hands each backend.
//
// Every needsDb backend deployable records, in its own database:
//
//   - one CONTEXT chain per context it hosts, named after the context: every
//     table stamped with that context's schema (aggregates, parts, joins,
//     value collections, workflow state, projections, the `<ctx>_events` log);
//   - one DEPLOYABLE chain, named after the deployable: every table with no
//     context schema (`_outbox`, `_inbox`, `_timer`, the audit and provenance
//     records).
//
// The deployable chain is a unit whenever the deployable hosts a context,
// whether or not it has runtime tables: which runtime tables exist is a fact
// of the schema derivation (`src/system/migrations-builder.ts`), which this
// layer cannot reach, and a unit with no tables derives no steps and records
// no entry — the same as a context with no tables.
//
// Every context is hosted by exactly one backend deployable
// (`loom.deployable-shares-context`), so a context chain's host is that
// deployable.  Every consumer that asks "which chains exist, and whose tables
// does each derive" reads this fact, so the builder, the drift check and the
// chain the backends render cannot disagree on the set.
// `test/system/migration-chains-census.test.ts` refuses a re-derivation in
// the migration pipeline.

import type {
  EnrichedBoundedContextIR,
  EnrichedSubdomainIR,
  EnrichedSystemIR,
} from "../types/loom-ir.js";
import { databaseOf } from "../util/databases.js";

/** Which tables a chain records: one context's, or its host's runtime
 *  tables. */
export type MigrationChainKind = "context" | "deployable";

/** One recorded migration chain. */
export interface MigrationChainUnit {
  readonly kind: MigrationChainKind;
  /** The chain's name — the context's or the deployable's.  What
   *  `MigrationsIR.module` and a chain entry's `module` carry. */
  readonly name: string;
  /** The backend deployable whose database the chain migrates. */
  readonly host: string;
  /** The contexts whose tables the chain derives: the context itself, or
   *  every context the deployable hosts (whose declarations decide which
   *  runtime tables exist). */
  readonly contexts: readonly EnrichedBoundedContextIR[];
  /** The same contexts as the subdomain view the schema derivation reads
   *  (`schemaFromModule`), named after the chain. */
  readonly module: EnrichedSubdomainIR;
}

/** The key a chain's baseline is stored and looked up under, unique across
 *  both kinds (a context and a deployable may share a name). */
export function chainKey(kind: MigrationChainKind, name: string): string {
  return `${kind}:${name}`;
}

/** The system's migration chains: per needsDb deployable in declaration
 *  order, its deployable chain first, then its context chains in context
 *  declaration order. */
export function migrationChains(
  sys: Pick<EnrichedSystemIR, "subdomains" | "deployables">,
): MigrationChainUnit[] {
  const units: MigrationChainUnit[] = [];
  const claimed = new Set<string>();
  for (const d of sys.deployables) {
    if (!databaseOf(sys, d)) continue;
    const hosted = new Set(d.contextNames);
    const pairs = sys.subdomains.flatMap((sd) =>
      sd.contexts
        .filter((c) => hosted.has(c.name) && !claimed.has(c.name))
        .map((ctx) => ({ sd, ctx })),
    );
    if (pairs.length === 0) continue;
    for (const { ctx } of pairs) claimed.add(ctx.name);
    const contexts = pairs.map((p) => p.ctx);
    units.push({
      kind: "deployable",
      name: d.name,
      host: d.name,
      contexts,
      module: { ...pairs[0]!.sd, name: d.name, contexts, migrationsOwner: d.name },
    });
    for (const { sd, ctx } of pairs) {
      units.push({
        kind: "context",
        name: ctx.name,
        host: d.name,
        contexts: [ctx],
        module: { ...sd, name: ctx.name, contexts: [ctx], migrationsOwner: d.name },
      });
    }
  }
  return units;
}

/** The host deployable of each context that has a context chain. */
export function contextHosts(
  sys: Pick<EnrichedSystemIR, "subdomains" | "deployables">,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const u of migrationChains(sys)) if (u.kind === "context") out.set(u.name, u.host);
  return out;
}
