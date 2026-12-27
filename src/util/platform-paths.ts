// The addresses the generated runtime answers itself, beside the model's own
// routes.  One table: the entry surface, each backend's sign-in-free list and
// the check that keeps a modelled route off them read it.

import { API_BASE_PATH, AUTH_BASE_PATH, FILES_PATH } from "./api-base.js";
import { BUILTIN_AGGREGATES } from "./builtin-aggregates.js";
import { RUNTIME_ROUTES } from "./runtime-wire-names.js";
import { routeSegmentFor } from "./storage-names.js";

/** The operations endpoints, served at the root. */
export const OPERATIONS_PATHS = {
  health: "/health",
  ready: "/ready",
  metrics: "/metrics",
  openapi: "/openapi.json",
  info: "/info",
} as const;

/** Each route the runtime answers beside `API_BASE_PATH`, as method and path.  A
 *  modelled route takes none of these names, so nobody mistakes the one for the
 *  other. */
const BESIDE_API: ReadonlySet<string> = new Set([
  ...Object.values(OPERATIONS_PATHS).map((p) => `GET ${p}`),
  ...Object.values(RUNTIME_ROUTES).map((p) => `POST ${p}`),
]);

/** Whether a modelled route is written like one the runtime answers beside the
 *  api's base (`GET /health`). */
export const isNamedBesideApi = (route: { readonly method: string; readonly path: string }) =>
  BESIDE_API.has(`${route.method.toUpperCase()} ${route.path.toLowerCase()}`);

/** The live event stream. */
export const REALTIME_BASE_PATH = `${API_BASE_PATH}/realtime`;
export const REALTIME_EVENTS_PATH = `${REALTIME_BASE_PATH}/events`;

/** The session probe. */
export const SESSION_PATH = `${AUTH_BASE_PATH}/me`;

/** The OIDC handshake. */
export const HANDSHAKE_PATHS = {
  login: `${AUTH_BASE_PATH}/login`,
  callback: `${AUTH_BASE_PATH}/callback`,
  logout: `${AUTH_BASE_PATH}/logout`,
  refresh: `${AUTH_BASE_PATH}/refresh`,
} as const;

/** The runtime's own addresses a frozen backend answers before sign-in, the
 *  handshake apart. */
export const SIGN_IN_FREE_PATHS: readonly string[] = [
  OPERATIONS_PATHS.health,
  OPERATIONS_PATHS.ready,
  OPERATIONS_PATHS.metrics,
  OPERATIONS_PATHS.openapi,
  "/swagger",
  RUNTIME_ROUTES.testReset,
];

/** The path segments under `API_BASE_PATH` the runtime keeps: a modelled route
 *  starts with none of them.  A built-in aggregate's segment carries the routes
 *  Loom writes for it. */
export const RESERVED_API_SEGMENTS: readonly string[] = [
  ...[AUTH_BASE_PATH, FILES_PATH, REALTIME_BASE_PATH].map((p) => p.slice(API_BASE_PATH.length + 1)),
  ...BUILTIN_AGGREGATES.map((b) => routeSegmentFor(b.name)),
];

const segmentsOf = (path: string): string[] => path.toLowerCase().split("/").filter(Boolean);
const isPlaceholder = (segment: string): boolean => segment.includes("{");

/** The addresses of two or more segments the runtime answers under
 *  `API_BASE_PATH`, beside the handshake. */
const KEPT_ADDRESSES: readonly string[] = [
  SESSION_PATH,
  REALTIME_EVENTS_PATH,
  `${FILES_PATH}/{key}`,
  ...BUILTIN_AGGREGATES.map(
    (b) => `${API_BASE_PATH}/${routeSegmentFor(b.name)}/${b.perContext ? "{context}" : "{id}"}`,
  ),
];

/** Whether `route` can spell `address`: a placeholder spells any segment, and a
 *  placeholder of the address is met by a placeholder alone, so
 *  `/{tenant}/orders` does not count as the file named `orders`.  `extended`
 *  takes a longer spelling of the last segment, and longer routes, as well. */
function canSpell(route: readonly string[], address: string, extended: boolean): boolean {
  const own = segmentsOf(address.slice(API_BASE_PATH.length));
  if (extended ? route.length < own.length : route.length !== own.length) return false;
  return own.every((s, i) => {
    const at = route[i]!;
    if (isPlaceholder(at)) return true;
    return extended && i === own.length - 1 ? at.startsWith(s) : at === s;
  });
}

/** The reserved address a modelled route's `path` (as written, without
 *  `API_BASE_PATH`) falls under, if any: a reserved first segment in any letter
 *  case, or a leading placeholder that can spell an address the runtime keeps.
 *
 *  Three limits keep ordinary routes legal: only the handshake is matched by
 *  prefix (`/{team}/members` is not `/auth/me`), a placeholder of a kept address
 *  is met by a placeholder alone (`/{tenant}/orders`), and an address of one
 *  segment is not compared (`/{slug}`). */
export function reservedAddressOf(path: string): string | undefined {
  const route = segmentsOf(path);
  const reserved = RESERVED_API_SEGMENTS.find((s) => s === route[0]);
  if (reserved) return `${API_BASE_PATH}/${reserved}`;
  if (!route[0] || !isPlaceholder(route[0])) return undefined;
  return (
    Object.values(HANDSHAKE_PATHS).find((p) => canSpell(route, p, true)) ??
    KEPT_ADDRESSES.find((p) => canSpell(route, p, false))
  );
}
