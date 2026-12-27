import { EmissionSink } from "../../util/emission-sink.js";
import { assertNoMarkers } from "../_imports/symbol.js";
import { assertNoSlots, finalizeTsModule } from "../_imports/ts.js";
import { respell, type Spelling } from "../_symbols/ts-locals.js";
import { isModelModule } from "./layout.js";
import { assertNoRawWriter } from "./raw-writers.js";
import { assertCallerFromWork } from "./request-caller.js";
import { assertAllowedImports } from "./restricted-imports.js";
import { assertTypedBodies } from "./typed-bodies.js";

type Resolve = (module: string, path: string | undefined) => string;

const VIRTUAL_IMPORT = /\bfrom "(~@[^"]*)"/;

function assertNoVirtualModules(path: string, content: string): void {
  const left = VIRTUAL_IMPORT.exec(content);
  if (left) throw new Error(`${path}: the module '${left[1]}' was not resolved`);
}

/**
 * The node backend's output map: the write-once `EmissionSink`, with every
 * TypeScript module finalized as it is written — its `ref()` markers spelled
 * and the imports they need derived (`src/generator/_imports/ts.ts`), its
 * reserved locals spelled as words (`src/generator/_symbols/ts-locals.ts`).  The
 * path a module is written under is the base of its project-relative
 * specifiers.  Readers that need the final text read it back with `get`.
 */
export class TsOutputMap extends EmissionSink {
  /** `resolve` names the layout's virtual modules (`~@ids`) for each file. */
  private readonly resolve: Resolve | undefined;
  private readonly spellings = new Map<string, Spelling>();

  constructor(label: string, resolve?: Resolve) {
    super(label);
    this.resolve = resolve;
  }

  private finalize(path: string, content: string): string {
    if (!/\.tsx?$/.test(path)) return content;
    const resolved = finalizeTsModule(content, {
      path,
      isModelModule,
      ...(this.resolve ? { resolve: this.resolve } : {}),
    });
    assertNoRawWriter(path, resolved);
    assertCallerFromWork(path, resolved);
    assertTypedBodies(path, resolved);
    const spelling = respell(resolved);
    this.spellings.set(path, spelling);
    const { text } = spelling;
    assertAllowedImports(path, text);
    return text;
  }

  override set(path: string, content: string): this {
    return super.set(path, this.finalize(path, content));
  }

  override replace(path: string, content: string): this {
    return super.replace(path, this.finalize(path, content));
  }

  /** How the module at `path` was spelled — a source map anchors an emitter's
   *  fragment in the text the emitter wrote. */
  spellingOf(path: string): Spelling {
    const spelling = this.spellings.get(path);
    if (!spelling) throw new Error(`${path}: no module was written there`);
    return spelling;
  }

  /** Fail closed: no emitted file may carry an unresolved marker, slot or
   *  virtual module. */
  assertFinal(): this {
    for (const [path, content] of this) {
      if (this.resolve && /\.tsx?$/.test(path)) assertNoVirtualModules(path, content);
      assertNoMarkers(path, content);
      assertNoSlots(path, content);
    }
    return this;
  }
}
