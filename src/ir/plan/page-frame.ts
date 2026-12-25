// Which `frame:` wraps a page — one answer for every frontend.
//
// A frame applies to the pages below its scope: the ui's own frame to every
// page, an area's frame to the pages inside that area and its sub-areas,
// replacing the inherited one.  The nearest declaring scope wins, so a page
// in `area Kiosk { frame: none … }` renders bare even under a ui frame.

import type { FrameIR, PageIR, SubframeIR, UiIR } from "../types/loom-ir.js";

/** The frame clause that applies to `page`, or undefined when no scope above
 *  the page declares one.  A clause with neither `markup` nor `externPath` is
 *  `frame: none`. */
export function frameOfPage(ui: UiIR, page: Pick<PageIR, "area">): FrameIR | undefined {
  const area = page.area ?? [];
  let best: FrameIR | undefined;
  for (const frame of ui.frames ?? []) {
    if (frame.area.length > area.length) continue;
    if (!frame.area.every((seg, i) => area[i] === seg)) continue;
    if (!best || frame.area.length > best.area.length) best = frame;
  }
  return best;
}

/** Whether the ui draws its own frame, in place of the generated shell: a
 *  `frame:` on the ui itself.  Nothing then renders the shell's sidebar or its
 *  sign-out control. */
export function replacesShell(ui: Pick<UiIR, "frames">): boolean {
  return (ui.frames ?? []).some((f) => f.area.length === 0);
}

/** The frame key a generator names a frame by: `""` for the ui's own frame,
 *  the area path joined by `_` for an area's. */
export function frameKey(frame: FrameIR): string {
  return frame.area.join("_");
}

/** What a frame is: `Frame { … }` markup, a hand-written module, or `none`. */
export function frameForm(frame: FrameIR): "markup" | "extern" | "none" {
  if (frame.markup) return "markup";
  return frame.externPath === undefined ? "none" : "extern";
}

/** The key naming an extern frame's hatch file: `<Ui>.frame` for the ui's
 *  own, `<Ui>.<area path>.frame` for an area's. */
export function externFrameOwner(ui: Pick<UiIR, "name">, frame: FrameIR): string {
  return [ui.name, ...frame.area, "frame"].join(".");
}

/** The sub-frames `page` renders in, outermost first: every `subframe:` of the
 *  page's area and its ancestor areas, inside the frame `frameOfPage` chose.  A
 *  `frame:` (or `frame: none`) declared below an ancestor's `subframe:` replaces
 *  everything inherited from above it, that sub-frame included. */
export function subframesOfPage(ui: UiIR, page: Pick<PageIR, "area">): SubframeIR[] {
  const area = page.area ?? [];
  const within = (scope: readonly string[]): boolean =>
    scope.length <= area.length && scope.every((seg, i) => area[i] === seg);
  const reset = frameOfPage(ui, page)?.area.length ?? 0;
  return (ui.subframes ?? [])
    .filter((sub) => within(sub.area) && sub.area.length > reset)
    .sort((a, b) => a.area.length - b.area.length);
}

/** The key a generator names a sub-frame by: its area path joined by `_`. */
export function subframeKey(sub: SubframeIR): string {
  return sub.area.join("_");
}
