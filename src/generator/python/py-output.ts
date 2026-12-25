import { EmissionSink } from "../../util/emission-sink.js";
import { mapStubContent } from "../../util/hatch.js";
import { finalizePyModule, mergePyModules } from "../_imports/python.js";
import { assertNoMarkers, resolveMarkers } from "../_imports/symbol.js";
import { respellPy } from "../_symbols/py-locals.js";
import type { Spelling } from "../_symbols/ts-locals.js";
import { FIXED_MODULES, type PyLayout, resolveVirtualModules } from "./layout.js";

interface MergedModule {
  readonly docstring: string;
  readonly parts: { readonly rank: number; readonly text: string }[];
}

/**
 * The python backend's output map: the write-once `EmissionSink` (a second
 * write of different content to one path fails generation), with every `.py`
 * module finalized as it is written — the layout's virtual modules named for
 * this deployable, its `ref()` markers spelled and its import block derived
 * from the symbols it references, in canonical order (M-T9.84,
 * `src/generator/_imports/python.ts`), and the locals the emitters invented
 * spelled (`src/generator/_symbols/py-locals.ts`).  A deliberate `replace` (post-processing
 * an emitted module) is finalized the same way.  Readers that need the final
 * text of a module (the source-map recorder) read it back with `get`.
 *
 * A module several emitters contribute to (a context's `domain.py`) is
 * assembled from parts with `addPart` and written by `seal`.
 */
export class PyOutputMap extends EmissionSink {
  /** Every python module some emitted module's markers referenced — the
   *  recorded use a helper module (`app/kernel/money.py`) is emitted on. */
  private readonly referenced = new Set<string>();
  private readonly merged = new Map<string, MergedModule>();
  private readonly spellings = new Map<string, Spelling>();

  constructor(
    label = "generator/python/index",
    private readonly layout?: PyLayout,
  ) {
    super(label);
  }

  override set(path: string, content: string): this {
    return super.set(path, this.finalize(path, content));
  }

  override replace(path: string, content: string): this {
    return super.replace(path, this.finalize(path, content));
  }

  /** Contribute `text` (a module text: docstring, import region, body) to the
   *  merged module at `path`; parts assemble in `rank` order, then in the order
   *  they were added. */
  addPart(path: string, docstring: string, text: string, rank = 0): void {
    const m = this.merged.get(path) ?? { docstring, parts: [] };
    m.parts.push({ rank, text });
    this.merged.set(path, m);
  }

  /** True when `addPart` has contributed to `path`. */
  hasParts(path: string): boolean {
    return this.merged.has(path);
  }

  /** Write every merged module.  Called once, after every emitter ran. */
  seal(): this {
    for (const [path, m] of this.merged) {
      const parts = m.parts
        .map((p, i) => ({ ...p, i }))
        .sort((a, b) => a.rank - b.rank || a.i - b.i)
        .map((p) => p.text);
      this.set(path, mergePyModules(m.docstring, parts));
    }
    this.merged.clear();
    return this;
  }

  /** True when a module written so far referenced `module` through a marker. */
  references(module: string): boolean {
    return this.referenced.has(module);
  }

  private finalize(path: string, content: string): string {
    if (!path.endsWith(".py")) return content;
    const layout = this.layout;
    const resolve = layout
      ? (t: string) => resolveVirtualModules(t, (m) => layout.resolve(m, path))
      : undefined;
    const isFixedModule = layout
      ? (m: string) => FIXED_MODULES.has(m) || layout.isModelsModule(m)
      : undefined;
    return mapStubContent(content, (text) => {
      const named = resolve ? resolve(text) : text;
      for (const sym of resolveMarkers(named).used) this.referenced.add(sym.module);
      const spelling = respellPy(
        finalizePyModule(named, {
          path,
          ...(isFixedModule ? { isFixedModule } : {}),
        }),
      );
      this.spellings.set(path, spelling);
      return spelling.text;
    });
  }

  /** How the module at `path` was spelled — a source map anchors an emitter's
   *  fragment in the text the emitter wrote. */
  spellingOf(path: string): Spelling {
    const spelling = this.spellings.get(path);
    if (!spelling) throw new Error(`${path}: no module was written there`);
    return spelling;
  }

  /** Fail closed: no emitted file may carry an unresolved import marker. */
  assertFinal(): this {
    if (this.merged.size > 0) {
      throw new Error(
        `python output: merged modules not sealed: ${[...this.merged.keys()].join(", ")}`,
      );
    }
    for (const [path, content] of this) assertNoMarkers(path, content);
    return this;
  }
}
