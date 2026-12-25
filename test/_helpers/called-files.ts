import type { Body } from "./node-calls.js";
import { nodeAppsOf } from "./node-gate-sites.js";

const within = (inner: Body, outer: Body): boolean =>
  inner.file === outer.file && inner.node.pos >= outer.node.pos && inner.node.end <= outer.node.end;

/** The generated text a request can reach, joined.  A node backend's functions
 *  that nothing calls are left out: a gate or a refusal found only in one
 *  protects nothing.  Other backends' files are joined whole. */
export function calledText(files: ReadonlyMap<string, string>): string {
  const out = new Map(files);
  for (const app of nodeAppsOf(files)) {
    // A class nobody constructs may still have a member somebody calls.
    const reached = app.bodies.filter((b) => app.reached(b));
    const dead = app.bodies.filter(
      (b) => b.label !== "" && !app.reached(b) && !reached.some((r) => within(r, b)),
    );
    const outermost = dead.filter((b) => !dead.some((d) => d !== b && within(b, d)));
    // From the end of a file up, so no cut moves the next one.
    for (const b of outermost.sort((x, y) => y.node.pos - x.node.pos)) {
      const at = app.root + b.file;
      const text = out.get(at)!;
      out.set(at, text.slice(0, b.node.getStart()) + text.slice(b.node.end));
    }
  }
  return [...out.values()].join("\n\n");
}
