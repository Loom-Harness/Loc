// The `::: tabs` … `::: end` blocks of a page.  `docs/build.mjs` renders one only
// when it finds that exact close, and takes everything before it as the last tab, so
// a block closed any other way swallows the text after it.  Such a page is refused.

/** The `:::` lines of `md` that open or close no tab block, as `<line>: <why>`. */
export function strayTabMarkers(md) {
  const stray = [];
  let fence;
  let open;
  for (const [i, line] of md.split('\n').entries()) {
    const mark = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (mark && mark[1].startsWith(fence) && mark[2].trim() === '') fence = undefined;
      continue;
    }
    if (mark) {
      fence = mark[1];
      continue;
    }
    if (!line.trimStart().startsWith(':::')) continue;
    const at = i + 1;
    if (/^::: tabs(?:[ \t]|$)/.test(line)) {
      if (open) stray.push(`${open}: '::: tabs' has no '::: end' before the next '::: tabs'`);
      open = at;
    } else if (/^::: end[ \t]*$/.test(line)) {
      if (!open) stray.push(`${at}: '::: end' closes no '::: tabs'`);
      open = undefined;
    } else {
      stray.push(`${at}: '${line.trim()}' is no tab marker; a tab block closes with '::: end'`);
    }
  }
  if (open) stray.push(`${open}: '::: tabs' has no '::: end'`);
  return stray;
}
