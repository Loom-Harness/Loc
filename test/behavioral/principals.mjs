// Who the behavioural tier's callers are, as signed tokens.
//
// Every model that signs callers in is run against the tier's fake issuer.  For
// one case this answers the tokens its suite and the authorization ladder use:
//
//   * the runner's own principal, which a `test e2e` with no `as { … }` runs as;
//   * one per `as { … }` principal the model's tests declare (the default test
//     principal of `src/ir/plan/test-principal.ts` with the clause's claims);
//   * the ladder's two others: authenticated without the role or permission a
//     gate asks for, and the runner's claims in another tenant.
//
// A model that writes its own `oidc { … }` block is about sign-in itself and
// keeps the issuer's two named personas (`oidc-mock.mjs`).

import { bearer } from "../support/bearer.mjs";

const OUT = (p) => import(new URL(`../../out/${p}`, import.meta.url).href);
const { parseProject } = await OUT("cli/project.js");
const { claimPathFor } = await OUT("generator/_auth/claim-types.js");
const { e2ePrincipals, principalClaimObject, testPrincipal, testPrincipalShape } = await OUT("ir/plan/test-principal.js");
const { deployableView } = await OUT("ir/util/tenancy-view.js");

/** The claims the runner's principal sets, where a model's `user { … }` block
 *  declares them as text, a list of text or an id.  A tenancy fixture's own rows are
 *  `acme`'s; `orgId` is the same claim under the name `tenancy-claim-name`
 *  gives it.  `ops.manage` is the permission `lifecycle-guard` asks for. */
export const RUNNER_CLAIMS = { tenantId: "00000000-0000-4000-8000-0000000000a1", orgId: "00000000-0000-4000-8000-0000000000a1", role: "agent", permissions: ["ops.manage"] };
/** Same tenant, and a role and permission no fixture's `requires` accepts: only
 *  the authorization predicate can refuse it. */
const UNAUTHORIZED_CLAIMS = { ...RUNNER_CLAIMS, role: "visitor", permissions: ["ops.none"] };
/** The runner's granting claims in another tenant: only the tenant filter can
 *  hide a row from it. */
const OTHER_TENANT_CLAIMS = { ...RUNNER_CLAIMS, tenantId: "00000000-0000-4000-8000-0000000000b2", orgId: "00000000-0000-4000-8000-0000000000b2" };

const isText = (t) => t.kind === "primitive" && t.name === "string";

/** Whether `field` takes the value a tier principal sets. */
function takes(field, value) {
  const t = field.type.kind === "optional" ? field.type.inner : field.type;
  if (t.kind === "id") return !Array.isArray(value);
  return Array.isArray(value) ? t.kind === "array" && isText(t.element) : isText(t);
}

const NONE = { signsIn: false, own: false, env: {}, bearer: null, unauthorized: null, otherTenant: null };

/**
 * @param {string} srcPath  the case's `.ddd`, as the runner wrote it
 * @param {string} source   its text
 * @param {{token: string, unauthorizedToken: string} | null} issuer
 */
export async function signIns(srcPath, source, issuer) {
  const { loom } = await parseProject(srcPath);
  const sys = loom?.systems[0];
  if (!issuer || !sys?.auth || !sys.deployables.some((d) => d.auth?.required)) return NONE;
  const authorization = (value) => ({ authorization: value });
  const paths = Object.fromEntries((sys.user?.fields ?? []).map((f) => [f.name, claimPathFor(f.name, sys.auth)]));
  const shape = testPrincipalShape(sys);
  const enums = sys.subdomains.flatMap((s) => s.contexts.flatMap((c) => c.enums ?? []));
  const base = principalClaimObject(testPrincipal(shape, undefined, enums));
  const token = (claims) => bearer(claims, paths).slice("Bearer ".length);
  const tier = (set) =>
    token({ ...base, ...Object.fromEntries(shape.fields.filter((f) => f.name in set && takes(f, set[f.name])).map((f) => [f.name, set[f.name]])) });
  const byPrincipal = {};
  const views = sys.deployables.map((d) => deployableView(sys, d));
  for (const [key, p] of views.flatMap((v) => [...e2ePrincipals(v)])) byPrincipal[key] = token(principalClaimObject(testPrincipal(shape, p, enums)));

  const own = /\boidc\s*\{/.test(source);
  const runner = own ? issuer.token : tier(RUNNER_CLAIMS);
  return {
    signsIn: true,
    own,
    env: { E2E_BEARER_TOKEN: runner, E2E_PRINCIPAL_TOKENS: JSON.stringify(byPrincipal) },
    bearer: runner,
    unauthorized: authorization(`Bearer ${own ? issuer.unauthorizedToken : tier(UNAUTHORIZED_CLAIMS)}`),
    otherTenant: own ? null : authorization(`Bearer ${tier(OTHER_TENANT_CLAIMS)}`),
  };
}
