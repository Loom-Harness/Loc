// One cell through the compiler, and a sweep's verdicts.

import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel, mergeLoomModels } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { generateSystemFilesFromLoom } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";
import type { Cell } from "./axes.js";
import {
  harvestNames,
  isMemberSlot,
  isTypeSlot,
  LANDINGS,
  LOWERED,
  landedNames,
  landingModel,
  loweredModel,
  loweredNames,
  NAME_SLOTS,
  NEUTRAL_NAME,
  NEUTRAL_TYPE,
  nameModel,
  slotTakes,
} from "./names.js";
import { type Project, type ProjectKind, TypeChecker } from "./typecheck.js";

/** What a cell came to:
 *  `ok`       compiles;
 *  `refused`  a `loom.*` error names why not — a legitimate answer;
 *  `crash`    generation threw, or an error with no `loom.*` code of its own;
 *  `tsc`      validated clean, and the generated project does not type-check. */
export type Verdict = "ok" | "refused" | "crash" | "tsc";

export interface Outcome {
  readonly id: string;
  readonly verdict: Verdict;
  /** The refusal, the crash, or every type error. */
  readonly errors: readonly string[];
}

/** Codes that mean the compiler, not the author, is at fault. */
const INTERNAL = new Set(["loom.ir-ill-formed", "loom.ir-internal"]);

type Generated =
  | { readonly files: Map<string, string> }
  | { readonly verdict: "refused" | "crash"; readonly errors: readonly string[] };

export async function generate({
  source,
  trace,
}: Pick<Cell, "source" | "trace">): Promise<Generated> {
  const { model, doc, diagnostics } = await parseString(source);
  const syntax = doc.parseResult.parserErrors[0];
  // A cell that does not parse is a mistake in the sweep, never a finding.
  if (syntax) throw new Error(`the cell does not parse: ${syntax.message}\n${source}`);
  const ast = diagnostics.filter((d) => d.severity === 1);
  try {
    const loom = ast.length ? undefined : enrichLoomModel(mergeLoomModels([lowerModel(model)]));
    const ir = loom ? validateLoomModel(loom).filter((d) => d.severity === "error") : [];
    const errors = [
      ...ast.map((d) => ({ code: String(d.code ?? ""), message: d.message })),
      ...ir.map((d) => ({ code: d.code ?? "", message: d.message })),
    ];
    if (loom && errors.length === 0)
      return { files: await generateSystemFilesFromLoom(loom, { emitTrace: trace === true }) };
    const own = errors.find((e) => e.code.startsWith("loom.") && !INTERNAL.has(e.code));
    const shown = own ?? errors[0]!;
    return {
      verdict: own ? "refused" : "crash",
      errors: [`${shown.code || "(no code)"}: ${shown.message}`],
    };
  } catch (e) {
    return { verdict: "crash", errors: [e instanceof Error ? e.message : String(e)] };
  }
}

/** One copy of each text: most files are the same in every project. */
const texts = new Map<string, string>();
const shared = (text: string): string => {
  const known = texts.get(text);
  if (known === undefined) texts.set(text, text);
  return known ?? text;
};

/** The files of the deployable directory `dir`. */
export function projectOf(files: ReadonlyMap<string, string>, dir: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [f, text] of files)
    if (f.startsWith(`${dir}/`)) out.set(f.slice(dir.length + 1), shared(text));
  return out;
}

const DIR: Readonly<Record<ProjectKind, string>> = { node: "d", react: "web" };

/** Cells per TypeScript program at most: enough to share the libraries' types, few
 *  enough that a program is let go before it holds the whole sweep. */
const BATCH = 40;

/** Distinct source text per program, in characters.  A program's types take
 *  many times the memory of its text, and a model of many declarations has several
 *  times the text of a small one, so a count alone does not bound the heap. */
const BATCH_TEXT = 1_500_000;

/** `projects` in programs of at most `count`, and of `BATCH_TEXT` unless one
 *  project alone is larger. */
export function programsOf(projects: readonly Project[], count: number): Project[][] {
  const out: Project[][] = [];
  let seen = new Set<string>();
  let size = 0;
  for (const p of projects) {
    const fresh = new Set([...p.files.values()].filter((t) => !seen.has(t)));
    const added = [...fresh].reduce((n, t) => n + t.length, 0);
    const last = out.at(-1);
    if (last && last.length < count && size + added <= BATCH_TEXT) {
      last.push(p);
      size += added;
      for (const t of fresh) seen.add(t);
    } else {
      out.push([p]);
      seen = new Set(p.files.values());
      size = [...seen].reduce((n, t) => n + t.length, 0);
    }
  }
  return out;
}

/** Names per model.  A model's cost grows faster than its size. */
const NAMES_PER_MODEL = 12;

/** Models of `NAMES_PER_MODEL` names per TypeScript program.  Eight of the
 *  largest take a program past 2 GB, the heap a sweep's worker gets. */
const NAME_MODELS = 4;

/** Every cell's verdict, in the order given. */
export async function sweep(
  cells: readonly Cell[],
  kind: ProjectKind,
  batch = BATCH,
): Promise<Outcome[]> {
  const early = new Map<string, Outcome>();
  const projects: Project[] = [];
  for (const cell of cells) {
    const g = await generate(cell);
    if ("files" in g) projects.push({ id: cell.id, files: projectOf(g.files, DIR[kind]) });
    else early.set(cell.id, { id: cell.id, ...g });
  }
  const failures = typeErrors(projects, kind, batch);
  return cells.map(({ id }) => {
    const errors = failures.get(id);
    return early.get(id) ?? { id, verdict: errors ? "tsc" : "ok", errors: errors ?? [] };
  });
}

/** Packages that declare ambient names.  `TypeChecker` refuses a program where
 *  only some projects import one, so those projects get a program of their own. */
const AMBIENT_PACKAGES = [
  "@mikro-orm/",
  "@aws-sdk/client-s3",
  "@aws-sdk/client-ses",
  "vitest",
  "intl-messageformat",
];

const worldOf = (p: Project): string => {
  const sources = [...p.files].flatMap(([f, text]) => (/(?<!\.config)\.ts$/.test(f) ? [text] : []));
  return AMBIENT_PACKAGES.filter((a) => sources.some((t) => t.includes(`from "${a}`))).join(" ");
};

/** The last sweep's checker.  An install and the libraries parsed from it cost
 *  more than most programs, and a kind's sweeps ask for the same packages. */
let kept: TypeChecker | undefined;

/** Remove the install the sweeps share.  Whoever sweeps calls it at the end. */
export function disposeChecker(): void {
  kept?.dispose();
  kept = undefined;
}

/** A checker whose install has every package `projects` declare. */
function checkerFor(kind: ProjectKind, projects: readonly Project[]): TypeChecker {
  if (kept?.kind === kind && kept.covers(projects)) {
    kept.reset();
    return kept;
  }
  disposeChecker();
  kept = new TypeChecker(kind);
  kept.install(projects);
  return kept;
}

/** Project id → its type errors; a project with none is absent. */
export function typeErrors(
  projects: readonly Project[],
  kind: ProjectKind,
  batch: number,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (projects.length === 0) return out;
  const add = (id: string, error: string): void => {
    out.set(id, [...(out.get(id) ?? []), error]);
  };
  const checker = checkerFor(kind, projects);
  // An app keeps only the helpers it reads, so its copy of a file that holds an ambient
  // declaration may differ from another app's.
  const worlds = new Map<string, Project[]>();
  for (const p of projects) {
    const world = `${worldOf(p)}\n${checker.ambientKey(p)}`;
    worlds.set(world, [...(worlds.get(world) ?? []), p]);
  }
  /** The compiler itself throws on some programs (`Debug Failure`).  That is one
   *  project's failure, so the program is split until it is found. */
  const check = (some: readonly Project[]): void => {
    try {
      for (const e of checker.check(some)) {
        add(e.id, `${e.file}:${e.line} TS${e.code} ${e.message}`);
      }
    } catch (e) {
      checker.newWorld();
      if (some.length === 1) add(some[0]!.id, `the compiler throws: ${(e as Error).message}`);
      else for (const p of some) check([p]);
      checker.newWorld();
    }
  };
  for (const p of projects) {
    for (const i of checker.undeclaredImports(p)) add(p.id, `undeclared package: ${i}`);
  }
  for (const world of worlds.values()) {
    checker.newWorld();
    for (const program of programsOf(world, batch)) check(program);
  }
  return out;
}

/** One slot of a names sweep: the names to try, and the model that holds some. */
interface NameSlot {
  /** `name/<slot>.`, what the ids of its cells start with. */
  readonly prefix: string;
  readonly names: readonly string[];
  readonly model: (names: readonly string[]) => string;
  /** The names built on the slot's own unit (`loadW0`): they clash in unit 0,
   *  so each is tried there. */
  readonly ownUnit: (name: string) => boolean;
}

/** The slots' names, over the ids `mine` picks.  The `known` failures are tried
 *  alone, whether or not an emitter still writes the name, so an entry outlives
 *  its defect only until the next run; so are the names of the slot's own unit.
 *  The rest share models: a refused one drops the name the refusal quotes, and one
 *  that does not compile is retried name by name. */
async function sweepSlots(
  slots: readonly NameSlot[],
  mine: (id: string) => boolean,
  known: readonly string[],
): Promise<Outcome[]> {
  const single = (slot: NameSlot, name: string): Cell => ({
    id: slot.prefix + name,
    source: slot.model([name]),
  });
  const group = (slot: NameSlot, names: readonly string[]) => ({
    slot,
    names,
    cell: { id: `${slot.prefix}#${names.join("+")}`, source: slot.model(names) },
  });
  const outcome = (
    slot: NameSlot,
    name: string,
    verdict: Verdict,
    errors: readonly string[] = [],
  ): Outcome => ({ id: slot.prefix + name, verdict, errors });
  const alone: Cell[] = [];
  const joint: ReturnType<typeof group>[] = [];
  for (const slot of slots) {
    const { prefix, names, ownUnit } = slot;
    const failing = known
      .filter((id) => id.startsWith(prefix))
      .map((id) => id.slice(prefix.length));
    const apart = new Set([...failing, ...names.filter(ownUnit)].filter((n) => mine(prefix + n)));
    alone.push(...[...apart].map((n) => single(slot, n)));
    const rest = names.filter((n) => mine(prefix + n) && !apart.has(n));
    for (let i = 0; i < rest.length; i += NAMES_PER_MODEL)
      joint.push(group(slot, rest.slice(i, i + NAMES_PER_MODEL)));
  }
  const first = await sweep([...alone, ...joint.map((s) => s.cell)], "node", NAME_MODELS);
  const verdicts = new Map(first.map((o) => [o.id, o]));
  const out: Outcome[] = alone.map((c) => verdicts.get(c.id)!);
  const retry: Cell[] = [];
  for (let groups = joint; groups.length > 0; ) {
    const shrunk: typeof joint = [];
    for (const g of groups) {
      const { verdict, errors } = verdicts.get(g.cell.id)!;
      const refused =
        verdict === "refused" ? g.names.filter((n) => errors[0]!.includes(`'${n}'`)) : [];
      if (verdict === "ok") out.push(...g.names.map((n) => outcome(g.slot, n, "ok")));
      else if (refused.length === 0) retry.push(...g.names.map((n) => single(g.slot, n)));
      else {
        // The refusal names its culprits; the others share a model again.
        out.push(...refused.map((n) => outcome(g.slot, n, "refused", errors)));
        const rest = g.names.filter((n) => !refused.includes(n));
        if (rest.length > 0) shrunk.push(group(g.slot, rest));
      }
    }
    if (shrunk.length > 0)
      for (const o of await sweep(
        shrunk.map((g) => g.cell),
        "node",
        NAME_MODELS,
      ))
        verdicts.set(o.id, o);
    groups = shrunk;
  }
  return retry.length > 0 ? [...out, ...(await sweep(retry, "node"))] : out;
}

/** The files of `source`'s deployable; a harvest model that does not generate
 *  is a mistake in the sweep. */
async function harvestOf(what: string, source: string): Promise<Map<string, string>> {
  const g = await generate({ source });
  if (!("files" in g)) throw new Error(`the '${what}' slot does not generate: ${g.errors[0]}`);
  return projectOf(g.files, DIR.node);
}

/** An author's name in every slot that binds one, under the emitters' own. */
export async function sweepNames(
  mine: (id: string) => boolean,
  known: readonly string[],
): Promise<Outcome[]> {
  const harvest = new Map<string, Map<string, string>>();
  for (const slot of Object.keys(NAME_SLOTS))
    harvest.set(
      slot,
      await harvestOf(slot, nameModel(slot, [isTypeSlot(slot) ? NEUTRAL_TYPE : NEUTRAL_NAME])),
    );
  const harvested = harvestNames(harvest);
  return sweepSlots(
    Object.entries(NAME_SLOTS).map(([slot, { unit }]) => ({
      prefix: `name/${slot}.`,
      names: (isTypeSlot(slot)
        ? harvested.types
        : isMemberSlot(slot)
          ? harvested.members
          : harvested.values
      ).filter((n) => slotTakes(slot, n)),
      model: (names) => nameModel(slot, names),
      ownUnit: (n) => unit !== undefined && n.toLowerCase().includes(`${unit}0`.toLowerCase()),
    })),
    mine,
    known,
  );
}

/** A declaration in every slot that binds it in lower case, under the reserved
 *  words and the names of the modules it lands in. */
export async function sweepLowered(
  mine: (id: string) => boolean,
  known: readonly string[],
): Promise<Outcome[]> {
  const slots: NameSlot[] = [];
  for (const slot of Object.keys(LOWERED))
    slots.push({
      prefix: `lowered/${slot}.`,
      names: loweredNames(await harvestOf(slot, loweredModel(slot, [NEUTRAL_TYPE]))),
      model: (names) => loweredModel(slot, names),
      ownUnit: () => false,
    });
  return sweepSlots(slots, mine, known);
}

/** Every type name of the modules an author's type lands in, taken by that
 *  type.  A model each: most of the names are built from the model's own. */
export async function sweepLandings(
  mine: (id: string) => boolean,
  known: readonly string[],
): Promise<Outcome[]> {
  const cells: Cell[] = [];
  for (const landing of Object.keys(LANDINGS)) {
    const source = landingModel(landing, NEUTRAL_TYPE);
    const g = await generate({ source });
    if (!("files" in g))
      throw new Error(`the '${landing}' landing does not generate: ${g.errors[0]}`);
    const prefix = `landing/${landing}.`;
    const listed = known.filter((id) => id.startsWith(prefix)).map((id) => id.slice(prefix.length));
    const names = landedNames(source, projectOf(g.files, DIR.node));
    for (const name of new Set([...listed, ...names]))
      if (mine(prefix + name))
        cells.push({ id: prefix + name, source: landingModel(landing, name) });
  }
  return sweep(cells, "node", BATCH / 5);
}
