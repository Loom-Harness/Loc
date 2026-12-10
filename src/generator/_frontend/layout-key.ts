/** The key prefix of a named layout's slot text as rendered in `ui`:
 *  `<Ui>.layout.<Layout>`.  The ui name leads, like every authored key, so the
 *  translator tree files the text under that ui's namespace. */
export function layoutKeyPrefix(ui: { name: string }, layout: { name: string }): string {
  return `${ui.name}.layout.${layout.name}`;
}

/** The catalog key prefix of a frame's strings: `<Ui>.frame` for the ui's own
 *  frame, `<Ui>.frame.<area_path>` for an area's. */
export function frameKeyPrefix(ui: { name: string }, frame: { area: readonly string[] }): string {
  return frame.area.length === 0 ? `${ui.name}.frame` : `${ui.name}.frame.${frame.area.join("_")}`;
}

/** The catalog key prefix of a sub-frame's strings: `<Ui>.subframe.<area_path>`. */
export function subframeKeyPrefix(ui: { name: string }, sub: { area: readonly string[] }): string {
  return `${ui.name}.subframe.${sub.area.join("_")}`;
}
