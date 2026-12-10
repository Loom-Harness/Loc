// Which `frame:` wraps a page — one answer for every frontend.
//
// A frame applies to the pages below its scope: the ui's own frame to every
// page, an area's frame to the pages inside that area and its sub-areas,
// replacing the inherited one.  The nearest declaring scope wins, so a page
// in `area Kiosk { frame: none … }` renders bare even under a ui frame.

import type { FrameIR, PageIR, UiIR } from "../types/loom-ir.js";

/** The frame clause that applies to `page`, or undefined when no scope above
 *  the page declares one.  A clause without `markup` is `frame: none`. */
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

/** The frame key a generator names a frame by: `""` for the ui's own frame,
 *  the area path joined by `_` for an area's. */
export function frameKey(frame: FrameIR): string {
  return frame.area.join("_");
}
