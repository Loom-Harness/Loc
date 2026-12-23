import { EmissionSink } from "../../util/emission-sink.js";
import { assertNoMarkers } from "../_imports/symbol.js";
import { assertNoSlots, finalizeTsModule } from "../_imports/ts.js";
import { isGatesFile, isSerializerFile, isStoreFile, NODE_MODULES } from "./layout.js";
import { isTableModule, mayNameTables } from "./store-imports.js";

/** Names only one kind of module may import.  Read off the finalized text, so a
 *  hand-written import line counts as a derived one does. */
interface RestrictedImport {
  /** The project path (no extension) of the module that declares the names. */
  readonly module: (projectPath: string) => boolean;
  readonly names: readonly string[] | "*";
  /** `import type` is let through. */
  readonly typesFree?: true;
  readonly allowed: (importerPath: string) => boolean;
  readonly why: string;
}

const RESTRICTED: readonly RestrictedImport[] = [
  {
    // The kit's marks say "a serializer made this value for its caller": a route
    // that could write `wire(domainObject)` would answer it unmasked.
    module: (p) => `~/${p}` === NODE_MODULES.wire,
    names: ["wire", "snapshot"],
    allowed: isSerializerFile,
    why: "only a serializer module (`*.wire.ts`, `record-wires.ts`) marks a value as serialized",
  },
  {
    module: (p) => `~/${p}` === NODE_MODULES.store,
    names: ["sqlOf"],
    allowed: isStoreFile,
    why: "only a store module (`*.store.ts`, `*.repository.ts`) opens the database handle",
  },
  {
    // Marks a row as busy until its act settles; `save` refuses it until then.
    module: (p) => `~/${p}` === NODE_MODULES.gate,
    names: ["gatedAsync"],
    allowed: isGatesFile,
    why: "only a gates module (`*.gates.ts`) acts on an aggregate's row",
  },
  {
    module: isTableModule,
    names: "*",
    typesFree: true,
    allowed: mayNameTables,
    why: "only a store module (`*.store.ts`, `*.repository.ts`) names a table",
  },
];

/** Every way a module reaches another by a relative specifier: `import … from`,
 *  `export … from`, and an inline `import("…")`. */
const REACHES = /(?:^(?:import|export)\s([^;"]*?)\sfrom\s|\bimport\()"(\.[^"]+)"/gm;

/** The project path the relative `specifier` names, read from the file `from`. */
function projectPath(from: string, specifier: string): string {
  const parts = from.split("/").slice(0, -1);
  for (const step of specifier.split("/")) {
    if (step === "..") parts.pop();
    else if (step !== ".") parts.push(step);
  }
  return parts.join("/");
}

function assertAllowedImports(path: string, text: string): void {
  for (const [, clause, specifier] of text.matchAll(REACHES)) {
    const target = projectPath(path, specifier!);
    // A namespace, `export *` or inline import reaches every name.
    const named = /\{([^}]*)\}/.exec(clause ?? "")?.[1];
    const all = named?.split(",").map((n) => n.trim());
    for (const rule of RESTRICTED) {
      if (!rule.module(target) || rule.allowed(path)) continue;
      if (rule.typesFree && /^type\s/.test(clause ?? "")) continue;
      const names = all
        ?.filter((n) => n !== "" && !(rule.typesFree && /^type\s/.test(n)))
        .map((n) => n.replace(/^type\s+/, "").split(/\s+as\s+/)[0]!);
      const hit = names ? names.find((n) => rule.names === "*" || rule.names.includes(n)) : "*";
      if (hit !== undefined)
        throw new Error(`internal: ${path} imports '${hit}' from '${target}': ${rule.why}`);
    }
  }
}

type Resolve = (module: string, path: string | undefined) => string;

/**
 * The node backend's output map: the write-once `EmissionSink`, with every
 * TypeScript module finalized as it is written — its `ref()` markers spelled
 * and the imports they need derived (`src/generator/_imports/ts.ts`).  The
 * path a module is written under is the base of its project-relative
 * specifiers.  Readers that need the final text read it back with `get`.
 */
export class TsOutputMap extends EmissionSink {
  /** `resolve` names the layout's virtual modules (`~@ids`) for each file. */
  private readonly resolve: Resolve | undefined;

  constructor(label: string, resolve?: Resolve) {
    super(label);
    this.resolve = resolve;
  }

  private finalize(path: string, content: string): string {
    if (!/\.tsx?$/.test(path)) return content;
    const text = finalizeTsModule(content, {
      path,
      ...(this.resolve ? { resolve: this.resolve } : {}),
    });
    assertAllowedImports(path, text);
    return text;
  }

  override set(path: string, content: string): this {
    return super.set(path, this.finalize(path, content));
  }

  override replace(path: string, content: string): this {
    return super.replace(path, this.finalize(path, content));
  }

  /** Fail closed: no emitted file may carry an unresolved marker or slot. */
  assertFinal(): this {
    for (const [path, content] of this) {
      assertNoMarkers(path, content);
      assertNoSlots(path, content);
    }
    return this;
  }
}
