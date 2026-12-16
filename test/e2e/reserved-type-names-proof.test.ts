// The mutation proof of D-RESERVED-GENERATED-NAMES — see the header below.

import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { plural } from "../../src/util/naming.js";
import {
  RESERVED_TYPE_NAMES,
  type ReservedPersistence,
  type ReservedTypeBinding,
  type ReservedTypeTarget,
} from "../../src/util/reserved-type-names.js";
import { generateSystemFilesUnchecked } from "../_helpers/generate.js";
import {
  JAVA_LANG_TYPES,
  PYTHON_BUILTIN_TYPES,
  REPO_ROOT,
} from "../_helpers/generated-bound-names.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";
import { ADMITTED, PROOF_WAIVERS } from "../system/reserved-type-names.data.js";
import { gradleCmd, stopGradleDaemon } from "./support/gradle.js";
import { installGeneratedProject } from "./support/npm-install.js";

// ---------------------------------------------------------------------------
// The mutation proof of the reserved type-name table
// (`src/util/reserved-type-names.ts`, D-RESERVED-GENERATED-NAMES).
//
// Each backend builds as one or more LEGS: one per target, and .NET once per
// persistence adapter (`dotnet` on EF Core, `dotnet-dapper`), since the Dapper
// repositories declare members EF's do not.
//
// With the refusal ignored — the model is generated although
// `loom.reserved-type-name` fired, and only that code is dropped — each table
// entry must break the build of every leg its bindings name (a binding that
// names the Dapper adapter names only the `dotnet-dapper` leg).  The model
// declares the name in four shapes: a value object held by an aggregate with
// the common field types (the shape that imports `java.time.Instant`), an
// aggregate with a repository (the shape that meets Spring Data's `Page`), an
// event an operation emits beside a second one (the shape that lands in the
// generated events module beside `DomainEventDispatcher`), and an enum an
// aggregate field takes; on the .NET legs also a fifth, an entity part the
// aggregate contains (the shape whose Dapper row class and hydrator are named
// after it).  Any shape breaking counts.  A control model of the same shape
// under a non-reserved name must build, so a break is the name's doing.  An
// entry that builds everywhere is stale.
//
// Then the other half: every ADMITTED name (derived from the emitters, not in
// the table), and every table entry on a leg it binds nothing on, is declared
// at once in each shape and must build clean — a name wrongly left out of the
// table fails here.  And the two language-level lists the derivation reads
// (`java.lang`, python builtins) are re-read from the toolchains.
//
// Opt-in: LOOM_RESERVED_NAMES_PROOF=1 (`npm run test:reserved-names-proof`).
// Narrow with LOOM_RESERVED_NAMES_TARGETS=node,java (the legs are node, dotnet
// — EF Core —, dotnet-dapper, java, python and elixir),
// LOOM_RESERVED_NAMES_VARIANTS=event,enum and
// LOOM_RESERVED_NAMES_CASE=<Name>[,<Name>…].  Needs Node, JDK + Gradle, uv and
// the .NET SDK on PATH for the targets it runs (scripts/sandbox-bootstrap.sh);
// behind a throttled Maven Central set LOOM_E2E_GRADLE_INIT to
// scripts/gradle-central-mirror.init.gradle.kts.  The Elixir backend is proven
// at generation: its bindings break `generate` itself.
// ---------------------------------------------------------------------------

const ENABLED = process.env.LOOM_RESERVED_NAMES_PROOF === "1";
/** One build of one backend: the target, and for .NET and node each
 *  persistence adapter, since the Dapper repositories bind names EF does not
 *  (the nested `Row` class, `Map<Part>`, the row mapper) and MikroORM's
 *  contexts carry an `entities.ts` drizzle's do not. */
type Leg = ReservedTypeTarget | "dotnet-dapper" | "node-mikroorm";
const ALL_LEGS: readonly Leg[] = [
  "node",
  "node-mikroorm",
  "dotnet",
  "dotnet-dapper",
  "java",
  "python",
  "elixir",
];
/** The table target a leg proves. */
const legTarget = (leg: Leg): ReservedTypeTarget =>
  leg === "dotnet-dapper" ? "dotnet" : leg === "node-mikroorm" ? "node" : leg;
/** The persistence adapter a leg builds, when not its target's default. */
const legPersistence = (leg: Leg): ReservedPersistence | undefined =>
  leg === "dotnet-dapper"
    ? "dapper"
    : leg === "node-mikroorm"
      ? "mikroorm"
      : leg === "node"
        ? "drizzle"
        : undefined;
/** Whether `binding` binds its name in the code a leg generates: the leg's
 *  target, and the binding's persistence adapter when it names one. */
const bindsOn = (binding: ReservedTypeBinding, leg: Leg): boolean =>
  binding.target === legTarget(leg) &&
  (binding.persistence === undefined || binding.persistence === legPersistence(leg));
/** The deployable's `platform:` clause for a leg. */
const legPlatform = (leg: Leg): string => {
  const persistence = legPersistence(leg);
  return persistence && leg !== "node" ? `${legTarget(leg)} { persistence: ${persistence} }` : leg;
};
const TARGETS = new Set<string>(
  process.env.LOOM_RESERVED_NAMES_TARGETS?.split(",").filter(Boolean) ?? ALL_LEGS,
);
const LEGS = ALL_LEGS.filter((l) => TARGETS.has(l));
const CASES = process.env.LOOM_RESERVED_NAMES_CASE?.split(",").filter(Boolean);
const GRADLE_INIT = process.env.LOOM_E2E_GRADLE_INIT;
/** Halve a breaking admitted chunk down to the names that break (on by
 *  default; LOOM_RESERVED_NAMES_BISECT=0 reports the whole chunk). */
const BISECT = process.env.LOOM_RESERVED_NAMES_BISECT !== "0";

type Variant = "valueobject" | "aggregate" | "event" | "enum" | "part";
const ALL_VARIANTS: readonly Variant[] = ["valueobject", "aggregate", "event", "enum", "part"];
const VARIANTS = ALL_VARIANTS.filter(
  (v) =>
    !process.env.LOOM_RESERVED_NAMES_VARIANTS ||
    process.env.LOOM_RESERVED_NAMES_VARIANTS.split(",").includes(v),
);
/** The shapes a leg builds.  The part shape runs on the .NET legs, where the
 *  Dapper adapter derives a row class and a hydrator from each part's name. */
const variantsFor = (leg: Leg): readonly Variant[] =>
  legTarget(leg) === "dotnet" ? VARIANTS : VARIANTS.filter((v) => v !== "part");

const RICH = [
  "label: string",
  "at: datetime",
  "day: date",
  "amount: decimal",
  "count: long",
  "ref: guid?",
  "tags: string[]",
  "flag: bool",
];

/** One model declaring every name in `names` as `variant`. */
export function proofModel(
  leg: Leg,
  variant: Variant,
  names: readonly string[],
  contextModules = false,
): string {
  // MikroORM's emitted string-array column does not type-check (a filed
  // bug), so its leg leaves the array field out of the rich shape.
  const rich = RICH.filter((f) => leg !== "node-mikroorm" || !f.endsWith("[]"))
    .map((f) => `        ${f}`)
    .join("\n");
  const decls: string[] = [];
  if (variant === "valueobject") {
    for (const n of names) decls.push(`      valueobject ${n} { v: string }`);
    decls.push(
      `      aggregate Holder with crudish {\n${rich}\n${names.map((n, i) => `        f${i}: ${n}?`).join("\n")}\n      }`,
      "      repository Holders for Holder { }",
    );
  } else if (variant === "event") {
    // A peer event, so the context's event union always has two members
    // (a lone event named `DomainEvent` aliases itself and builds).
    const events = [...names, "ZqPeerEvent"];
    for (const n of events) decls.push(`      event ${n} { holder: Holder id, v: string }`);
    const ops = events.map(
      (n, i) => `        operation e${i}() { emit ${n} { holder: id, v: label } }`,
    );
    decls.push(
      `      aggregate Holder with crudish {\n${rich}\n${ops.join("\n")}\n      }`,
      "      repository Holders for Holder { }",
    );
  } else if (variant === "enum") {
    for (const n of names) decls.push(`      enum ${n} { Open, Done }`);
    decls.push(
      `      aggregate Holder with crudish {\n${rich}\n${names.map((n, i) => `        f${i}: ${n}`).join("\n")}\n      }`,
      "      repository Holders for Holder { }",
    );
  } else if (variant === "part") {
    // An entity part the aggregate contains: its own child table, and on
    // Dapper its own `<Part>Row` class and `Map<Part>` hydrator.
    const parts = names.map(
      (n, i) => `        contains p${i}: ${n}[]\n        entity ${n} { v: string }`,
    );
    decls.push(
      `      aggregate Holder with crudish {\n${rich}\n${parts.join("\n")}\n      }`,
      "      repository Holders for Holder { }",
    );
  } else {
    for (const n of names) {
      decls.push(`      aggregate ${n} with crudish {\n${rich}\n      }`);
      decls.push(`      repository ${n}Repo for ${n} { }`);
    }
  }
  // Scaffolded handlers make the context emit its dispatch module (and on
  // node its bus), and a domain service its services module, so a name those
  // modules bind clashes.  Elixir's checks run at generation, where a clash is
  // a clobbered output path, so its model always carries them; node's carries
  // them only to prove its context-module entries, since the admitted names
  // are proven against the plain model.
  const node = legTarget(leg) === "node" && contextModules;
  const handlers = leg === "elixir" || node ? " with scaffoldHandlers" : "";
  if (node) {
    decls.push("      domainService ZqCalc {\n        operation zero(): int { return 0 }\n      }");
  }
  return `system Proof {
  subdomain S {
    context C${handlers} {
${decls.join("\n")}
    }
  }
  api ProofApi with scaffoldApi(of: S)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d {
    platform: ${platformSource(legPlatform(leg))}
    contexts: [C]
    dataSources: [st]
    serves: ProofApi
    port: 4000
  }
}
`;
}

const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), "loom-reserved-proof-"));

interface Outcome {
  readonly ok: boolean;
  /** Where it broke: `generate` (an emitter refused the clash) or `build`. */
  readonly stage?: "generate" | "build";
  readonly text: string;
}

function run(cmd: string, cwd: string): Outcome {
  try {
    execSync(cmd, { cwd, stdio: "pipe", encoding: "utf8", timeout: 900_000 });
    return { ok: true, text: "" };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stage: "build",
      text: `${err.stdout ?? ""}${err.stderr ?? err.message ?? ""}`,
    };
  }
}

/** Generate `source` with ONLY `loom.reserved-type-name` ignored, then build
 *  the target's project. */
async function generateAndBuild(
  leg: Leg,
  source: string,
  reservedFires: boolean,
): Promise<Outcome> {
  const { diagnostics } = await parseString(source);
  const errors = diagnostics.filter((d) => d.severity === 1);
  const others = errors.filter((d) => d.code !== "loom.reserved-type-name");
  expect(
    others.map((d) => d.message),
    "the proof model has no other error",
  ).toEqual([]);
  expect(errors.length > 0, "loom.reserved-type-name fires on the reserved model only").toBe(
    reservedFires,
  );
  let files: Map<string, string>;
  try {
    files = await generateSystemFilesUnchecked(
      source,
      "the mutation proof generates a model loom.reserved-type-name refuses, with only that code ignored",
    );
  } catch (e) {
    return { ok: false, stage: "generate", text: e instanceof Error ? e.message : String(e) };
  }
  const outDir = fs.mkdtempSync(path.join(workRoot, `${leg}-`));
  try {
    for (const [rel, content] of files) {
      const abs = path.join(outDir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
    }
    const proj = path.join(outDir, "d");
    switch (leg) {
      case "node":
      case "node-mikroorm": {
        fs.symlinkSync(installNodeDeps(proj), path.join(proj, "node_modules"), "dir");
        return run("npx tsc --noEmit", proj);
      }
      case "java": {
        const init = GRADLE_INIT ? `-I ${path.resolve(REPO_ROOT, GRADLE_INIT)} ` : "";
        return run(gradleCmd(`${init}compileJava`, "compileTestJava"), proj);
      }
      case "python":
        return run("uv sync -q && uv run ruff check . && uv run mypy --strict app", proj);
      case "dotnet":
      case "dotnet-dapper":
        return run("dotnet build -nologo -v q /warnaserror", proj);
      default:
        // Elixir: generation is the stage its bindings break.
        return { ok: true, text: "" };
    }
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

function installNodeDeps(proj: string): string {
  const pkg = fs.readFileSync(path.join(proj, "package.json"), "utf8");
  const sig = createHash("sha256").update(pkg).digest("hex").slice(0, 12);
  const dir = path.join(workRoot, `deps-${sig}`);
  const modules = path.join(dir, "node_modules");
  if (fs.existsSync(modules)) return modules;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), pkg);
  installGeneratedProject(dir, { timeout: 600_000 });
  return modules;
}

/** `names` in chunks of at most `size`, keeping apart two names that clash
 *  with EACH OTHER in the proof model: the same spelling once case and `_` are
 *  folded (`ARRAY` / `Array`, `CHANNEL_BINDINGS` / `ChannelBindings` share a
 *  generated file), or one extending the other under the same folding
 *  (`Order` derives `OrderId`, `AuditFieldChange` derives the
 *  `AuditFieldChangeResponse` record, `ARRAY`'s list schema is
 *  `array_list_response` like `ArrayList`'s response), or one the other's
 *  plural (`NamedQuery`'s .NET namespace is `NamedQueries`). */
function admittedChunks(names: readonly string[], size: number): string[][] {
  const fold = (s: string): string => s.toLowerCase().replaceAll("_", "");
  const apart = (a: string, b: string): boolean =>
    !fold(a).startsWith(fold(b)) &&
    !fold(b).startsWith(fold(a)) &&
    fold(plural(a)) !== fold(b) &&
    fold(plural(b)) !== fold(a);
  const chunks: string[][] = [];
  for (const n of names) {
    let chunk = chunks.find((c) => c.length < size && c.every((m) => apart(m, n)));
    if (!chunk) {
      chunk = [];
      chunks.push(chunk);
    }
    chunk.push(n);
  }
  return chunks;
}

/** Admitted names whose proof model fails to build for a reason that is NOT a
 *  second binding of the name — a defect of its own, keyed
 *  `<Name>/<target>/<variant>`.  Each entry is a known bug: fixing it deletes
 *  the waiver, and a waiver whose model builds fails below as stale. */

/** One line of the per-name × target matrix, appended to
 *  LOOM_RESERVED_NAMES_REPORT when set. */
function report(line: string): void {
  console.log(`[reserved-proof] ${line}`);
  const file = process.env.LOOM_RESERVED_NAMES_REPORT;
  if (file) fs.appendFileSync(file, `${line}\n`);
}

const entries = RESERVED_TYPE_NAMES.filter((e) => !CASES || CASES.includes(e.name));

describe.skipIf(!ENABLED)("reserved type names — mutation proof", () => {
  afterAll(() => {
    stopGradleDaemon();
    fs.rmSync(workRoot, { recursive: true, force: true });
  }, 300_000);

  for (const leg of LEGS) {
    for (const variant of variantsFor(leg)) {
      it(`control: a ${variant} under a free name builds on ${leg}`, async () => {
        for (const contextModules of [false, true]) {
          const out = await generateAndBuild(
            leg,
            proofModel(leg, variant, ["ZqFree"], contextModules),
            false,
          );
          expect(out.ok, out.text.slice(0, 4000)).toBe(true);
        }
      }, 1_800_000);
    }
  }

  it.each(entries.map((e) => [e.name, e] as const))(
    "%s breaks every target it lists when the refusal is ignored",
    async (_name, entry) => {
      // Every leg a binding names must break: a .NET entry breaks on EF Core
      // and on Dapper alike, unless its binding names Dapper alone.
      const stale: string[] = [];
      for (const leg of LEGS.filter((l) => entry.bindings.some((b) => bindsOn(b, l)))) {
        let broke = false;
        for (const variant of variantsFor(leg)) {
          const out = await generateAndBuild(
            leg,
            proofModel(leg, variant, [entry.name], true),
            true,
          );
          if (out.ok) continue;
          report(`${entry.name}\t${leg}\t${variant}\t${out.stage}`);
          broke = true;
          break;
        }
        if (!broke) {
          report(`${entry.name}\t${leg}\t-\tbuilds`);
          stale.push(leg);
        }
      }
      expect(stale, `${entry.name}: the binding on these targets builds — it is stale`).toEqual([]);
    },
    3_600_000,
  );

  for (const leg of LEGS) {
    for (const variant of variantsFor(leg)) {
      it(`every admitted name, and every entry not binding on ${leg}, builds as a ${variant} on ${leg}`, async () => {
        // A table entry that binds nothing on this leg must build here too,
        // so each entry's targets are exact, not just sufficient.
        const unlisted = RESERVED_TYPE_NAMES.filter(
          (e) => !e.bindings.some((b) => bindsOn(b, leg)),
        ).map((e) => e.name);
        const names = [...new Set([...Object.values(ADMITTED).flat(), ...unlisted])]
          .filter((n) => !CASES || CASES.includes(n))
          .filter((n) => !PROOF_WAIVERS[`${n}/${leg}/${variant}`])
          .sort();
        // A chunk that breaks is halved until each broken name stands alone,
        // so the failure names the names, not a hundred suspects.
        const broken: string[] = [];
        const build = async (chunk: readonly string[]): Promise<boolean> => {
          const refused = chunk.some((n) => unlisted.includes(n));
          const out = await generateAndBuild(leg, proofModel(leg, variant, chunk), refused);
          if (out.ok) return false;
          let split = false;
          if (chunk.length > 1 && BISECT) {
            const half = Math.ceil(chunk.length / 2);
            const first = await build(chunk.slice(0, half));
            const second = await build(chunk.slice(half));
            // Two halves that each build mean the names break only together.
            split = first || second;
          }
          if (!split) {
            report(`${chunk.join(",")}\t${leg}\t${variant}\tadmitted-breaks-${out.stage}`);
            broken.push(`${chunk.join(", ")} breaks at ${out.stage}\n${out.text.slice(0, 1500)}`);
          }
          return true;
        };
        for (const chunk of admittedChunks(names, variant === "aggregate" ? 50 : 100)) {
          await build(chunk);
        }
        expect(broken, `${leg} ${variant}`).toEqual([]);
      }, 7_200_000);
    }
  }

  it.each(
    Object.keys(PROOF_WAIVERS).filter((k) => TARGETS.has(k.split("/")[1]!)),
  )("waiver %s still fails to build (else delete it)", async (key) => {
    const [name, leg, variant] = key.split("/") as [string, Leg, Variant];
    const out = await generateAndBuild(leg, proofModel(leg, variant, [name]), false);
    expect(out.ok, `${key}: builds now — delete the waiver`).toBe(false);
  }, 1_800_000);

  it("JAVA_LANG_TYPES matches the JDK's java.lang", () => {
    if (!TARGETS.has("java")) return;
    const javaHome = process.env.JAVA_HOME;
    expect(javaHome, "JAVA_HOME").toBeTruthy();
    const listing = execSync(`jimage list ${path.join(javaHome!, "lib", "modules")}`, {
      encoding: "utf8",
      maxBuffer: 1 << 28,
    });
    let mod = "";
    const found = new Set<string>();
    for (const line of listing.split("\n")) {
      const m = /^Module: (\S+)/.exec(line);
      if (m) mod = m[1]!;
      const c = /^\s*java\/lang\/([A-Z]\w*)\.class$/.exec(line);
      if (mod === "java.base" && c) found.add(c[1]!);
    }
    // The constant holds the public ones; every one must exist in the JDK.
    for (const n of JAVA_LANG_TYPES) expect(found.has(n), `java.lang.${n}`).toBe(true);
  });

  it("PYTHON_BUILTIN_TYPES matches the interpreter", () => {
    if (!TARGETS.has("python")) return;
    const out = execSync(
      `python3 -c "import builtins; print(' '.join(sorted(n for n in dir(builtins) if n[:1].isupper())))"`,
      { encoding: "utf8" },
    );
    const fromPy = out
      .trim()
      .split(/\s+/)
      .filter((n) => !["True", "False", "None"].includes(n));
    expect([...PYTHON_BUILTIN_TYPES].sort()).toEqual(fromPy.sort());
  });
});
