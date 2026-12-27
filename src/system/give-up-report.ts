// Surfacing the walker's give-ups as real diagnostics.
//
// `src/generator/_walker/give-up.ts` made every unrenderable construct carry a
// sentinel AND a `loom.*` code, and its header names the half it could not do
// from inside an emitter:
//
//   "The remaining half — SURFACING those codes as `ddd generate` warnings —
//    lives outside this tree (`src/system/`), and is the follow-on this drain
//    unblocks rather than something an emitter can do from here."
//
// This is that half.  Until it existed, the information was WRITTEN INTO THE
// OUTPUT and reported nowhere: a `ui` scaffolding a subdomain its target
// backend does not host emitted pages whose body is
//
//     { /* unrendered: [loom.method-call-unresolved-receiver] … */ undefined.data.items.map(…) }
//
// — a guaranteed `TypeError` on first render — while `ddd parse` and
// `ddd generate system` both answered `0 error(s), 0 warning(s)` (F-019).  The
// generator knew, named the condition, and wrote the code into a comment
// three characters from the defect; nothing lifted it.
//
// On a ui that takes new rendering (React on the `shadcn` pack) every give-up
// is an ERROR: the author wrote something the page does not show, so the model
// is refused until the missing piece renders.  A frozen ui takes no new
// rendering, so most of its give-ups are WARNINGS — honest degradation that
// still compiles — and only code that cannot run is an error.

import { diagMessage } from "../diagnostics/messages.js";
import { pageEmitPath } from "../generator/_frontend/page-identity.js";
import { GIVE_UP_RE, GIVE_UP_SENTINEL } from "../generator/_walker/give-up.js";
import type { DeclaredSystemIR, DeployableIR, EnrichedLoomModel } from "../ir/types/loom-ir.js";
import { mountedUis } from "../ir/validate/checks/ui-framework-checks.js";
import { frozenUiTarget } from "../platform/frozen-ui.js";
import { parseBuiltinDesignRef } from "../util/builtin-formats.js";
import { serviceSlug } from "../util/service-slug.js";

/** One give-up the walker rendered into an emitted file. */
export interface GiveUpReport {
  /** Emitted path, relative to the output directory. */
  readonly path: string;
  /** 1-based line within that file. */
  readonly line: number;
  /** The `loom.*` code the walker named. */
  readonly code: string;
  /** The emission-site prose that follows the code. */
  readonly text: string;
  /** Whether the file belongs to a ui that takes new rendering. */
  readonly live: boolean;
}

/** Every give-up in an emitted file map, in path then line order.
 *
 *  Scans the OUTPUT rather than instrumenting the walkers, because there are
 *  seven `WalkerTarget`s and three
 *  more give-up sites that build their own comment syntax.  A collector
 *  threaded through all ten would be ten places to forget; the sentinel is
 *  already in the text, and `walker-give-up-routing.test.ts` pins that it
 *  cannot be bypassed.
 *
 *  `liveDirs` are the output folders of the deployables whose ui takes new
 *  rendering. */
export function collectGiveUps(
  files: ReadonlyMap<string, string>,
  liveDirs: ReadonlySet<string> = new Set(),
): GiveUpReport[] {
  const out: GiveUpReport[] = [];
  // One global matcher per scan; `GIVE_UP_RE` itself is not global (callers
  // match single lines with it), so re-wrap rather than mutate the shared one.
  const re = new RegExp(GIVE_UP_RE.source, "g");
  for (const path of [...files.keys()].sort()) {
    const text = files.get(path)!;
    // Cheap reject first — most emitted files carry no give-up at all, and the
    // scan runs over every file of every generated project.
    if (!text.includes(GIVE_UP_SENTINEL)) continue;
    const live = liveDirs.has(path.split("/")[0]!);
    text.split("\n").forEach((lineText, i) => {
      re.lastIndex = 0;
      for (const m of lineText.matchAll(re)) {
        out.push({
          path,
          line: i + 1,
          code: `loom.${m[1]!}`,
          text: trimToCommentEnd(m[2] ?? ""),
          live,
        });
      }
    });
  }
  return out;
}

/** The uis `d` mounts that take new rendering: a live framework on a live
 *  built-in pack.  What a custom pack leaves out is its author's. */
function liveUis(sys: DeclaredSystemIR, d: DeployableIR) {
  if (!d.design || !parseBuiltinDesignRef(d.design)) return [];
  return mountedUis(sys, d).filter(({ fw }) => !frozenUiTarget(fw, d));
}

/** Everything the frontends did not render: the walkers' give-ups, and each
 *  page of a live ui that got no file because its body is no page element. */
export function unrenderedIn(
  loom: EnrichedLoomModel,
  files: ReadonlyMap<string, string>,
): GiveUpReport[] {
  const liveDirs = new Set<string>();
  const missing: GiveUpReport[] = [];
  for (const sys of loom.systems) {
    for (const d of sys.deployables) {
      const dir = serviceSlug(d.name);
      for (const { ui } of liveUis(sys, d)) {
        liveDirs.add(dir);
        for (const page of ui.pages) {
          const module = `/${pageEmitPath(page)}`;
          if (
            !page.body ||
            [...files.keys()].some((f) => f.startsWith(`${dir}/`) && f.endsWith(module))
          )
            continue;
          missing.push({
            path: `${dir}${module}`,
            line: 1,
            code: "loom.unknown-page-element",
            text: diagMessage("loom.unknown-page-element#page-body", { page: page.name }),
            live: true,
          });
        }
      }
    }
  }
  return [...collectGiveUps(files, liveDirs), ...missing];
}

/** Give-up codes whose emitted output CANNOT RUN, as opposed to running in a
 *  degraded shape: an error on a frozen ui too.
 *
 *  `loom.method-call-unresolved-receiver` renders the receiver as the literal
 *  `undefined`, so the page emits `undefined.data.items.map(...)` and throws on
 *  first render.  `loom.page-ref-unreachable`, by contrast, renders a COMMENT
 *  where a form would be: the page mounts without that form, a warning there. */
export const NON_RUNNING_GIVE_UPS: ReadonlySet<string> = new Set([
  "loom.method-call-unresolved-receiver",
]);

/** Split a give-up scan into the two severities: every give-up of a live ui is
 *  an error, and on a frozen one only code that cannot run. */
export function partitionGiveUps(reports: readonly GiveUpReport[]): {
  errors: GiveUpReport[];
  warnings: GiveUpReport[];
} {
  const errors: GiveUpReport[] = [];
  const warnings: GiveUpReport[] = [];
  for (const r of reports) (r.live || NON_RUNNING_GIVE_UPS.has(r.code) ? errors : warnings).push(r);
  return { errors, warnings };
}

/** The give-up's prose, cut at whatever closes the comment it lives in.
 *
 *  `GIVE_UP_RE` captures to end of line, which is right for a scanner asking
 *  "is there a give-up here" and wrong for a DIAGNOSTIC: the walkers inline
 *  these comments mid-expression, so the raw capture drags the rest of the
 *  emitted line along —
 *
 *    receiver did not resolve * / undefined.data.items.map((row) => (
 *
 *  and a reader cannot tell the compiler's sentence from the code beside it.
 *  Each target closes its comments differently (`* /` in TSX/Dart/F#,
 *  `--%>` and `%>` in HEEx, `-->` in markup), so cut at the earliest of them. */
function trimToCommentEnd(raw: string): string {
  const ends = ["*/", "-->", "--%>", "%>"];
  let cut = raw.length;
  for (const e of ends) {
    const at = raw.indexOf(e);
    if (at >= 0 && at < cut) cut = at;
  }
  return raw.slice(0, cut).trim();
}
