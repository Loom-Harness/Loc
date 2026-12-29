// ---------------------------------------------------------------------------
// Pack loader for the template-pack rendering layer.
//
// A pack is a manifest (`pack.json`) plus the .hbs templates the
// manifest's `emits` map names.  This file holds the browser-safe
// core: types, global helper registration, and `compilePack` which
// turns a manifest + source map into a ready-to-render `LoadedPack`.
//
// Filesystem-bound concerns (locating built-in packs under
// `<repo>/designs/<name>/`, reading template files) live in the
// sibling `loader-fs.ts` so this module stays free of `node:fs` /
// `node:path` and bundles cleanly in the playground (which feeds
// templates in via Vite's `import.meta.glob`).
//
// Loading is eager: every template named in the manifest is compiled
// up front.  A missing template is a generation-time error — no
// fallback chain — naming the missing key explicitly so pack authors
// can fix it.
// ---------------------------------------------------------------------------

import Handlebars from "handlebars";
import { diagMessage } from "../../diagnostics/messages.js";
import type { PackFormat } from "../../util/builtin-formats.js";
import { humanize, lowerFirst, plural, snake, upperFirst } from "../../util/naming.js";
import { chromeHelpers } from "./pack-chrome.js";
import { describePackDefects, isBuiltinFrozenPack, manifestDefects } from "./pack-defects.js";
import {
  headerLine,
  holdsReferences,
  referencedTemplate,
  writeHeader,
} from "./template-references.js";

/** Output format the pack's templates produce.  `tsx` is the v0
 *  React/Mantine/shadcn case (Handlebars over .hbs files yielding
 *  TSX); `heex` is the Phoenix LiveView case (Handlebars over
 *  .heex.hbs files yielding HEEx); `svelte` is the Svelte 5 /
 *  SvelteKit case (Handlebars over .hbs files yielding Svelte
 *  markup).  Drives two things:
 *    1. Which repo-root shared-source directories the loader pulls
 *       in (TSX packs get `vite/`+`api/`+`docker/`; svelte packs get
 *       `sveltekit/` only — `docker/` stays TSX-side because the
 *       dockerfiles' logical names would collide (see loader-fs.ts);
 *       vue packs get `vue/`+`api/`+`docker/`; HEEx packs get a
 *       future `phoenix/` and skip the TSX dirs).
 *    2. Documentation — pack authors and downstream tooling can
 *       discriminate without parsing template contents.
 *  Handlebars itself is content-agnostic, so the compilation path
 *  doesn't branch on `format`.  Defaults to `"tsx"` for backward
 *  compatibility with existing manifests that omit the field.
 *  The union itself lives in `src/util/builtin-formats.ts` (shared
 *  with the language-layer validator); re-exported here so generator
 *  consumers keep their import path. */
export type { PackFormat };

/** Manifest schema for `<pack>/pack.json`. */
export interface PackManifest {
  /** The per-subject whole sentences (`SENTENCE_CHROME` bases:
   *  `operationSucceeded`, `addItem`) this pack's templates read through the
   *  `{{{successMessage}}}` / `{{{addItemLabel}}}` tokens.  A catalog carries
   *  such a sentence only for a pack that declares its base here. */
  sentenceChrome?: string[];
  /** The pack's shell draws the crash panel (correlation id + reload), so its
   *  chrome joins the catalog. */
  crashPanel?: boolean;
  /** The JS expression the pack's form declarations leave the react-hook-form
   *  control under (`form.control` for a pack that keeps the `form` object;
   *  omitted means a destructured `control`).  Read by the inputs the
   *  generator renders itself rather than through a `field-input-*`
   *  template. */
  formControl?: string;
  /** What the pack's `field-input-datetime` control takes as its value:
   *  `"instant"` for an ISO instant, which the control shows in local time;
   *  omitted for the `YYYY-MM-DDTHH:mm` text of a bare `datetime-local` input. */
  datetimeInput?: "instant";
  /** Pack family name — informational, e.g. "mantine", "shadcn",
   *  "coreComponents".  Used in error messages; resolution is by
   *  directory layout, not by this field. */
  name: string;
  /** Pack version — **load-bearing.**
   *  Built-in packs ship at `designs/<family>/<vNN>/`; this field
   *  must equal the parent directory's `vNN` segment (e.g. `"v9"`
   *  for `designs/mantine/v9/pack.json`).  Loaders cross-check at
   *  load time and throw on mismatch — that catches copy-paste
   *  accidents (e.g. forking `designs/mantine/v9/` into
   *  `designs/mantine/v10/` without updating the manifest).  Custom
   *  packs not under the built-in tree may set any string; the
   *  cross-check only fires for paths under `designs/<family>/<vN>/`. */
  version: string;
  /** Stack identifier — names the cross-cutting framework baseline
   *  (React / react-router / zod / Vite / TS versions) the pack
   *  ships against (`"v3"` = the React 19 + Router 7 + zod 4 family;
   *  `"vue1"` / `"sv1"` / `"ng1"` for the other static-bundle frameworks).  The loader resolves to `<repo>/stacks/<id>/`
   *  and registers every `.hbs` it finds there as a Handlebars
   *  partial, so pack templates can pull in cross-cutting
   *  fragments via `{{> stack-package-deps}}` and friends.  Omit
   *  the field for packs outside the TSX-stack world (e.g.
   *  coreComponents runs on Elixir / Phoenix and ignores this axis). */
  stack?: string;
  /** Output format — `"tsx"` (default) or `"heex"`.  See `PackFormat`. */
  format?: PackFormat;
  /** Logical template name → filename relative to the pack directory.
   *  Example: { "page-list": "page-list.hbs", "cell-id-link":
   *  "cell-id-link.hbs", ... }.  Names that the generator looks up
   *  but the manifest does not list yield a generation error. */
  emits: Record<string, string>;
  /** Optional pack-specific project-shell files: logical template
   *  name → output path inside the generated project.  Lets a pack
   *  declare extra shell files (Tailwind config, globals.css, lib
   *  utilities, etc.) without the generator hardcoding the mapping.
   *  Each key must also appear in `emits`.  Renders with empty
   *  context, like the rest of the project shell.  Built-in
   *  Mantine pack ships none; shadcn ships
   *  `tailwind-config`/`postcss-config`/`globals-css`/`lib-utils`. */
  shellFiles?: Record<string, string>;
  /** Optional glob-style shell-file mapping: template-name pattern
   *  → output-path template, where each `*` in the pattern captures
   *  one segment that `{1}`/`{2}`/... in the output template
   *  reference.  Lets packs ship a variable-length library of
   *  components without listing each by hand.  shadcn uses this
   *  for `components-ui-*` → `src/components/ui/{1}.tsx`; Mantine
   *  ships none. */
  shellGlobs?: Record<string, string>;
  /** Optional lookup-table helpers.  Each entry registers a
   *  Handlebars helper named after the key whose body is
   *  `(input) => table[input] ?? input` — unknown keys fall
   *  through verbatim so missing entries surface at TS-compile
   *  time rather than being silently dropped.  shadcn ships
   *  `lucide` (tabler-icon-name → lucide-icon-name remap); a
   *  heroicons-flavoured pack would ship its own `heroicons`
   *  helper here. */
  helpers?: Record<string, Record<string, string>>;
  /** Optional per-template import declarations.  When the body-
   *  walker dispatches a stdlib primitive (`primitive-stack`,
   *  `primitive-heading`, …) through the pack, it pulls the
   *  template's required imports from this map and merges them
   *  into the page's import block.  Without this declaration,
   *  packs would have to repeat themselves in TS code AND in
   *  templates; with it, every import lives next to the JSX
   *  that needs it.
   *
   *  Example (mantine):
   *    "imports": {
   *      "primitive-stack":   [{ "from": "@mantine/core", "named": ["Stack"] }],
   *      "primitive-heading": [{ "from": "@mantine/core", "named": ["Title"] }]
   *    }
   *
   *  Imports are deduped per page across primitives that share a
   *  source module.  Default imports aren't supported in v0
   *  because no built-in primitive needs them. */
  imports?: Record<string, ImportSpec[]>;
  /** Optional pack-DECLARED chrome: `role → English`.  The user-visible
   *  strings this pack bakes into its own templates ("Remove", "Choose file",
   *  "This operation has no parameters.") — the ones the IR-walking
   *  content-hash extraction pass can never see, because they exist only in a
   *  `.hbs`.  Templates spell them through the `{{{chrome …}}}` /
   *  `{{{chromeAttr …}}}` / `{{{chromeValue …}}}` / `{{{chromeImport …}}}`
   *  helpers; each entry becomes a `pack.<family>.<role>.<hash>` catalog key.
   *  See `pack-chrome.ts` for the key shape, the validation rules and why this
   *  is a declaration rather than a scrape of the templates. */
  chrome?: Record<string, string>;
  /** Opt-in: this pack's `form-op-module` + `primitive-modal` templates
   *  thread the loaded record into the operation-form component, so a
   *  `this.<field>` parameter default (`reschedule(to: datetime = this.eta)`)
   *  can seed `defaultValues` as `record.<field>`.  Only packs that actually
   *  accept + pass the `record` prop set this — absent, a `this.*` op-param
   *  default falls back to the type-zero seed (the JSX-family op-form is a
   *  record-less module component by default). */
  seedsOpFormRecord?: boolean;
  /** Opt-in, Vue packs over a globally-registrable component library: each
   *  emitted `.vue` file imports the library components its own template
   *  renders (tags starting `tagPrefix`, imported by PascalCase name from
   *  `from`), so the pack's plugin setup registers none and every page's
   *  components ride its lazy route chunk.  See `vue/component-imports.ts`. */
  componentImports?: { tagPrefix: string; from: string };
}

/** A single named-import declaration: `import { ...named } from "<from>"`. */
export interface ImportSpec {
  from: string;
  named: string[];
}

/** Compiled, ready-to-render template plus the source path it came
 *  from — kept for error messages. */
interface CompiledTemplate {
  fn: Handlebars.TemplateDelegate;
  filePath: string;
}

/** A pack loaded into memory: manifest + every template compiled and
 *  indexed by its logical name. */
export interface LoadedPack {
  manifest: PackManifest;
  /** The templates name what they import by reference
   *  (`template-references.ts`): a built-in React pack the freeze does not hold.
   *  Any other pack's page imports the names its templates declare. */
  references?: boolean;
  /** Path or identifier the pack was loaded from (informational). */
  rootDir: string;
  /** Logical template name → compiled template. */
  templates: Map<string, CompiledTemplate>;
  /** Render a logical template against the given context.  Throws
   *  with a clear message if the name isn't in the manifest. */
  render(name: string, context: unknown): string;
  /** Turn pack-DECLARED chrome (`pack.json`'s `chrome` map) into translated
   *  `t()` / `pgettext()` bindings for the rest of this generation.
   *
   *  Off by default, which is what makes an i18n-OFF app byte-identical BY
   *  CONSTRUCTION: the helpers return the literal bytes the template spells
   *  inline until a frontend opts in, and a frontend opts in only for a
   *  UI that is ALREADY i18n-enabled by its authored strings (the same gate
   *  `APP_SHELL_CHROME` / `FORM_CHROME` use).  Pack chrome therefore never
   *  flips the translation runtime on for a string-less app.
   *
   *  Safe to mutate: `loadPack` re-reads and re-compiles per call, so one
   *  deployable's setting cannot leak into another's. */
  setChromeI18n(enabled: boolean): void;
}

/** A Handlebars environment — the isolation unit.  `Handlebars.create()`
 *  returns a fresh registry of helpers and partials sharing the same compiler,
 *  so two packs can register the same logical name without either seeing the
 *  other's. */
type HbsEnv = ReturnType<typeof Handlebars.create>;

/** True when `expr` is EXACTLY a canonical JSON string literal — i.e. it
 *  round-trips through `JSON.parse`/`JSON.stringify` unchanged.
 *
 *  `Image`/`Avatar`'s `src:`/`alt:` values reach the Vue/Angular templates
 *  as plain rendered-JS-expression text (`src/generator/_walker/primitives
 *  /text.ts`'s `attrArgValue`): a LITERAL argument is always produced by
 *  `JSON.stringify` (`navArgValue`'s literal branch), and a DYNAMIC one is
 *  arbitrary rendered JS (`emitExpr`) — a member access, a concatenation, a
 *  call.  The two shapes are distinguished here, by content, rather than by
 *  a flag the template layer doesn't receive: a dynamic expression can only
 *  pass this round-trip if it is, character for character, ALSO a bare
 *  quoted string — in which case treating it as a literal is still CORRECT
 *  (both shapes evaluate to the identical value), so there is no unsafe
 *  case, only an occasionally-cosmetic one. */
function isJsonStringLiteral(expr: string): boolean {
  if (!expr.startsWith('"') || !expr.endsWith('"')) return false;
  try {
    const parsed: unknown = JSON.parse(expr);
    return typeof parsed === "string" && JSON.stringify(parsed) === expr;
  } catch {
    return false;
  }
}

/** Quote a JS expression for splicing into an HTML attribute value, picking
 *  the delimiter the expression itself doesn't use — mirrors `quoteAttrExpr`
 *  in `src/generator/vue/walker/vue-target.ts` (and the inline equivalent in
 *  `src/generator/angular/walker/angular-target.ts`) for `renderAttrBinding`:
 *  an expression carrying BOTH quote kinds is entity-escaped (`"`→`&quot;`)
 *  under a double-quote delimiter, never rejected — Vue and Angular both
 *  decode HTML entities in an attribute value before compiling the bound
 *  expression, so the entity round-trips to a literal `"` in the expression. */
function quoteJsExprForAttr(expr: string): string {
  const hasDouble = expr.includes('"');
  const hasSingle = expr.includes("'");
  if (!hasDouble) return `"${expr}"`;
  if (!hasSingle) return `'${expr}'`;
  return `"${expr.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`;
}

/** Render a `src`/`alt`-shaped attribute for Vue (`:name="…"`) or Angular
 *  (`[name]="…"`) — the markup-attribute half of M-T1.26's vue/angular
 *  residue (see `https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/new-plan/waves/handoffs/wave-1-python-macros.md`): a
 *  LITERAL value renders exactly as every pack has always emitted it (the
 *  plain, unbound attribute — byte-identical), and a DYNAMIC value binds
 *  properly instead of splicing raw JS text into a plain attribute, which
 *  either silently drops the binding (Vue) or produces a broken/no-op
 *  attribute (Angular). Returns the fragment WITH a leading space (or
 *  nothing when `value` is absent), the same calling convention as
 *  `navAttrFragment`'s `{{{navAttr "to"}}}`. */
function bindableAttrFragment(
  kind: "vue" | "angular",
  name: unknown,
  value: unknown,
): Handlebars.SafeString {
  const attrName = String(name);
  const expr = String(value);
  if (isJsonStringLiteral(expr)) return new Handlebars.SafeString(` ${attrName}=${expr}`);
  const quoted = quoteJsExprForAttr(expr);
  const bound = kind === "vue" ? `:${attrName}=${quoted}` : `[${attrName}]=${quoted}`;
  return new Handlebars.SafeString(` ${bound}`);
}

/** Register IR-semantic helpers on ONE pack environment — naming utilities +
 *  a `lookup`-by-default-key helper.  Helpers are NOT pack-overridable:
 *  they're invariants of the IR contract, not theme decisions (a pack can't
 *  redefine "humanize" to mean something different and still consume the same
 *  VMs), which is why every environment gets the identical set. */
function registerCoreHelpers(Handlebars: HbsEnv): void {
  Handlebars.registerHelper("humanize", (s: unknown) => humanize(String(s)));
  Handlebars.registerHelper("camel", (s: unknown) => lowerFirst(String(s)));
  Handlebars.registerHelper("pascal", (s: unknown) => upperFirst(String(s)));
  Handlebars.registerHelper("plural", (s: unknown) => plural(String(s)));
  Handlebars.registerHelper("snake", (s: unknown) => snake(String(s)));
  // Strict equality helper — Handlebars's built-in {{#if}} can't
  // compare values, so we expose a tiny shim for the common case.
  Handlebars.registerHelper("eq", function (this: unknown, a: unknown, b: unknown) {
    return a === b;
  });
  // JSX-brace helper: wraps a JS expression in `{}` for embedding
  // into JSX.  Templates that would otherwise need `{ {{{expr}}} }`
  // (with parser-pleasing inner spaces) write `{{expr expr}}` and
  // get tight output.  SafeString skips HTML escape so JS operators
  // (`<`, `>`, `&&`, etc.) round-trip verbatim.
  Handlebars.registerHelper("expr", (s: unknown) => new Handlebars.SafeString(`{${String(s)}}`));
  // JSON-stringify helper: emits a properly-quoted string literal
  // for embedding in generated TS source.  Used for theme tokens
  // (`fontFamily: {{json fontFamily}}` → `fontFamily: "Inter, …"`)
  // where the inner string contains characters (`"`, `\`) that
  // would otherwise need manual escaping.
  Handlebars.registerHelper("json", (v: unknown) => new Handlebars.SafeString(JSON.stringify(v)));
  // Array-join helper: turns ["a","b","c"] + sep ", " into "a, b, c".
  // Used for inline-import lists (`{{join tablerIcons ", "}}`).
  Handlebars.registerHelper("join", function (this: unknown, arr: unknown, sep: unknown) {
    if (!Array.isArray(arr)) return "";
    const s = typeof sep === "string" ? sep : ", ";
    return new Handlebars.SafeString(arr.join(s));
  });
  // String concatenation — enables dynamic partial dispatch via
  // `{{> (concat "cell-" kind)}}` in page-list/part-table
  // templates.  Last arg is Handlebars' options object — drop it.
  Handlebars.registerHelper("concat", function (this: unknown, ...args: unknown[]) {
    return args.slice(0, -1).map(String).join("");
  });
  // Range helper — `{{#each (range n)}}…{{/each}}` repeats a block n
  // times at compile time, yielding [0, 1, …, n-1].  Lets a template
  // unroll a count into static markup (e.g. Angular's multi-skeleton,
  // which has no runtime `v-for` analogue — the count is known when
  // the page is generated).  Non-numeric / negative inputs yield [].
  Handlebars.registerHelper("range", (n: unknown) => {
    const count = typeof n === "number" ? n : Number(n);
    if (!Number.isFinite(count) || count <= 0) return [];
    return Array.from({ length: Math.floor(count) }, (_, i) => i);
  });
  // `Image`/`Avatar` `src:`/`alt:` binding for Vue/Angular (M-T1.26) — see
  // `bindableAttrFragment` above.  `{{{vueAttr "src" src}}}` /
  // `{{{ngAttr "src" src}}}` replace the templates' hardcoded ` src={{{src}}}`
  // so a computed value binds instead of being spliced as a plain attribute.
  Handlebars.registerHelper("vueAttr", (name: unknown, value: unknown) =>
    bindableAttrFragment("vue", name, value),
  );
  Handlebars.registerHelper("ngAttr", (name: unknown, value: unknown) =>
    bindableAttrFragment("angular", name, value),
  );
}

/** Register pack-declared lookup-table helpers.  Each entry in the
 *  manifest's `helpers` map is exposed as a Handlebars helper that
 *  takes a key and returns `table[key]`, else the table's `"*"` entry,
 *  else the key itself — the unknown-key
 *  fall-through preserves the verb so missing entries surface as
 *  import-resolve errors at TS-compile time rather than being
 *  silently dropped.
 *
 *  Registered on THIS PACK's own Handlebars environment, so two packs
 *  declaring the same helper name with different tables cannot clobber each
 *  other — a `react + vue + svelte + angular` system loads four packs in one
 *  process, and the "one pack per generation" assumption that made global
 *  registration safe has not held since the second frontend shipped.
 *  shadcn's `lucide` helper (tabler→lucide name remap) is the only built-in
 *  user today. */
function registerPackHelpers(Handlebars: HbsEnv, manifest: PackManifest): void {
  for (const [name, table] of Object.entries(manifest.helpers ?? {})) {
    Handlebars.registerHelper(name, (key: unknown) => {
      const k = String(key);
      return table[k] ?? table["*"] ?? k;
    });
  }
}

/** Compile a pack from its manifest plus a `name → source` map of
 *  template contents.  Pure: no I/O.  `rootDir` is informational
 *  (used in error messages and the returned `LoadedPack.rootDir`).
 *  `pathFor(fileName)` produces the value stamped into each
 *  compiled template's `filePath` — caller picks whether that's a
 *  real disk path (Node loader) or a synthetic `<pack>/<file>`
 *  identifier (browser loader). */
export function compilePack(
  rootDir: string,
  manifest: PackManifest,
  sources: Record<string, string>,
  pathFor: (fileName: string) => string,
  /** Cross-pack templates that compose primitives via partials and
   *  apply to every loaded pack — sourced from `<repo>/{vite,api,docker}/*.hbs`
   *  in the Node loader, an `import.meta.glob` of the same in the
   *  browser loader.  Registered as Handlebars partials BEFORE pack
   *  templates so a pack can override a shared template by emitting
   *  one with the same logical name.  Empty when no shared
   *  directory exists; backward-compatible with packs that haven't
   *  opted in.
   *
   *  Pack authors writing only primitives benefit: the shared
   *  high-level templates (page-list, page-detail, op-button, …)
   *  invoke `{{> primitive-button}}`/`{{> primitive-card}}` etc.
   *  and pick up whatever the loaded pack provides. */
  sharedSources: Record<string, string> = {},
  /** Compile-time options.  Test fixtures that probe a single
   *  manifest feature (helpers, shellFiles, …) opt out of the
   *  required-primitives gate so they don't have to ship the full
   *  40+ primitive set just to assert one manifest field parses. */
  options: {
    validateRequired?: boolean;
    /** The pack is one the toolchain ships, not a user's directory. */
    builtin?: boolean;
  } = {},
): LoadedPack {
  // One environment per pack: helpers and partials registered below are
  // visible ONLY to this pack's templates.  Registering into the module-global
  // `Handlebars` was safe only while a generation loaded exactly one pack —
  // a multi-framework system loads four, and their identically-named partials
  // (`primitive-button`, `app-shell`, …) overwrote each other in load order,
  // an invariant nothing enforced (G2667-D8).
  const env = Handlebars.create();
  registerCoreHelpers(env);
  registerPackHelpers(env, manifest);
  // Every way the manifest + sources can make the pack unrenderable, decided
  // up front from the one defect list phase ⑦ also reads (`pack-defects.ts`).
  // A pack that reaches here through a validated model has none; a programmatic
  // caller that skipped validation gets the same coded message.
  const defects = manifestDefects(manifest, sources, sharedSources, {
    ...options,
    scanTemplates: false,
  });
  if (defects.length > 0) {
    throw new Error(
      diagMessage("loom.design-pack-invalid#load", {
        pack: rootDir,
        defects: describePackDefects(defects),
      }),
    );
  }
  // Register shared partials FIRST so a pack template with the same
  // logical name overrides them on the next pass below.  Shared
  // templates compose pack primitives via `{{> primitive-X}}` — the
  // partial dispatch picks up whichever pack is currently loaded,
  // so the same shared file produces Mantine output under one pack
  // and shadcn output under another.
  for (const [name, source] of Object.entries(sharedSources)) {
    env.registerPartial(name, source);
  }

  const references =
    options.builtin === true &&
    (manifest.format ?? "tsx") === "tsx" &&
    !isBuiltinFrozenPack(manifest.name);
  const templates = new Map<string, CompiledTemplate>();
  for (const [logicalName, fileName] of Object.entries(manifest.emits)) {
    // Present for every emits key: `manifestDefects` reports a missing one.
    const source = sources[logicalName] ?? "";
    // strict: true => template throws on missing fields rather than
    // silently rendering them as empty.  Forces preparer + template
    // to stay in sync; missing fields surface immediately during
    // tests instead of leaking blanks into generated output.
    const fn = env.compile(
      references && holdsReferences(logicalName)
        ? referencedTemplate(source, manifest.imports?.[logicalName] ?? [])
        : source,
      { strict: true, noEscape: false },
    );
    templates.set(logicalName, { fn, filePath: pathFor(fileName) });
    // Register every template as a Handlebars partial under its
    // logical name.  This lets higher-level templates compose
    // primitives via `{{> primitive-button label=... }}` instead
    // of duplicating the design-system-specific JSX in every
    // place a button (or input, card, …) is needed.  Pack authors
    // become the single source of truth for "how does my design
    // system render X" — every other template invokes the
    // primitive partial.
    //
    // Caveat: imports declared in `pack.json` for a primitive
    // currently flow up only when the walker calls
    // `renderPrimitive` directly (see `body-walker.ts`); a future
    // step may extend the loader to track partial-use for
    // automatic import propagation.  For now, full-file templates
    // (page-list.hbs, page-detail.hbs, …) keep their explicit
    // import header and we use partials only where the parent
    // already imports the relevant components.
    env.registerPartial(logicalName, source);
  }
  // Shared templates the pack hasn't overridden also become
  // renderable via `pack.render(name, ctx)` — orchestration code
  // can pick a shared template (page-list, op-button, …) by name
  // without checking which pack ships the override and which
  // inherits the shared default.  Pack-specific templates above
  // already won the templates.set race when names collide.
  for (const [name, source] of Object.entries(sharedSources)) {
    if (templates.has(name)) continue;
    const fn = env.compile(source, {
      strict: true,
      noEscape: false,
    });
    templates.set(name, { fn, filePath: `<shared>/${name}.hbs` });
  }

  // The required-primitives gate and the chrome-declaration checks ran above,
  // in `manifestDefects`: eager, so a pack missing `primitive-modal` fails at
  // load naming the template, not at the first render deep in the walker.
  // Helpers are bound per i18n state and injected into EVERY render below.
  // Passing them as run-time helpers (rather than registering globally, as
  // `registerPackHelpers` must for its manifest tables) keeps them scoped to
  // this pack — and Handlebars threads run-time helpers through partials, so a
  // primitive reached via `{{> primitive-button}}` sees the same bindings.
  const helpersFor = (i18n: boolean) => ({
    file: chromeHelpers(manifest, i18n),
    fragment: chromeHelpers(manifest, i18n, true),
  });
  let helpers = helpersFor(false);

  const render = (name: string, context: unknown): string => {
    const t = templates.get(name);
    if (!t) {
      throw new Error(
        `loader: pack ${manifest.name}: no template registered for "${name}".  Add it to pack.json's emits map (or place a shared default under one of vite/, api/, docker/) and create the .hbs file.`,
      );
    }
    const importFrom = (from: unknown) =>
      new Handlebars.SafeString(
        headerLine(name, manifest.imports?.[name] ?? [], String(from), references),
      );
    const chrome = holdsReferences(name) ? helpers.fragment : helpers.file;
    return writeHeader(t.fn(context, { helpers: { ...chrome, importFrom } }));
  };
  return {
    manifest,
    references,
    rootDir,
    templates,
    render,
    setChromeI18n(enabled: boolean) {
      helpers = helpersFor(enabled);
    },
  };
}
