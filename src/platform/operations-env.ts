// ---------------------------------------------------------------------------
// The backend env contract — every environment variable a backend
// deployable's generated code reads, and how badly it needs it.
//
// Derived from the model, independently of the compose and k8s emitters, so
// `test/platform/env-contract-conformance.test.ts` can hold both emitters to
// it: a `boot` or `deploy` variable that compose sets and the chart forgets
// (or the reverse) is a deployment that boots in one place and not the other.
// ---------------------------------------------------------------------------

import {
  brokerChannelBindings,
  channelTransportStorageNames,
} from "../generator/_channels/bindings.js";
import { OTEL_ENDPOINT_ENV, OTEL_SERVICE_NAME_ENV } from "../generator/_obs/tracing.js";
import { cacheStoragesOf } from "../ir/plan/cache.js";
import { adapterBaseUrl, adapterSettings, portBinding } from "../ir/plan/ports.js";
import { apiResourceBindings } from "../ir/util/api-resource-binding.js";
import {
  resourceEnvBase,
  resourceEnvUrlVar,
  resourceHostEnvVar,
  resourceSidecarUrl,
} from "../util/resource-env.js";
import { RETURN_ORIGINS_ENV } from "../util/return-to.js";
import { RUNTIME_ENV } from "../util/runtime-wire-names.js";
import { SECURE_TRANSPORT_ENV } from "../util/security-headers.js";
import type { EnvContractArgs, EnvRequirement } from "./operations.js";
import type { ComposeServiceShape } from "./surface.js";

/** A value that points at the compose `db` service is the DB connection. */
function isDbConnection(value: string): boolean {
  return value.includes("db:5432") || /Host=db\b/i.test(value);
}

/** The OIDC variables a backend that verifies tokens reads.  Every backend
 *  reads the `OIDC_*` override ahead of the declared value, so the override is
 *  the name a deployment sets.  A value the model states as a literal has a
 *  right-everywhere fallback; one it binds to `env(…)` has none, and the
 *  post-login redirect / callback default to `localhost`. */
function oidcEnv({ deployable, sys }: EnvContractArgs): EnvRequirement[] {
  const oidc = sys.auth?.oidc;
  if (!deployable.auth?.required || !oidc) return [];
  const fromModel = (v: { kind: string } | undefined) =>
    v?.kind === "literal" ? "optional" : "deploy";
  return [
    // An env(…)-bound issuer / audience is boot-required: the service exits
    // at boot without it (bootRequiredAuthEnv).
    { name: "OIDC_ISSUER", need: oidc.issuer?.kind === "env" ? "boot" : "optional" },
    { name: "OIDC_CLIENT_ID", need: fromModel(oidc.clientId) },
    { name: "OIDC_AUDIENCE", need: oidc.audience?.kind === "env" ? "boot" : "optional" },
    // The variable a declared `clientSecret: env(…)` names; without one, the
    // default name some backends read.
    { name: oidcClientSecretEnv({ deployable, sys }) ?? "OIDC_CLIENT_SECRET", need: "optional" },
    { name: "OIDC_REDIRECT_URI", need: "deploy" },
    { name: "OIDC_POST_LOGIN_REDIRECT", need: "optional" },
    { name: RETURN_ORIGINS_ENV, need: "optional" },
  ];
}

/** The variable the declared `clientSecret: env(…)` of a token-verifying backend
 *  is read from.  Undefined when the model declares none (a public client) or
 *  states it as a literal.  Optional in the contract, since the dev compose
 *  stack's bundled IdP serves a public client, but a cluster runs against a
 *  real one: the k8s emitter gives it a Secret slot. */
export function oidcClientSecretEnv({
  deployable,
  sys,
}: Pick<EnvContractArgs, "deployable" | "sys">): string | undefined {
  const secret = sys.auth?.oidc?.clientSecret;
  return deployable.auth?.required && secret?.kind === "env" ? secret.env : undefined;
}

/** `<RESOURCE>_URL` for every resource the deployable dials over the network:
 *  a `use: <Api>` binding (the fallback is the caller's own `localhost`) and a
 *  mailer / queue / redis cache on a dev sidecar (the fallback names the
 *  compose host). */
function resourceEnv({ deployable, sys }: EnvContractArgs): EnvRequirement[] {
  const out: EnvRequirement[] = apiResourceBindings(deployable, sys).map((b) => ({
    name: resourceEnvUrlVar(b.resource.name),
    need: "deploy",
  }));
  const transports = channelTransportStorageNames(sys);
  for (const name of deployable.dataSourceNames) {
    const r = sys.dataSources.find((x) => x.name === name);
    if (!r?.storageName) continue;
    const isCache = cacheStoragesOf(sys, { dataSourceNames: [r.name] }).some(
      (c) => c.storageType === "redis",
    );
    if (r.kind !== "mailer" && r.kind !== "queue" && !isCache) continue;
    const storage = sys.storages.find((s) => s.name === r.storageName);
    if (!storage || (transports.has(storage.name) && !isCache)) continue;
    if (resourceSidecarUrl(storage.type, storage.name) === undefined) continue;
    out.push({ name: resourceEnvUrlVar(r.name), need: "deploy" });
  }
  return out;
}

/** The settings of the adapters the deployable binds (target-language.md §10):
 *  each read from its derived variable at boot, which a required one stops
 *  without; plus the `<STORAGE>_URL` an adapter's `use:` storage reads. */
function adapterEnv({ deployable, sys }: EnvContractArgs): EnvRequirement[] {
  const out: EnvRequirement[] = [];
  for (const b of portBinding(sys, deployable)) {
    if (b.adapters.length !== 1) continue;
    const a = b.adapters[0]!;
    for (const s of adapterSettings(a))
      out.push({ name: s.env, need: s.optional ? "optional" : "boot" });
    const url = adapterBaseUrl(a, sys);
    if (url) out.push({ name: url.env, need: "optional" });
  }
  if (out.length > 0 || portBinding(sys, deployable).length > 0)
    out.push({ name: RUNTIME_ENV.outsideFetchAllow, need: "optional" });
  return out;
}

const RESOURCE_CLIENT_KINDS: ReadonlySet<string> = new Set([
  "objectStore",
  "queue",
  "api",
  "mailer",
]);

/** The per-resource overrides a resource client reads, each with the model's
 *  value (or the provider) as its default: the host override its sourceType
 *  reads (`RESOURCE_HOST_ENV`), plus an S3 store's bucket / region and a
 *  mailer's sender (and an SES mailer's region). */
function resourceKnobs({ deployable, sys }: EnvContractArgs): EnvRequirement[] {
  const out: EnvRequirement[] = [];
  for (const name of deployable.dataSourceNames) {
    const r = sys.dataSources.find((x) => x.name === name);
    if (!r || !RESOURCE_CLIENT_KINDS.has(r.kind)) continue;
    const type = sys.storages.find((s) => s.name === r.storageName)?.type;
    const host = type ? resourceHostEnvVar(type, r.name) : undefined;
    const base = resourceEnvBase(r.name);
    const extra =
      type === "s3"
        ? [`${base}_URL_BUCKET`, `${base}_URL_REGION`]
        : r.kind === "mailer"
          ? [`${base}_FROM`, ...(type === "ses" ? [`${base}_REGION`] : [])]
          : [];
    for (const n of [...(host ? [host] : []), ...extra]) out.push({ name: n, need: "optional" });
  }
  return out;
}

/** The env contract of a backend deployable: the platform's own variables
 *  (its `composeService` env — the DB connection and the backend-declared
 *  secrets are `boot`, the rest optional knobs) plus the feature variables
 *  every backend reads alike. */
export function backendEnvContract(
  args: EnvContractArgs,
  shape: ComposeServiceShape,
  platformKnobs: readonly string[] = [],
): EnvRequirement[] {
  const secrets = new Set(shape.secretEnvKeys ?? []);
  const own: EnvRequirement[] = shape.env.map(([name, value]) => ({
    name,
    need: (shape.dependsOnDb && isDbConnection(value)) || secrets.has(name) ? "boot" : "optional",
  }));
  const channels: EnvRequirement[] = brokerChannelBindings(args.deployable, args.sys).map((b) => ({
    name: b.envVar,
    need: "boot",
  }));
  const knobs: EnvRequirement[] = [
    "LOG_LEVEL",
    "PORT",
    "CORS_ORIGIN",
    RUNTIME_ENV.seed,
    RUNTIME_ENV.openapiUi,
    RUNTIME_ENV.outboxRetentionDays,
    // The test-reset hook: off unless TEST_RESET=1, then token-gated.
    RUNTIME_ENV.testReset,
    RUNTIME_ENV.testResetToken,
    SECURE_TRANSPORT_ENV,
    OTEL_SERVICE_NAME_ENV,
    OTEL_ENDPOINT_ENV,
    ...platformKnobs,
  ].map((name) => ({ name, need: "optional" }));
  const byName = new Map<string, EnvRequirement>();
  for (const e of [
    ...own,
    ...channels,
    ...oidcEnv(args),
    ...resourceEnv(args),
    ...resourceKnobs(args),
    ...adapterEnv(args),
    ...knobs,
  ]) {
    if (!byName.has(e.name)) byName.set(e.name, e);
  }
  return [...byName.values()];
}
