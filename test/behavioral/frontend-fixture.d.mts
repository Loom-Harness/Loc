// Types for the plain-JS `frontend-fixture.mjs`, which the UI runners and the
// census tests share.

/** `source` with the `__FRONTEND__` / `__FRAMEWORK__` / `__DESIGN__`
 *  placeholders filled for `frontend`, rendering with `design` or else the
 *  frontend's reference pack (see `frontend-fixture.mjs`). */
export function applyFrontend(source: string, frontend: string, design?: string): string;
