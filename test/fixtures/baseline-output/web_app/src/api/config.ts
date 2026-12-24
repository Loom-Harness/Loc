// The API base the browser fetches against.  Resolution order:
//   1. window.__APP_API_BASE__ — an absolute path set by an embedding host
//      (e.g. the playground iframe at `<deploy>/<sandbox>/`) so
//      fetches don't depend on the bundle's current location.href when it
//      navigates client-side (BrowserRouter pushState) and the iframe URL
//      becomes a route path under which a relative base would resolve
//      elsewhere.
//   2. VITE_API_BASE_URL — baked at *build* time for a cross-origin / absolute
//      API URL (e.g. dev-compose points it at the target backend's port).
//   3. the generation-time default (`config.params.ts`) — `/api`, RELATIVE, so
//      the bundle is same-origin by default: one host fronts both `/` and
//      `/api` (the k8s Ingress split, or a reverse proxy), no CORS.
import { DEFAULT_API_BASE, DEFAULT_MAX_UPLOAD_BYTES } from "./config.params";

const fromWindow =
  typeof window !== "undefined"
    ? (window as { __APP_API_BASE__?: string }).__APP_API_BASE__
    : undefined;
const env = (
  import.meta as { env?: { VITE_API_BASE_URL?: string; VITE_MAX_UPLOAD_BYTES?: string } }
).env;
const fromEnv = env?.VITE_API_BASE_URL;
export const API_BASE_URL: string = fromWindow ?? fromEnv ?? DEFAULT_API_BASE;

// The largest file the server accepts, so a larger one is refused before it is
// sent; undefined where the server has no limit of its own.  A server whose
// `MAX_UPLOAD_BYTES` is changed needs a bundle built with the same number in
// `VITE_MAX_UPLOAD_BYTES`.
export const MAX_UPLOAD_BYTES: number | undefined = env?.VITE_MAX_UPLOAD_BYTES
  ? Number(env.VITE_MAX_UPLOAD_BYTES)
  : DEFAULT_MAX_UPLOAD_BYTES;
