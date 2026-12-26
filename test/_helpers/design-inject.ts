// Rewrites the `design:` of an example's web frontend to the pack under test.
// A cell of a pack sweep names a SPECIFIC pack version, so the web
// deployable's own `design:` is replaced in place: the first `platform: web`
// deployable that states one, else the first `platform: web` deployable gains
// the clause.
// A backend's `design:` (the LiveView host's pack) is never touched.
// A pack that is frozen refuses `pages(of: …)`, so a ui it now renders gets the
// `scaffold(…)` form (`frozenPages`).

import { frozenPages } from "./live-pages.js";

function blockEnd(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return i;
  }
  return src.length - 1;
}

/** `src` with its web frontend's `design:` set to `"<qualified>"`. */
export function injectDesign(src: string, qualified: string): string {
  return frozenPages(withDesign(src, qualified));
}

function withDesign(src: string, qualified: string): string {
  const slot = /(\bdesign:\s*)(?:"[^"]*"|\w+)/;
  const heads = [...src.matchAll(/\bdeployable\s+(\w+)\s*\{/g)];
  for (const head of heads) {
    const open = head.index + head[0].length - 1;
    const close = blockEnd(src, open);
    const block = src.slice(open, close + 1);
    if (/\bplatform:\s*web\b/.test(block) && slot.test(block)) {
      return src.slice(0, open) + block.replace(slot, `$1"${qualified}"`) + src.slice(close + 1);
    }
  }
  const web = heads.find((h) =>
    /\bplatform:\s*web\b/.test(src.slice(h.index, blockEnd(src, h.index + h[0].length - 1))),
  );
  if (!web) return src;
  const open = web.index + web[0].length - 1;
  const close = blockEnd(src, open);
  const block = src.slice(open, close + 1);
  return (
    src.slice(0, open) +
    block.replace(/\s*\}$/, `, design: "${qualified}" }`) +
    src.slice(close + 1)
  );
}
