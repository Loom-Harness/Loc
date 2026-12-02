// A frontend fixture is one `.ddd` built once per frontend.  Two placeholders
// carry the frontend: `__FRONTEND__` is the ui deployable's `platform:`, and
// `__FRAMEWORK__` sits first in the ui body for its `framework:` clause, and
// `__DESIGN__` is the ui deployable's `design:` value.  The
// static-bundle frameworks (react, vue, svelte, angular) render on
// `platform: web` with the clause; feliz and flutter are platforms of their
// own and need no clause.

const SELF_HOSTED = new Set(["feliz", "flutter"]);

/** The reference pack each frontend renders with; Flutter renders no pack. */
const REFERENCE_DESIGN = {
  react: "mantine",
  vue: "vuetify",
  svelte: "shadcnSvelte",
  angular: "angularMaterial",
  feliz: "corporate",
};

/** `source` with the placeholders filled for `frontend`.  `__DESIGN__` is the
 *  `design:` value of the ui deployable: `design` when given, else the
 *  frontend's reference pack; a frontend with none drops the clause. */
export function applyFrontend(source, frontend, design = REFERENCE_DESIGN[frontend]) {
  const own = SELF_HOSTED.has(frontend);
  return source
    .replaceAll("__FRONTEND__", own ? frontend : "web")
    .replaceAll("__FRAMEWORK__", own ? "" : `framework: ${frontend}`)
    .replace(/^[ \t]*design: __DESIGN__\n/gm, (line) =>
      design ? line.replace("__DESIGN__", design) : "",
    );
}
