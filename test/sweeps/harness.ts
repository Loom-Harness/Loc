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
  landedNames,
  landingModel,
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

export async function generate(source: string): Promise<Generated> {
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
    if (loom && errors.length === 0) return { files: await generateSystemFilesFromLoom(loom) };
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

/** Cells per TypeScript program: enough to share the libraries' types, few
 *  enough that a program is let go before it holds the whole sweep. */
const BATCH = 40;

/** Names per model.  A model's cost grows faster than its size. */
const NAMES_PER_MODEL = 12;

/** Every cell's verdict, in the order given. */
export async function sweep(
  cells: readonly Cell[],
  kind: ProjectKind,
  batch = BATCH,
): Promise<Outcome[]> {
  const early = new Map<string, Outcome>();
  const projects: Project[] = [];
  for (const cell of cells) {
    const g = await generate(cell.source);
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
const AMBIENT_PACKAGES = ["@mikro-orm/", "@aws-sdk/client-s3", "@aws-sdk/client-ses", "vitest"];

const worldOf = (p: Project): string => {
  const sources = [...p.files].flatMap(([f, text]) => (/(?<!\.config)\.ts$/.test(f) ? [text] : []));
  return AMBIENT_PACKAGES.filter((a) => sources.some((t) => t.includes(`from "${a}`))).join(" ");
};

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
  const worlds = new Map<string, Project[]>();
  for (const p of projects) {
    const world = worldOf(p);
    worlds.set(world, [...(worlds.get(world) ?? []), p]);
  }
  const checker = new TypeChecker(kind);
  try {
    checker.install(projects);
    for (const p of projects) {
      for (const i of checker.undeclaredImports(p)) add(p.id, `undeclared package: ${i}`);
    }
    for (const world of worlds.values()) {
      checker.newWorld();
      for (let i = 0; i < world.length; i += batch) {
        for (const e of checker.check(world.slice(i, i + batch))) {
          add(e.id, `${e.file}:${e.line} TS${e.code} ${e.message}`);
        }
      }
    }
  } finally {
    checker.dispose();
  }
  return out;
}

/** The names sweep, over the ids `mine` picks.  The `known` failures are tried
 *  alone, whether or not an emitter still writes the name, so an entry outlives
 *  its defect only until the next run; the rest share models, and a model that
 *  does not compile is retried name by name. */
export async function sweepNames(
  mine: (id: string) => boolean,
  known: readonly string[],
): Promise<Outcome[]> {
  const harvest = new Map<string, Map<string, string>>();
  for (const slot of Object.keys(NAME_SLOTS)) {
    const g = await generate(nameModel(slot, [isTypeSlot(slot) ? NEUTRAL_TYPE : NEUTRAL_NAME]));
    if (!("files" in g)) throw new Error(`the '${slot}' slot does not generate: ${g.errors[0]}`);
    harvest.set(slot, projectOf(g.files, DIR.node));
  }
  const harvested = harvestNames(harvest);
  const idOf = (slot: string, name: string): string => `name/${slot}.${name}`;
  const alone: Cell[] = [];
  const joint: { readonly cell: Cell; readonly members: readonly Cell[] }[] = [];
  for (const slot of Object.keys(NAME_SLOTS)) {
    const single = (name: string): Cell => ({
      id: idOf(slot, name),
      source: nameModel(slot, [name]),
    });
    const prefix = idOf(slot, "");
    const failing = known.filter((id) => id.startsWith(prefix) && mine(id));
    alone.push(...failing.map((id) => single(id.slice(prefix.length))));
    const pool = isTypeSlot(slot)
      ? harvested.types
      : isMemberSlot(slot)
        ? harvested.members
        : harvested.values;
    const names = pool.filter((n) => slotTakes(slot, n));
    const rest = names.filter((n) => mine(idOf(slot, n)) && !failing.includes(idOf(slot, n)));
    for (let i = 0; i < rest.length; i += NAMES_PER_MODEL) {
      const group = rest.slice(i, i + NAMES_PER_MODEL);
      joint.push({
        cell: { id: `name/${slot}#${i}`, source: nameModel(slot, group) },
        members: group.map(single),
      });
    }
  }
  const first = await sweep([...alone, ...joint.map((s) => s.cell)], "node", BATCH / 5);
  const verdicts = new Map(first.map((o) => [o.id, o]));
  const out: Outcome[] = alone.map((c) => verdicts.get(c.id)!);
  const retry: Cell[] = [];
  for (const s of joint) {
    if (verdicts.get(s.cell.id)!.verdict === "ok")
      out.push(...s.members.map(({ id }): Outcome => ({ id, verdict: "ok", errors: [] })));
    else retry.push(...s.members);
  }
  return retry.length > 0 ? [...out, ...(await sweep(retry, "node"))] : out;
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
    const g = await generate(source);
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
