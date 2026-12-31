// The unfold contract: writing a macro out changes no meaning.
//
// Every macro of a chosen model is unfolded on its own (one level), and then all
// of them, one after the other, until none is left.  Each result must parse,
// validate and generate the tree the model generated before, byte for byte except
// for the reasons listed in `EXPECTED` and `sameContent`.
//
// The models are picked, not listed: `coveringModels` takes the smallest shipped
// models and corpus fixtures that together hold every macro shape in use, so a new
// shape is covered by the model that brings it.  `LOOM_UNFOLD_ALL=<k>/<n>` runs
// every macro of shard k of n of all of them instead.  `test/macro/unfold-same-meaning-<k>`
// hold the shards of the cover.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { TextDocument } from "vscode-languageserver-textdocument";
import { withParsed } from "../../src/api/symbol-resolver.js";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel, mergeLoomModels } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { isMacroCall } from "../../src/language/generated/ast.js";
import { unfoldMacro, unfoldPageMacro } from "../../src/language/lsp/unfold-macro.js";
import { PAGE_MACROS, pageMacroSites } from "../../src/language/page-macro-sites.js";
import { withSharedDocument } from "../../src/language/shared-services.js";
import { builtinCapabilities } from "../../src/macros/prelude.js";
import { shippedMacros } from "../../src/macros/stdlib/index.js";
import { NAME_BOUND_CAPABILITIES } from "../../src/util/name-bound-capabilities.js";
import { dddSourceOf, trackedDddFiles } from "./ddd-corpus.js";
import { generateSystemFiles } from "./generate.js";

/** The macros `unfold` does not offer.  An api's covering routes are derived from
 *  the `routes(of: …)` it says, so its routes cannot be written out one for one. */
const NOT_OFFERED: Readonly<Record<string, string>> = {
  routes: "api",
  pagedRoute: "api",
  getRoute: "api",
  disclosuresRoute: "api",
  tenantMembership: "applied by `tenancy using`",
  partnership: "applied by `tenancy using`",
};

/** The calls unfold refuses for what they say, by the reason it gives. */
const REFUSALS = [
  /names its tenancy, and the 'is tenantOwned' it writes cannot/,
  /An 'ignoring \w+' in this file names the capability/,
];

const HOST_KIND: Readonly<Record<string, string>> = {
  Aggregate: "aggregate",
  Api: "api",
  BoundedContext: "context",
  Ui: "ui",
};
/** The capabilities unfold writes out: the built-in ones no code knows by name. */
const CAPABILITIES = [...builtinCapabilities().keys()].filter((c) => !NAME_BOUND_CAPABILITIES[c]);
/** The macros inside a page body, beside `PAGE_MACROS` of the language. */
const IN_PAGES: readonly string[] = Object.keys(PAGE_MACROS);
/** `<macro> on <host kind>` of every macro Loom ships, and of those capabilities. */
const MACROS: ReadonlySet<string> = new Set([
  ...shippedMacros().map((m) => `${m.name} on ${m.target}`),
  ...CAPABILITIES.flatMap((c) => [`${c} on aggregate`, `${c} on context`]),
]);

/** Diagnostics that come or go with the text itself. */
const EXPECTED: Readonly<Record<string, string>> = {
  "loom.update-gate-suggestion": "advises against `has crud`, which is gone",
  "loom.crud-hard-delete": "advises against `has crud`, which is gone",
  "loom.handler-unreachable": "names a handler of the source; `has handlers` writes unrouted ones",
  "loom.default-deny-ungated":
    "under `denyByDefault` a handler in the source states its own `requires`; the scaffolded one is held by its operation's",
};

interface Outcome {
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  readonly files?: ReadonlyMap<string, string>;
}

async function outcomeOf(source: string): Promise<Outcome> {
  const { errors, warnings } = await withParsed(source, ({ doc, model }) => {
    const { lexerErrors, parserErrors } = doc.parseResult;
    if (!model || lexerErrors.length + parserErrors.length > 0)
      return {
        errors: [...lexerErrors, ...parserErrors].map((e) => `syntax: ${e.message}`),
        warnings: [],
      };
    const found = (doc.diagnostics ?? []).map((d) => ({
      error: d.severity === 1,
      text: `${(d.data as { code?: string } | undefined)?.code ?? d.code}: ${d.message}`,
    }));
    if (!found.some((d) => d.error)) {
      const loom = enrichLoomModel(mergeLoomModels([lowerModel(model)]));
      for (const d of validateLoomModel(loom))
        found.push({ error: d.severity === "error", text: `${d.code}: ${d.message}` });
    }
    return {
      errors: found.filter((d) => d.error).map((d) => d.text),
      warnings: found.filter((d) => !d.error).map((d) => d.text),
    };
  });
  if (errors.length > 0) return { errors, warnings };
  return { errors, warnings, files: await generateSystemFiles(source) };
}

interface Unfolded {
  macro: string;
  at: string;
  text?: string;
  refused?: string;
}

/** Every macro call of `source` with the text its unfold leaves, or the reason it
 *  refuses; both are absent where unfold offers nothing. */
const unfolds = (source: string): Promise<Unfolded[]> =>
  withSharedDocument(
    source,
    ({ doc }) =>
      [...AstUtils.streamAllContents(doc.parseResult.value)]
        .filter(isMacroCall)
        .flatMap((call) => {
          const host = call.$container.$container?.$container as { $type: string; name?: string };
          if (!call.$cstNode || !MACROS.has(`${call.name} on ${HOST_KIND[host?.$type]}`)) return [];
          const result = unfoldMacro(doc, call);
          return {
            macro: call.name,
            at: `${call.name} on ${host.$type} ${host.name}`,
            ...(result &&
              ("edits" in result
                ? { text: TextDocument.applyEdits(doc.textDocument, result.edits) }
                : { refused: result.refused })),
          };
        })
        .concat(
          pageMacroSites(doc.parseResult.value).flatMap((site) => {
            if (!site.call.$cstNode) return [];
            const result = unfoldPageMacro(doc, site);
            return {
              macro: site.macro,
              at: `${site.macro} of ${site.of?.declaration.name ?? "the ui"}`,
              ...(result && { text: TextDocument.applyEdits(doc.textDocument, result.edits) }),
            };
          }),
        ),
    { register: true },
  );

/** Whether two files say the same in another order: an unfold writes at the end of the
 *  body, where what a macro that is still there adds comes after it.  The first operation
 *  is the Detail page's main button, and a recorded call site is an offset into the
 *  source. */
function sameContent(a: string, b: string): boolean {
  const words = (text: string): string =>
    (
      text
        .replace(/\bsite: "(\w+):\d+"/g, 'site: "$1"')
        .replace(/\bvariant="(?:default|secondary)"/g, "variant")
        .match(/\w+|[^\s\w,|&(){}]/g) ?? []
    )
      .sort()
      .join(" ");
  return words(a) === words(b);
}

const isExpected = (diagnostic: string): boolean =>
  Object.keys(EXPECTED).some((code) => diagnostic.startsWith(`${code}:`));

/** What an unfold changed, in words; empty when it changed nothing. */
function changes(before: Outcome, after: Outcome): string[] {
  const errors = after.errors.filter((e) => !isExpected(e));
  if (errors.length > 0) return errors.map((e) => `error ${e}`);
  const out = [
    ...after.warnings.filter((w) => !before.warnings.includes(w)).map((w) => `new ${w}`),
    ...before.warnings.filter((w) => !after.warnings.includes(w)).map((w) => `lost ${w}`),
  ].filter((w) => !isExpected(w.slice(w.indexOf(" ") + 1)));
  if (!before.files || !after.files) return out;
  for (const path of new Set([...before.files.keys(), ...after.files.keys()])) {
    const [a, b] = [before.files.get(path), after.files.get(path)];
    if (a === undefined) out.push(`file added: ${path}`);
    else if (b === undefined) out.push(`file gone: ${path}`);
    else if (a !== b && !sameContent(a, b)) out.push(`file changed: ${path}`);
  }
  return out;
}

/** Unfolds macro after macro until none is left. */
async function unfoldAll(source: string): Promise<string> {
  let text = source;
  for (;;) {
    const next = (await unfolds(text)).find((u) => u.text !== undefined && u.text !== text);
    if (next?.text === undefined) return text;
    text = next.text;
  }
}

/** A model a live target alone generates, in one file. */
const FROZEN =
  /platform:\s*(?:dotnet|elixir|java|python|feliz|flutter|gateway)|framework:\s*(?:vue|svelte|angular|feliz|flutter)/;
const inScope = (source: string): boolean =>
  !FROZEN.test(source) && !/^\s*import\s+"/m.test(source);

/** What a macro reads beside its own header, and so may write differently for. */
const SURROUNDINGS: Readonly<Record<string, RegExp>> = {
  abstract: /\babstract aggregate\b/,
  auditStore: /\bread AuditEntry\b/,
  changeAudited: /\bchangeAudited\b/,
  denyByDefault: /\bdenyByDefault\b/,
  eventLog: /\bpersistedAs\s*:?\s*eventLog\b/,
  frame: /\bframe:/,
  membership: /\bmembership using\b/,
  foreignId: /:\s*[A-Z]\w*\.[A-Z]\w* id\b/,
  gatedOperation: /\boperation \w+\([^)]*\)[^{]*\bwhen\b/,
  instances: /\bworkflow \w+[^{]*\{\s*\w+: [A-Z][\w.]* id\s/,
  language: /\blanguage (?!Domain)\w+/,
  locales: /\bi18n\s*\{/,
  multiWordGated: /\boperation [a-z]+[A-Z]\w*\([^)]*\)[^{]*\bwhen\b/,
  multiWordOperation: /\boperation [a-z]+[A-Z]\w*\(/,
  attributed: /\bis\b[^{]*\battributed\b/,
  part: /\bentity \w+ \{/,
  partParameter:
    /\bentity (\w+) \{[\s\S]*[(,]\s*\w+: \1\b|[(,]\s*\w+: (\w+)\b[\s\S]*\bentity \2 \{/,
  partDerived:
    /\bentity (\w+) \{[\s\S]*\bderived \w+: \1\b|\bderived \w+: (\w+)\b[\s\S]*\bentity \2 \{/,
  policy: /\bpolicy\b/,
  projection: /\bprojection\b/,
  ui: /\bui \w+/,
  workflow: /\bworkflow\b/,
};

/** The macro shapes of a source: each macro by its host and argument names, each pair
 *  of macros on one header, and each macro beside each surrounding. */
function shapesOf(source: string): Set<string> {
  const text = source.replace(/\/\/.*$/gm, "").replace(/"(?:[^"\\]|\\.)*"/g, '""');
  const out = new Set<string>();
  const beside = Object.keys(SURROUNDINGS).filter((k) => SURROUNDINGS[k]!.test(text));
  for (const [, host, header] of text.matchAll(
    /\b(context|aggregate|ui) \w+([^{;]*?\b(?:is|has)\b[^{]*)\{/g,
  )) {
    const macros = [
      ...header!.slice(header!.search(/\b(?:is|has)\b/) + 2).matchAll(/(\w+)(\([^)]*\))?/g),
    ]
      .filter(([, name]) => MACROS.has(`${name} on ${host}`))
      .map(([, name, args]) => ({
        name: name!,
        args: [...(args ?? "").matchAll(/(\w+):/g)].map((a) => a[1]).join(","),
      }));
    for (const m of macros) {
      if (NOT_OFFERED[m.name]) continue;
      out.add(`${m.name}(${m.args}) on ${host}`);
      for (const other of macros) if (other !== m) out.add(`${m.name} + ${other.name} on ${host}`);
      for (const b of beside) out.add(`${m.name} beside ${b}`);
    }
  }
  for (const [, name, args] of text.matchAll(
    /\b(columns|fields|cards|actions|stats|menu)\(([^)]*)\)/g,
  ))
    if (name === "menu" || args!.startsWith("of:"))
      out.add(`${name}(${[...args!.matchAll(/(\w+):/g)].map((a) => a[1]).join(",")}) in a page`);
  return out;
}

const macroOf = (shape: string): string => /^\w+/.exec(shape)![0];

interface Candidate {
  readonly file: string;
  readonly source: string;
  readonly shapes: ReadonlySet<string>;
}

/** The longest model the cover picks, in characters: a run parses it once per macro. */
const LONGEST = 11_000;

/** Files the toolchain refuses on their own: leaks and repros kept as such, and one half
 *  of a project. */
const REFUSED = /(?:^|\/)(?:repros|leaks|erp)\//;

const candidates: readonly Candidate[] = trackedDddFiles()
  .filter((file) => !REFUSED.test(file))
  .map((file) => ({ file, source: dddSourceOf(file) }))
  .filter(({ source }) => inScope(source))
  .map((c) => ({ ...c, shapes: shapesOf(c.source) }))
  .filter(({ shapes }) => shapes.size > 0);

/** A model to run, with the macros to unfold one at a time in it (all of them in a
 *  sweep). */
interface Chosen extends Candidate {
  readonly alone?: ReadonlySet<string>;
}

/** Greedy: the model with the most uncovered shapes per character, until every shape is
 *  covered. */
function coveringModels(): Chosen[] {
  const rest = candidates.filter((c) => c.source.length <= LONGEST);
  const open = new Set(rest.flatMap((c) => [...c.shapes]));
  const out: Chosen[] = [];
  while (open.size > 0 && rest.length > 0) {
    const gain = (c: Candidate): number =>
      [...c.shapes].filter((s) => open.has(s)).length / (400 + c.source.length);
    const at = rest.reduce((best, c, i) => (gain(c) > gain(rest[best]!) ? i : best), 0);
    const [pick] = rest.splice(at, 1);
    if (gain(pick!) === 0) break;
    const alone = new Set([...pick!.shapes].filter((s) => open.has(s)).map(macroOf));
    for (const s of pick!.shapes) open.delete(s);
    out.push({ ...pick!, alone });
  }
  return out;
}

const sweep = /^(\d+)\/(\d+)$/.exec(process.env.LOOM_UNFOLD_ALL ?? "");

/** The tests of shard `k` of `n`. */
export function unfoldGate(k: number, n: number): void {
  const part = (list: readonly Chosen[], i: number, of: number): readonly Chosen[] =>
    list.filter((_, at) => at % of === i);
  const cover = coveringModels();
  const models = sweep
    ? part(part(candidates, Number(sweep[1]), Number(sweep[2])), k, n)
    : part(cover, k, n);

  describe("unfold changes no meaning", () => {
    it("reaches every macro unfold offers", () => {
      const covered = new Set(cover.flatMap((m) => [...m.shapes].map(macroOf)));
      const offered = [...shippedMacros().map((m) => m.name), ...CAPABILITIES, ...IN_PAGES];
      expect(offered.filter((name) => !NOT_OFFERED[name] && !covered.has(name))).toEqual([]);
      for (const m of shippedMacros())
        if (NOT_OFFERED[m.name] === "api") expect(m.target, m.name).toBe("api");
    });

    it.each(models.map((m) => [m.file, m] as const))(
      "%s",
      async (_file, { source, alone }) => {
        const before = await outcomeOf(source);
        if (sweep && before.errors.length > 0) return;
        expect(before.errors).toEqual([]);
        const found: Record<string, string[]> = {};
        const done = new Set<string>();
        for (const u of await unfolds(source)) {
          if (alone && (!alone.has(u.macro) || done.has(u.macro))) continue;
          done.add(u.macro);
          const what =
            u.text !== undefined
              ? changes(before, await outcomeOf(u.text))
              : NOT_OFFERED[u.macro] || REFUSALS.some((why) => why.test(u.refused ?? ""))
                ? []
                : [u.refused ?? "no unfold offered"];
          if (what.length > 0) found[u.at] = what;
        }
        const all = changes(before, await outcomeOf(await unfoldAll(source)));
        if (all.length > 0) found["level by level"] = all;
        expect(found).toEqual({});
      },
      // The largest model takes 30 s on a runner.
      120_000,
    );
  });
}
