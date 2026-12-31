// Holds D-MASK-FLOW (docs/decisions/D-MASK-FLOW.md).
// Mask-point census: where `mask unless` applies is decided once, in the plan.
//
// `entrySurface` gives each entry the places a value it answers with leaves
// the service (`Entry.maskPoints`, `src/ir/plan/mask-points.ts`); that every
// `always` entry names one and every `none` entry names none is checked by the
// sweep in `route-scope-census.test.ts`.  This file holds the readers:
//
//   readers   every file that reads a field's mask predicate is listed in
//             `READERS` with what it does with it.  Which VALUES are hidden is
//             the label flow's answer (`src/ir/enrich/mask-flow.ts`): a file
//             that works it out from the masked fields and a walk of its own
//             sees only the shapes its author thought of.  A new reader fails
//             here until it says why it needs the predicate itself.  No
//             emitter is one: `FieldIR` and `WireField` do not carry the
//             predicate outside `src/ir/` (`src/ir/types/lowered.ts`), so
//             `tsc` refuses the read, and an emitter is handed the predicate by
//             the plan (`seenWhen`) or asks only whether there is one
//             (`declaresMask`, `wireMaskable`).  Frozen emitters are outside
//             the scan.
//   rendered  every mask-point kind has, in `RENDERERS`, the emitter files that
//             redact it on the live backends, with
//             the post-freeze construct every frozen one refuses it under
//             (`src/util/post-freeze-constructs.ts`), or a dated deferral
//             naming the issue that owns the gap.  A deferral expires.
//
// The comparison is on comment-stripped text, so prose never counts.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { MaskPointKind } from "../../src/ir/plan/mask-points.js";
import { backendPlatformNames, factsFor } from "../../src/platform/metadata.js";
import {
  POST_FREEZE_CONSTRUCTS,
  type PostFreezeConstruct,
} from "../../src/util/post-freeze-constructs.js";
import { expectReach } from "../_helpers/census-reach.js";
import { REPO_ROOT } from "../_helpers/ddd-corpus.js";
import { liveSourceFiles } from "../_helpers/live-sources.js";

const SCANNED = ["src/conformance", "src/generator", "src/ir", "src/platform", "src/system"];

/** A deferral may not be parked further out than this. */
const MAX_DEFERRAL_DAYS = 180;

type Waiver = { deferred: string; reviewUntil: string; blockedBy: string };

/** Rendered on the live backends only; every frozen one refuses the path
 *  with `loom.target-frozen-unsupported` under `refusedOnFrozen`. */
type LiveRenderers = { live: readonly string[]; refusedOnFrozen: PostFreezeConstruct };

/** A read of the predicate: off a lowered node, or through the plan's
 *  functions that answer it. */
const READS_MASK =
  /\.maskUnless\b|\bfieldMask\b|\bwireMask\b|\bmaskedWireFields\b|\bcarriesFieldMask\b/;

/** What a file does with a field's mask. */
type ReaderRole =
  /** Turns declared masks into the labels, gates and points others ask for. */
  | "flow"
  /** Hands the declaration on: lowering, a wire record, a list of bodies. */
  | "carries"
  /** Checks or reports the declaration itself, not where a value goes. */
  | "declaration"
  /** Probes a generated system for the promise. */
  | "probes";

const READERS: Readonly<Record<string, ReaderRole>> = {
  "src/conformance/sweep-facts.ts": "probes",
  "src/ir/enrich/enrichments.ts": "carries",
  "src/ir/enrich/mask-gates.ts": "flow",
  "src/ir/enrich/mask-members.ts": "flow",
  "src/ir/enrich/projection-read-masks.ts": "flow",
  "src/ir/lower/lower-members.ts": "carries",
  "src/ir/plan/cache.ts": "declaration",
  "src/ir/plan/history-actor.ts": "flow",
  "src/ir/plan/mask-filters.ts": "flow",
  "src/ir/util/mask-of.ts": "carries",
  "src/ir/plan/mask-points.ts": "flow",
  "src/ir/enrich/mask-scope.ts": "flow",
  "src/ir/plan/mask-stores.ts": "flow",
  "src/ir/plan/mask-unique.ts": "declaration",
  "src/ir/plan/promises.ts": "declaration",
  "src/ir/plan/repo-polymorphic.ts": "declaration",
  "src/ir/plan/projection-mask-reads.ts": "flow",
  "src/ir/plan/sensitive-values.ts": "flow",
  "src/ir/plan/served-rows.ts": "flow",
  "src/ir/util/audit-history.ts": "carries",
  "src/ir/util/bodies.ts": "carries",
  "src/ir/util/declared-response.ts": "carries",
  "src/ir/util/model-exprs.ts": "carries",
  "src/ir/util/response-wire.ts": "carries",
  "src/ir/util/sortable-fields.ts": "declaration",
  "src/ir/validate/checks/frozen-target-checks.ts": "declaration",
  "src/ir/validate/checks/mask-sink-checks.ts": "declaration",
  "src/ir/validate/checks/principal-guard-checks.ts": "declaration",
  "src/ir/validate/checks/resource-op-positions.ts": "declaration",
  "src/ir/validate/checks/sensitivity-checks.ts": "declaration",
  "src/ir/validate/checks/storage-inheritance-checks.ts": "declaration",
  "src/ir/validate/checks/target-capability-checks.ts": "declaration",
  "src/ir/validate/checks/tenant-scope-checks.ts": "declaration",
};

interface Readers {
  readonly readers: readonly string[];
  /** The backends that show the point unmasked, with the reason. */
  readonly unmasked?: Readonly<Record<string, string>>;
}

/** Every mask-point kind, with the files redacting it or the deferral that
 *  owns its gap.  A deferral marks a path that leaves the service with no
 *  runtime mask: phase ⑦ refuses the masked cases (`loom.mask-flow`). */
const RENDERERS: Readonly<Record<MaskPointKind, Readers | LiveRenderers | Waiver>> = {
  response: {
    readers: ["src/generator/typescript/aggregate-wire.ts"],
  },
  history: {
    unmasked: { node: "a history is shown as recorded, under the gate of `read AuditEntry`" },
    readers: [],
  },
  projectionSource: {
    deferred:
      "a query-time projection's source rows go out with no mask; phase ⑦ refuses a masked one",
    reviewUntil: "2027-03-31",
    blockedBy: "#6568",
  },
  projectionJoin: {
    live: ["src/platform/hono/shared/projection-query-routes-builder.ts"],
    refusedOnFrozen: "read:producerPolicy@projection",
  },
  projectionRows: {
    live: ["src/platform/hono/shared/projection-builder.ts"],
    refusedOnFrozen: "mask:projectionRow@projection",
  },
  workflowInstance: {
    deferred:
      "a workflow's instance rows go out with no mask; phase ⑦ refuses a masked state field " +
      "(`loom.workflow-state-mask`)",
    reviewUntil: "2027-03-31",
    blockedBy: "#6568",
  },
  eventStream: {
    live: ["src/generator/typescript/event-stream-read.ts"],
    refusedOnFrozen: "read:eventStream@queryHandler",
  },
  deadLetter: {
    live: ["src/generator/typescript/emit/stored-event.ts"],
    refusedOnFrozen: "aggregate:builtin@context",
  },
  eventFrame: {
    deferred: "live-event frames relay the event with no mask; phase ⑦ refuses a masked one",
    reviewUntil: "2027-03-31",
    blockedBy: "#6568",
  },
};

/** What a renderer must read: the redaction plan of the record it serializes,
 *  or the predicate of a plan's `ReadMask` (`seenWhen`). */
const REDACTS =
  /\bresponseMaskPlan\b|\bmaskUnless\b|\bmaskedHistoryFields\b|\bprojectionRowMasks\b|\bseenWhen\b|\beventPayloadMasks\b/;

/** The points that answer a stored event, whose renderers also leave out the
 *  fields no read discloses. */
const STORED_EVENT_POINTS: readonly MaskPointKind[] = ["eventStream", "deadLetter"];
const LEAVES_OUT = /\beventHiddenFields\b|\bforApiRead\b/;

/** What a live emitter reads a stored event for. */
type StoredEventReader =
  /** Rebuilds the row or the state its events describe. */
  | "folds"
  /** Hands the event to its listener. */
  | "delivers"
  /** Answers a caller: a mask point's renderer. */
  | "answers";

/** Emitted code that reads a stored event: an event log's row (`rowToEvent`,
 *  written out or by the name of a context's own reader; `r.data`), an outbox row's
 *  `payload`, or a column of one. */
const READS_STORED_EVENT =
  /\browToEvent\}?\(|\b(?:row|message)\.payload\b|\beventPayloadMasks\(\{ events \}\)/;

/** Every live emitter that reads a stored event.  The list may only shrink,
 *  towards one shared reader that answers a caller, beside the folds and the
 *  delivery. */
const STORED_EVENT_READERS: Readonly<Record<string, StoredEventReader>> = {
  "src/generator/typescript/emit/mikroorm-event-sourced.ts": "folds",
  "src/generator/typescript/emit/stored-event.ts": "answers",
  "src/generator/typescript/event-stream-read.ts": "answers",
  "src/generator/typescript/repository-eventsourced-builder.ts": "folds",
  "src/platform/hono/shared/outbox-store-builder.ts": "delivers",
  "src/platform/hono/shared/workflow/outbox.ts": "delivers",
  "src/platform/hono/shared/workflow-eventsourced-builder.ts": "folds",
};

/** The backends that take new rendering. */
const LIVE_BACKENDS = backendPlatformNames().filter((p) => factsFor(p)?.frozen === false);

/** The file's text with comments blanked, so prose is not code. */
function code(rel: string): string {
  return fs
    .readFileSync(path.join(REPO_ROOT, rel), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

function waiverProblem(w: Waiver, today: Date): string {
  if (w.deferred.trim() === "") return "a deferral needs a reason";
  if (!/^#\d+$/.test(w.blockedBy)) return `blockedBy "${w.blockedBy}" is not an issue`;
  const due = Date.parse(`${w.reviewUntil}T23:59:59Z`);
  if (Number.isNaN(due)) return `reviewUntil "${w.reviewUntil}" is not a date`;
  if (due < today.getTime()) return `the deferral expired on ${w.reviewUntil}`;
  if ((due - today.getTime()) / 86_400_000 > MAX_DEFERRAL_DAYS) {
    return `reviewUntil ${w.reviewUntil} is past the ${MAX_DEFERRAL_DAYS}-day cap`;
  }
  return "";
}

describe("mask-point census: the plan decides where masks apply", () => {
  it("readers: every file reading a field's mask says what for", () => {
    const files = SCANNED.flatMap(liveSourceFiles);
    expectReach("source files", files.length, 910);
    const readers = files.filter((f) => READS_MASK.test(code(f)));
    expect(
      readers.filter((f) => !(f in READERS)),
      "ask the label flow or the plan (`labelOf`, `maskedMembersRead`, `responseMaskedFields`), " +
        "or list the file in READERS with its role",
    ).toEqual([]);
    expect(
      Object.keys(READERS).filter((f) => !readers.includes(f)),
      "listed, but reads no mask: delete the entry",
    ).toEqual([]);
  });

  it("readers: no live file outside src/ir/ names the field", () => {
    // The type refuses `field.maskUnless`; an emitter that declares the member
    // on a type of its own could still destructure it, so the bare name is
    // refused too.
    const files = SCANNED.filter((d) => d !== "src/ir").flatMap(liveSourceFiles);
    expectReach("live files outside src/ir/", files.length, 100);
    expect(
      files.filter((f) => /\bmaskUnless\b/.test(code(f))),
      "take the predicate from the plan (`seenWhen`) or ask `declaresMask` / `wireMaskable`",
    ).toEqual([]);
  });

  it("rendered: every mask-point kind has a renderer on every live backend or a live deferral", () => {
    const today = new Date();
    const problems: string[] = [];
    for (const [kind, r] of Object.entries(RENDERERS) as [
      MaskPointKind,
      (typeof RENDERERS)[MaskPointKind],
    ][]) {
      if ("deferred" in r) {
        const p = waiverProblem(r, today);
        if (p) problems.push(`${kind}: ${p}`);
        continue;
      }
      if ("live" in r) {
        if (r.live.length !== LIVE_BACKENDS.length) {
          problems.push(`${kind}: ${r.live.length} readers, not one per live backend`);
        }
        if (!POST_FREEZE_CONSTRUCTS.includes(r.refusedOnFrozen)) {
          problems.push(`${kind}: ${r.refusedOnFrozen} is not a post-freeze construct`);
        }
      } else if (r.readers.length + Object.keys(r.unmasked ?? {}).length !== LIVE_BACKENDS.length) {
        problems.push(`${kind}: ${r.readers.length} readers, not one per backend that masks`);
      }
      for (const f of "live" in r ? r.live : r.readers) {
        if (!fs.existsSync(path.join(REPO_ROOT, f))) problems.push(`${kind}: ${f} does not exist`);
        else if (!REDACTS.test(code(f))) problems.push(`${kind}: ${f} renders no redaction`);
        else if (STORED_EVENT_POINTS.includes(kind) && !LEAVES_OUT.test(code(f))) {
          problems.push(`${kind}: ${f} answers the fields no read discloses`);
        }
      }
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("stored events: every live emitter that reads one says what for", () => {
    const files = ["src/generator/typescript", "src/platform/hono"].flatMap(liveSourceFiles);
    expectReach("live emitters", files.length, 100);
    const readers = files.filter((f) => READS_STORED_EVENT.test(code(f)));
    expect(
      readers,
      "a reader that answers a caller is a mask point's renderer; list it with its role",
    ).toEqual(Object.keys(STORED_EVENT_READERS).sort());
    const answering = STORED_EVENT_POINTS.flatMap((kind) => {
      const r = RENDERERS[kind];
      return "live" in r ? r.live : [];
    });
    expect(
      Object.keys(STORED_EVENT_READERS).filter((f) => STORED_EVENT_READERS[f] === "answers"),
    ).toEqual(answering.sort());
  });
});
