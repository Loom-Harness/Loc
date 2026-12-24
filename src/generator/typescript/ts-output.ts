import { EmissionSink } from "../../util/emission-sink.js";
import { assertNoMarkers } from "../_imports/symbol.js";
import { assertNoSlots, finalizeTsModule } from "../_imports/ts.js";
import { isModelModule } from "./layout.js";
import { assertAllowedImports } from "./restricted-imports.js";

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
      isModelModule,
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
