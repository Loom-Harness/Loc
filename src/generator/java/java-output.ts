import { EmissionSink } from "../../util/emission-sink.js";
import { finalizeJavaUnit, indexJavaProject } from "../_imports/java.js";
import { assertNoMarkers } from "../_imports/symbol.js";
import { javaMemberNames, spellJavaNames } from "../_symbols/java-names.js";
import type { Spelling } from "../_symbols/ts-locals.js";

/**
 * The Java backend's output map: the write-once `EmissionSink` (a second
 * write of different content to one path fails generation).  Every `.java`
 * compilation unit is finalized once the whole project is written — its
 * `ref()` markers spelled and its import block derived from the types it
 * references, in canonical order (`src/generator/_imports/java.ts`), and the
 * names its emitter invented spelled as words (`_symbols/java-names.ts`).  The
 * finalizer needs the project's type index (which package declares each
 * domain type), so it runs over the finished tree, not per write; readers that
 * need the final text (the source-map recorder) read it after `finalizeUnits`.
 */
export class JavaOutputMap extends EmissionSink {
  private finalized = false;
  private readonly variables = new Map<string, Readonly<Record<string, string>>>();
  private readonly spellings = new Map<string, Spelling>();

  /** `authored` holds the names the model declares: a member an emitter
   *  invents takes none of them. */
  constructor(
    label = "generator/java/index",
    private readonly authored: ReadonlySet<string> = new Set(),
  ) {
    super(label);
  }

  /** The words the unit at `path` has for variables every unit of its kind
   *  spells alike: `{ aggregate: "order" }` in the repository of `Order`. */
  nameVariables(path: string, words: Readonly<Record<string, string>>): void {
    this.variables.set(path, words);
  }

  /** How the unit at `path` was spelled: a source map anchors an emitter's
   *  fragment in the text the emitter wrote. */
  spellingOf(path: string): Spelling {
    const spelling = this.spellings.get(path);
    if (!spelling) throw new Error(`${path}: no Java unit was finalized there`);
    return spelling;
  }

  override set(path: string, content: string): this {
    this.assertOpen(path);
    return super.set(path, content);
  }

  override replace(path: string, content: string): this {
    this.assertOpen(path);
    return super.replace(path, content);
  }

  /** Finalize every `.java` unit against the project's type index.  Runs
   *  once; the map takes no further writes. */
  finalizeUnits(): this {
    if (this.finalized) return this;
    const index = indexJavaProject(this);
    const units = new Map<string, string>();
    for (const [path, content] of this) {
      if (path.endsWith(".java")) units.set(path, finalizeJavaUnit(content, { path, index }));
    }
    const members = javaMemberNames(units.values(), this.authored);
    for (const [path, text] of units) {
      const spelling = spellJavaNames(text, {
        members,
        authored: this.authored,
        variables: this.variables.get(path),
      });
      this.spellings.set(path, spelling);
      Map.prototype.set.call(this, path, spelling.text);
    }
    this.finalized = true;
    return this;
  }

  /** Finalize, then fail closed: no emitted file may carry an unresolved
   *  import marker. */
  assertFinal(): this {
    this.finalizeUnits();
    for (const [path, content] of this) assertNoMarkers(path, content);
    return this;
  }

  private assertOpen(path: string): void {
    if (this.finalized && path.endsWith(".java")) {
      throw new Error(`${path}: written after the Java units were finalized`);
    }
  }
}
