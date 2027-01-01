// How the emitted code names an aggregate's `File` paths
// (`src/ir/plan/file-columns.ts`), and the first line of the save that asks the
// file store whether the writer may take a new key (`host/files.store.ts`).

import { type FilePath, filePaths, raisedFilePaths } from "../../ir/plan/file-columns.js";
import { addressTenantField } from "../../ir/plan/file-links.js";
import type {
  BoundedContextIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
} from "../../ir/types/loom-ir.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { openAside } from "./open-repository.js";
import { T } from "./ts-symbols.js";

/** The paths as the wire spells them. */
export const memberNames = (paths: readonly FilePath[]): string[][] =>
  paths.map((p) => p.map((s) => s.name));

/** The paths as the domain class spells its members. */
const rowPaths = (paths: readonly FilePath[]): string[][] =>
  paths.map((p) => p.map((s) => DOMAIN_NAMES.ts.prop(s.name)));

/** `expr`, an instance built from a stored row of `agg`, its files remembered as the ones of
 *  the row's tenant: a handler or a projection may answer one without the row, and its
 *  address still names the tenant it opens in. */
export function filesKept(agg: EnrichedAggregateIR, ctx: BoundedContextIR, expr: string): string {
  const tenant = addressTenantField(agg, ctx);
  const paths = tenant === undefined ? [] : filePaths(agg, ctx);
  return tenant === undefined || paths.length === 0
    ? expr
    : `${T.filesKept}(${expr}, ${JSON.stringify(DOMAIN_NAMES.ts.prop(tenant))}, ${JSON.stringify(rowPaths(paths))})`;
}

/** `digest`: how a key names its tenant and its uploader, in the file store that
 *  mints keys and in the purge that finds a tenant's files by them.  `createHash` is
 *  how the file names node's function. */
export const fileKeyDigest = (createHash: string): readonly string[] => [
  "const digest = (uuid: string, id: string): string =>",
  `  ${createHash}("sha256").update(\`\${uuid}\\0\${id}\`).digest("hex").slice(0, 32);`,
];

/** The first statement of the `save` of an aggregate that holds a `File` or sends
 *  one on in an event: a key the stored row does not hold must be one the writer
 *  may read, and the file's address, type and size are written into the row and the
 *  event from the server's own record.  It runs before anything is written or any
 *  event is pulled. */
export function attachCheckLines(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): string[] {
  const paths = filePaths(agg, ctx);
  const raised = Object.entries(raisedFilePaths(agg, ctx));
  if (paths.length === 0 && raised.length === 0) return [];
  const sent =
    raised.length === 0
      ? ""
      : `, ${JSON.stringify(Object.fromEntries(raised.map(([event, p]) => [event, memberNames(p)])))}`;
  const admit = `${T.admitFiles}(${JSON.stringify(rowPaths(paths))}, aggregate, () => ${openAside(`${agg.name}Repository`, "this.#work")}.findById(aggregate.id), this.#work${sent})`;
  return [`    await ${admit};`];
}
