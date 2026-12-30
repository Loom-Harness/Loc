// Which columns tie the row of a contained part to the clause that holds it.
//
// ```ddd
// aggregate Job {
//   contains quote: Quote?   contains spare: Quote?
//   contains box: Box?       contains shelf: Case?
//   entity Box { contains inner: Chip? }   entity Case { contains inner: Chip? }
// }
// ```
//
//   quote   job_id not null, contained_as in ('quote', 'spare')
//   chip    box_id, case_id        exactly one of them set
//   box     job_id not null
//
// A part has one table, whoever contains it.  Each owner has a key column of its own, so
// a foreign key can check it, and two clauses of ONE owner are told apart by the clause's
// name.  A part contained once has the owner's key alone.
//
// The migration, both node mappings, the reads and the saves render this list; the columns
// of a part's fields are `storedColumns`'.

import { lowerFirst } from "../../util/naming.js";
import type { AggregateIR, ContainmentIR } from "../types/loom-ir.js";
import { ownerKeyColumn } from "../util/column-name.js";
import { containmentsOfPart } from "../util/containment-parent.js";

/** The column holding the name of the clause a row belongs to. */
export const CLAUSE_COLUMN = "contained_as";
/** Its key in a flat row. */
export const CLAUSE_PROP = "containedAs";

/** The key to one entity that contains the part. */
export interface PartOwnerKey {
  /** The entity that declares the clause: the aggregate, or one of its parts. */
  readonly owner: string;
  /** The entity whose table the key references: `owner`, or the base whose table a
   *  concrete aggregate shares. */
  readonly references: string;
  readonly column: string;
  /** The key of the column in a flat row. */
  readonly prop: string;
  /** Another owner may hold the row instead. */
  readonly nullable: boolean;
  /** The clauses of this owner that hold at most one part. */
  readonly single: readonly string[];
  /** Every clause of this owner. */
  readonly clauses: readonly string[];
}

export interface PartKeys {
  /** The aggregate first, then its parts as declared. */
  readonly owners: readonly PartOwnerKey[];
  /** The values of `contained_as`; undefined where the owner's key says enough. */
  readonly clauses?: readonly string[];
}

/** The key columns of the part `partName`.  `rootTable` is the entity whose table holds
 *  the aggregate's row. */
export function partKeys(agg: AggregateIR, partName: string, rootTable: string): PartKeys {
  const byOwner = new Map<string, { nested: boolean; contains: ContainmentIR[] }>();
  for (const { owner, nested, containment } of containmentsOfPart(agg, partName)) {
    const seen = byOwner.get(owner) ?? { nested, contains: [] };
    seen.contains.push(containment);
    byOwner.set(owner, seen);
  }
  // A part nothing contains keeps the aggregate's key.
  if (byOwner.size === 0) byOwner.set(agg.name, { nested: false, contains: [] });
  const several = byOwner.size > 1;
  const owners = [...byOwner].map(([owner, { nested, contains }]): PartOwnerKey => {
    const references = nested ? owner : rootTable;
    return {
      owner,
      references,
      column: ownerKeyColumn(references),
      prop: several ? `${lowerFirst(references)}Id` : "parentId",
      nullable: several,
      single: contains.filter((c) => !c.collection).map((c) => c.name),
      clauses: contains.map((c) => c.name),
    };
  });
  if (owners.every((o) => o.clauses.length < 2)) return { owners };
  return { owners, clauses: [...new Set(owners.flatMap((o) => o.clauses))] };
}

/** What a row of the clause `clause` of `owner` holds in the key columns, and how a read
 *  finds it. */
export interface ClauseKey {
  readonly key: PartOwnerKey;
  /** The value of `contained_as`, where the table has it. */
  readonly clause?: string;
  /** The keys of the other owners, empty on this row. */
  readonly others: readonly PartOwnerKey[];
}

export function clauseKey(
  agg: AggregateIR,
  owner: string,
  containment: ContainmentIR,
  rootTable: string,
): ClauseKey {
  const { owners, clauses } = partKeys(agg, containment.partName, rootTable);
  const key = owners.find((o) => o.owner === owner);
  if (!key) throw new Error(`internal: '${owner}' does not contain '${containment.partName}'`);
  return {
    key,
    ...(clauses ? { clause: containment.name } : {}),
    others: owners.filter((o) => o !== key),
  };
}

/** Whether a part is built without its owner: some clause sits in another part, whose id a
 *  new part cannot know, so the save takes the owner from the tree. */
export function builtWithoutOwner(agg: AggregateIR, partName: string): boolean {
  return containmentsOfPart(agg, partName).some((s) => s.nested);
}
