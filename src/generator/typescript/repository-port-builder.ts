// ---------------------------------------------------------------------------
// Domain-owned repository PORTS (hexagonal architecture — audit S7).
//
// The generated domain layer must not depend on the concrete infra
// repository.  Each aggregate's concrete `<Agg>Repository` (in
// `db/repositories/`) now `implements` a domain-side PORT interface
// `<Agg>RepositoryPort`, pooled into one `domain/repository-ports.ts`
// file (the same pooling convention `domain/ids.ts` / `domain/value-objects.ts`
// already use).  The domain SERVICE (`domain/services.ts`) type-imports the
// PORT — never the concrete class — so the one backward edge into
// infrastructure is gone.  Java models this exactly (a domain-package
// `interface <Agg>Repository` + an infra `<Agg>RepositoryImpl`); this brings
// the node backend to parity.
//
// The port is ORM-neutral BY CONSTRUCTION: it is derived from the concrete
// repo's PUBLIC method headers, which already name only domain types
// (`Loaded<Agg>`, `Ids.<Agg>Id`, value objects, the principal `User`) — no Drizzle/`Tx`
// vocabulary ever appears in a public signature.  Presentation (`toWire`) is
// excluded (it is not part of the repository contract — audit note).
//
// A domain service changes no row, so its port has the READS only and they answer
// the read-only `Loaded<Agg>`: a service can neither store a row nor run an
// operation past its gate.
//
// A handler's body holds the same reads with the three checked writes,
// `Handed<Agg>Repository`: `insert`, `save` and `remove` take only the row a function
// of the gates module returned, and there is no `delete` by id.
//
// Because the members are EXTRACTED from the exact strings the concrete
// emits, `implements` type-checks: the class carries those signatures, and the
// `Stored<Agg>` it answers is a `Loaded<Agg>`.
// ---------------------------------------------------------------------------

import type { EnrichedBoundedContextIR } from "../../ir/types/loom-ir.js";
import { enumPool, valueObjectPool } from "../../ir/util/reachable-types.js";
import { lines } from "../../util/code-builder.js";
import { mapUnmarked } from "../_imports/symbol.js";
import { refType, tsImportSlot, tsNamed } from "../_imports/ts.js";
import { DOMAIN_NAMES, tsSignatureName } from "../_symbols/plan.js";
import { authModule, barrel } from "./layout.js";
import type { PortRowTypes } from "./marked-rows.js";
import { refsTsSymbol } from "./ts-symbols.js";

const _N = DOMAIN_NAMES.ts;

/** The module every importer reads the repository ports by — its own
 *  context's ports from inside a context, the host's outside one. */
const PORT_POOL_MODULE = barrel("repository-ports");

/** The port interface name for an aggregate — distinct from the concrete
 *  `<Agg>Repository` class so the concrete file can import + `implements` it
 *  without a name collision, and the concrete class NAME stays unchanged
 *  (composition-root wiring byte-identical → runtime unchanged). */
function repoPortName(aggName: string): string {
  return `${aggName}RepositoryPort`;
}

/** The port in a type position, as a reference: a model type of its name keeps
 *  that name in the module, and the port's import moves aside. */
export const repoPortRef = (aggName: string): string =>
  refType(tsNamed(PORT_POOL_MODULE, repoPortName(aggName)));

/** The repository of an aggregate as a handler's body holds it. */
const handedRepoName = (aggName: string): string => `Handed${aggName}Repository`;
export const handedRepoRef = (aggName: string): string =>
  refType(tsNamed(PORT_POOL_MODULE, handedRepoName(aggName)));

/** What a repository class implements: the reads, and what a handler's body holds. */
export const implementedPorts = (aggName: string): string =>
  `${repoPortRef(aggName)}, ${handedRepoRef(aggName)}`;

/** Where a module's import of the ports it references goes. */
export const repoPortImportSlot = (): string => tsImportSlot(PORT_POOL_MODULE);

/** One aggregate's contribution to the pooled port file. */
export interface RepoPortSpec {
  aggName: string;
  /** Interface member signature lines (2-space indented, no `async`,
   *  trailing `;`): the reads, and the writes that take a marked row. */
  members: { readonly reads: string[]; readonly writes: string[] };
}

// A class-method header at exactly 2-space indent: `  async foo(a): Promise<X> {`.
// This matches ONLY the public async methods of the repository class:
//   - the constructor is not `async`;
//   - `private async _loadAll()` starts with `private `, so it fails `^  async`;
//   - `toWire(...)` is not `async`;
//   - module-level serialiser functions are at 0-indent (`export function …`),
//     never `  async name(`.
// So a whole-file line scan yields exactly the port-eligible surface.
const PORT_HEADER_RE = /^ {2}async ([A-Za-z0-9_]+)\((.*)\):\s*(.+?)\s*\{$/;

/** Derive interface member signatures by scanning a concrete repository file's
 *  source for its public `async` method headers — `  async foo(a): Promise<X> {`
 *  becomes `  foo(a): Promise<X>;`.  A method that takes a marked row is a write, and
 *  takes nothing else here; `delete` takes an id, answers nothing and is left out.
 *  ORM-neutral by construction (public signatures name only domain types);
 *  presentation (`toWire`) is excluded because it is not `async`. */
export function portMembersFromSource(src: string, rows: PortRowTypes): RepoPortSpec["members"] {
  const reads: string[] = [];
  const writes: string[] = [];
  for (const line of src.split("\n")) {
    const match = line.match(PORT_HEADER_RE);
    if (!match) continue;
    const [, name, params, ret] = match;
    const answer = ret!.replaceAll(rows.stored, rows.loaded);
    const taken = [rows.changed, rows.fresh, rows.removed].find((t) => params!.includes(t));
    if (taken !== undefined) {
      // `saveAll` takes the rows themselves; `insertAll` is for the store that observes
      // a save.
      if (params!.startsWith("rows: readonly (")) {
        writes.push(`  ${tsSignatureName(name!)}(${params}): ${answer};`);
        continue;
      }
      if (!params!.startsWith("row: ")) continue;
      const row = params!.replace(/^row: [^,]*/, () => `row: ${taken}`);
      writes.push(`  ${tsSignatureName(name!)}(${row}): ${answer};`);
    } else if (answer !== "Promise<void>") {
      reads.push(`  ${tsSignatureName(name!)}(${params}): ${answer};`);
    }
  }
  return { reads, writes };
}

/** A name in a member signature that is not a parameter's own, or a string. */
const TYPE_NAME_RE =
  /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?<![\w$.])([A-Za-z_$][\w$]*)(?![\w$]|\??:)/g;

/** Render the pooled `domain/repository-ports.ts` file from every aggregate's
 *  port spec, or `undefined` when there are none.  Imports are narrowed to the
 *  domain types the member signatures actually reference (no unused-import
 *  under the generated-code Biome/tsc gate). */
export function renderRepositoryPortsFile(
  specs: readonly RepoPortSpec[],
  ctx: EnrichedBoundedContextIR,
): string | undefined {
  const nonEmpty = specs.filter((s) => s.members.reads.length > 0);
  if (nonEmpty.length === 0) return undefined;

  // The members are the concrete repository's own text, which names a model
  // type bare; here each becomes a reference, so that a model type named like
  // another aggregate's port imports beside it.
  const modules = new Map<string, string>([
    ...[...valueObjectPool(ctx), ...enumPool(ctx)].map(
      (t) => [t.name, barrel("value-objects")] as const,
    ),
  ]);
  const members = (of: readonly string[]): string[] =>
    of.map((line) =>
      mapUnmarked(line, (text) =>
        text.replace(TYPE_NAME_RE, (whole, name: string | undefined) => {
          const module = name === undefined ? undefined : modules.get(name);
          return module === undefined ? whole : refType(tsNamed(module, name!));
        }),
      ),
    );

  return (
    lines(
      "// Auto-generated.  Do not edit by hand.",
      "// Domain-owned repository ports (hexagonal architecture — audit S7).",
      tsImportSlot(barrel("ids")),
      refsTsSymbol(nonEmpty.flatMap((s) => s.members.reads).join("\n"), "Decimal")
        ? 'import type Decimal from "decimal.js";'
        : null,
      tsImportSlot(authModule("user-types")),
      tsImportSlot(barrel("value-objects")),
      "",
      ...nonEmpty.flatMap((s) => [
        `export interface ${repoPortName(s.aggName)} {`,
        ...members(s.members.reads),
        "}",
        "",
        "/** The repository as a handler's body holds it: it stores only a row a function of the",
        " *  gates module returned. */",
        `export interface ${handedRepoName(s.aggName)} extends ${repoPortName(s.aggName)} {`,
        ...members(s.members.writes),
        "}",
        "",
      ]),
    ).trimEnd() + "\n"
  );
}
