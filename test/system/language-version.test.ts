// The frozen-corpus gate: a breaking language change needs a version bump.
//
// A breaking change is a model that validated under version N and either stops
// validating, or whose reference contract `ddd diff` classes
// `breaking-for-clients` or whose schema it classes `breaking-for-data`, or
// whose hand-written files on node (an extern body, an adapter, a fake) are
// asked for another signature.  The
// corpus that judges it is the shipped models plus the surface fixture set
// (`test/_helpers/language-corpus.ts`), snapshotted at each cut into
// `test/language-corpus/v<N>/` with its reference artefacts.
//
// Against each snapshot vK:
//   * K = LANGUAGE_VERSION      — every frozen model validates and is
//                                 compatible; a failure is "breaking change
//                                 without a version bump".  The one exception:
//                                 a refusal of a model whose generated app
//                                 never built, listed in
//                                 `test/language-corpus/never-built.json`.
//   * K = LANGUAGE_VERSION - 1  — a failure must be listed, by root path, in
//                                 `docs/versions/<LANGUAGE_VERSION>.md`.
//   * older                     — not judged; the clean break is behind it.
//   * newer                     — a snapshot from a version this toolchain does
//                                 not compile: refused.
// A snapshot is immutable: its manifest holds every file's digest, and the
// manifest's own digest is pinned in `FROZEN_MANIFESTS` below.
//
// Pre-release (no snapshot of the current version): every live corpus model
// validates, and the corpus's reach over the grammar and the stdlib matches the
// committed gap register `test/language-corpus/census-gaps.json` exactly.  At
// the cut the register is empty.
//
// Local commands:
//   take the cut's snapshot  LOOM_LANGUAGE_CORPUS_CUT=1 npx vitest run test/system/language-version.test.ts
//   re-record the gaps       LOOM_LANGUAGE_CORPUS_CENSUS_UPDATE=1 npx vitest run test/system/language-version.test.ts
//   judge a scratch corpus   LOOM_LANGUAGE_CORPUS_DIR=<dir> …

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { LANGUAGE_VERSION } from "../../src/util/toolchain-version.js";
import {
  addReach,
  breakingChanges,
  CORPUS_DIR,
  corpusRoots,
  emptyReach,
  loadModel,
  type Manifest,
  type ModelReferences,
  REPO_ROOT,
  type SurfaceGaps,
  sha256,
  snapshotDir,
  snapshotFiles,
  snapshotVersions,
  surfaceGaps,
  takeSnapshot,
} from "../_helpers/language-corpus.js";
import { brokenSeams, type SeamSignatures, seamSignatures } from "../_helpers/seam-signatures.js";

/** The sha256 of each committed snapshot's `manifest.json`.  A cut adds its
 *  entry; nothing edits one. */
const FROZEN_MANIFESTS: Record<number, string> = {
  1: "c0affc257f62112ba56b6487b5849091dd4c4f79b3c79cd72688979e4692e310",
};

const CUT = process.env.LOOM_LANGUAGE_CORPUS_CUT === "1";
const CENSUS_UPDATE = process.env.LOOM_LANGUAGE_CORPUS_CENSUS_UPDATE === "1";
const GAPS_FILE = path.join(CORPUS_DIR, "census-gaps.json");
/** Frozen models a release of their own version may refuse, by root path: the
 *  app generated from the model never built, so no running system loses
 *  anything.  `code` is the diagnostic that refuses it, `build` the first error
 *  the generated app's build gave, `issue` where both were shown.  Only the
 *  refusal is excused: a changed contract, schema or signature is not. */
interface NeverBuilt {
  readonly code: string;
  readonly build: string;
  readonly issue: string;
}
const NEVER_BUILT_FILE = path.join(CORPUS_DIR, "never-built.json");
const neverBuilt = (): Record<string, NeverBuilt> =>
  fs.existsSync(NEVER_BUILT_FILE)
    ? (JSON.parse(fs.readFileSync(NEVER_BUILT_FILE, "utf8")) as Record<string, NeverBuilt>)
    : {};

/** A scratch corpus has no pinned manifests. */
const SCRATCH = process.env.LOOM_LANGUAGE_CORPUS_DIR !== undefined;

/** Why a frozen model fails the current toolchain, or `[]`. */
async function judge(dir: string, root: string, excused?: NeverBuilt): Promise<string[]> {
  const loaded = await loadModel(path.join(dir, "models", root));
  if (excused) {
    const refusals = loaded.errors.filter((e) => e.startsWith(`${excused.code}: `));
    if (refusals.length === 0)
      return [`never-built.json excuses ${excused.code}, which does not refuse it: drop the entry`];
    return loaded.errors.filter((e) => !refusals.includes(e)).map((e) => `does not validate: ${e}`);
  }
  if (loaded.errors.length > 0 || !loaded.loom)
    return loaded.errors.map((e) => `does not validate: ${e}`);
  const refs = JSON.parse(
    fs.readFileSync(path.join(dir, "references", `${root}.json`), "utf8"),
  ) as ModelReferences;
  const seamsFile = path.join(dir, "seams", `${root}.json`);
  const seams = fs.existsSync(seamsFile)
    ? brokenSeams(
        await seamSignatures(loaded.loom),
        JSON.parse(fs.readFileSync(seamsFile, "utf8")) as SeamSignatures,
      )
    : [];
  return [...breakingChanges(loaded.loom, refs), ...seams];
}

describe.skipIf(!CUT)("language corpus: the cut", () => {
  it(`takes the snapshot of version ${LANGUAGE_VERSION}`, { timeout: 1_800_000 }, async () => {
    const { manifest, skipped, gaps } = await takeSnapshot();
    const digest = sha256(
      fs.readFileSync(path.join(snapshotDir(LANGUAGE_VERSION), "manifest.json")),
    );
    console.log(
      `v${LANGUAGE_VERSION}: ${manifest.roots.length} roots; left out: ${skipped.join(", ") || "none"}\n` +
        `pin in FROZEN_MANIFESTS: ${LANGUAGE_VERSION}: "${digest}"`,
    );
    expect(manifest.roots.length).toBeGreaterThan(0);
    expect(gaps, "a cut's corpus reaches every grammar rule, keyword and stdlib name").toEqual({
      rules: [],
      keywords: [],
      stdlib: [],
    });
  });
});

describe.skipIf(CUT)("language corpus: frozen snapshots", () => {
  const versions = snapshotVersions();

  it("holds no snapshot of a version this toolchain does not compile yet", () => {
    expect(versions.filter((v) => v > LANGUAGE_VERSION)).toEqual([]);
  });

  for (const version of versions) {
    const dir = snapshotDir(version);
    const manifest = JSON.parse(
      fs.readFileSync(path.join(dir, "manifest.json"), "utf8"),
    ) as Manifest;

    it.skipIf(SCRATCH)(`v${version} is immutable`, () => {
      expect(
        sha256(fs.readFileSync(path.join(dir, "manifest.json"))),
        "the manifest's pinned digest",
      ).toBe(FROZEN_MANIFESTS[version]);
      expect(snapshotFiles(dir)).toEqual(Object.keys(manifest.digests).sort());
      for (const [file, digest] of Object.entries(manifest.digests)) {
        expect(sha256(fs.readFileSync(path.join(dir, file))), file).toBe(digest);
      }
    });

    if (version < LANGUAGE_VERSION - 1) continue;

    it(`v${version}: every frozen model still validates and is compatible`, {
      timeout: 900_000,
    }, async () => {
      const failures: string[] = [];
      const excused = version === LANGUAGE_VERSION ? neverBuilt() : {};
      expect(
        Object.entries(excused)
          .filter(
            ([root, e]) =>
              !manifest.roots.includes(root) ||
              !/^loom\.[\w-]+$/.test(e.code) ||
              !e.build ||
              !/^#\d+$/.test(e.issue),
          )
          .map(([root]) => root),
        "each never-built.json entry names a frozen root, its loom.* code, the build error and an issue",
      ).toEqual([]);
      for (const root of manifest.roots) {
        const why = await judge(dir, root, excused[root]);
        if (why.length > 0) failures.push(`${root}\n    ${why.slice(0, 5).join("\n    ")}`);
      }
      if (version === LANGUAGE_VERSION) {
        expect(failures, "breaking change without a version bump").toEqual([]);
      } else {
        const changes = path.join(REPO_ROOT, "docs/versions", `${LANGUAGE_VERSION}.md`);
        expect(
          fs.existsSync(changes),
          `docs/versions/${LANGUAGE_VERSION}.md lists the changes`,
        ).toBe(true);
        const text = fs.existsSync(changes) ? fs.readFileSync(changes, "utf8") : "";
        expect(
          failures.filter((f) => !text.includes(f.split("\n")[0] ?? f)),
          `every model the break reaches is listed in docs/versions/${LANGUAGE_VERSION}.md`,
        ).toEqual([]);
      }
    });
  }
});

describe.skipIf(CUT || snapshotVersions().includes(LANGUAGE_VERSION))(
  `language corpus: pre-release of version ${LANGUAGE_VERSION}`,
  () => {
    it("every live corpus model validates, and the corpus reaches the surface the gap register says", {
      timeout: 900_000,
    }, async () => {
      const reach = emptyReach();
      const failures: string[] = [];
      for (const root of corpusRoots(REPO_ROOT)) {
        const loaded = await loadModel(path.join(REPO_ROOT, root));
        if (loaded.outOfV1) continue;
        if (loaded.errors.length > 0) failures.push(`${root}: ${loaded.errors[0]}`);
        for (const model of loaded.models) addReach(reach, model);
      }
      expect(failures, "corpus models that do not validate").toEqual([]);

      const gaps = surfaceGaps(reach);
      if (CENSUS_UPDATE) fs.writeFileSync(GAPS_FILE, `${JSON.stringify(gaps, null, 2)}\n`);
      const recorded = JSON.parse(fs.readFileSync(GAPS_FILE, "utf8")) as SurfaceGaps;
      expect(
        gaps,
        "the corpus's reach changed. A NEW gap is surface no shipped model or surface fixture reaches: add it to " +
          "test/language-corpus/surface/. A CLOSED gap is reached now: re-record the register (the ratchet).",
      ).toEqual(recorded);
    });
  },
);
