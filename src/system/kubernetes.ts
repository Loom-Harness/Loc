import {
  type BrokerPassword,
  brokerUrl,
  kafkaJaasConfig,
  RABBIT_DEFINITIONS_MOUNT,
  renderRabbitDefinitions,
} from "../generator/_channels/auth.js";
import {
  type BrokerTransport,
  brokerChannelBindings,
  channelTransportStorageNames,
} from "../generator/_channels/bindings.js";
import { OTEL_ENDPOINT_ENV, OTEL_SERVICE_NAME_ENV } from "../generator/_obs/tracing.js";
import { adapterSettings, portBinding } from "../ir/plan/ports.js";
import type { DeclaredSystemIR, DeployableIR } from "../ir/types/loom-ir.js";
import { apiResourceBindings } from "../ir/util/api-resource-binding.js";
import { gatewaysOf } from "../ir/util/gateway.js";
import { deployableView } from "../ir/util/tenancy-view.js";
import { oidcClientSecretEnv } from "../platform/operations-env.js";
import { platformFor } from "../platform/registry.js";
import {
  API_BASE_PATH,
  GATEWAY_APPS_PATH,
  GATEWAY_BASE_PATH,
  GATEWAY_HEALTH_PATH,
} from "../util/api-base.js";
import { emissionSink } from "../util/emission-sink.js";
import { resourceEnvUrlVar } from "../util/resource-env.js";
import { DEV_SCRAPE_TOKEN, RUNTIME_ENV } from "../util/runtime-wire-names.js";
import { signInFrontDoors } from "./front-doors.js";
import {
  buildGatewayRoutes,
  GATEWAY_IMAGE,
  type GatewayRoutes,
  type GatewayTranslations,
  healthPath,
  renderGatewayApps,
} from "./gateway.js";

// ---------------------------------------------------------------------------
// Kubernetes raw-manifest emitter (D-K8S-FORMAT / D-K8S-SCOPE — see
// docs/kubernetes.md).
//
// `renderKubernetesManifests(sys)` produces plain (non-templated) YAML under
// `k8s/` — the "what the Helm chart renders to with its defaults" fallback
// view.  `src/system/helm.ts` consumes the SAME `WorkloadModel` built here
// (`buildWorkloads`) so the two stay structurally in lock-step; only the
// value-substitution seam differs (raw bakes the defaults in, Helm threads
// them through `values.yaml`).
//
// Emitter-only, by design: nothing in the grammar or IR changes.  Every infra
// knob the DSL doesn't model (replicas / resources / ingress / registry) has a
// home in the chart's `values.yaml`; the raw manifests show the default
// resolution of those knobs.  The DB is assumed external / managed — the
// connection string is surfaced as a `Secret` (placeholder), never an
// in-cluster postgres.  The dev `docker-compose.yml` keeps its in-container
// postgres for the inner loop; this path is the production-leaning sibling.
// ---------------------------------------------------------------------------

/** One classified environment entry destined for a workload. */
export interface WorkloadEnv {
  name: string;
  /** The dev-default value (also the placeholder baked into raw manifests
   *  and the `values.yaml` default). */
  value: string;
}

/** A platform-neutral description of one deployable's k8s workload, derived
 *  from exactly the data the compose path already reads
 *  (`PlatformSurface.composeService` + `DeployableIR`).  Both the Helm and the
 *  raw-manifest renderers consume this. */
export interface WorkloadModel {
  /** Source deployable name (for diagnostics / labels). */
  deployableName: string;
  /** DNS-1123 resource base name (`webApp` → `web-app`). */
  name: string;
  /** Helm `values.yaml` key + `.Values.<key>` accessor (the raw deployable
   *  identifier — already a valid Go-template field name). */
  valuesKey: string;
  /** Container image name (registry-less); the registry + tag are prefixed
   *  from `values.global.image`. */
  image: string;
  /** Service port (the deployable's declared external port). */
  servicePort: number;
  /** Container / target port (the listener the service binds inside). */
  containerPort: number;
  /** Liveness probe path — a cheap check (`/health` on DB-backed backends,
   *  whose `/ready` is reserved for readiness so a DB blip doesn't restart
   *  the pod). */
  livenessPath: string;
  /** Readiness probe path — the DB-aware `/ready` on backends, `/` on
   *  static frontends. */
  readinessPath: string;
  /** Whether this workload connects to the (external) database. */
  dependsOnDb: boolean;
  /** Whether this workload should get an optional `Ingress` (it serves a
   *  browser-facing UI). */
  exposesUi: boolean;
  /** Whether this workload serves Prometheus metrics at `/metrics` (every
   *  backend does; pure static frontends don't) — gates the pod's
   *  prometheus.io scrape annotations. */
  emitsMetrics: boolean;
  /** When this is a frontend SPA that targets a DISTINCT backend deployable,
   *  the backend's service coordinates — so the SPA's `Ingress` can route
   *  `/api` → that backend and `/` → this SPA on one host (same-origin: the
   *  built bundle fetches `/api` relative).  Absent for pure backends and for
   *  fullstack hosts that serve their own `/api` (a single `/` rule covers
   *  those). */
  apiBackend?: { name: string; servicePort: number };
  /** Non-secret env, emitted via a `ConfigMap`. */
  configEnv: WorkloadEnv[];
  /** DB-connection env, sourced from the shared `Secret`.  `secretKey` is
   *  the Secret's data key; `name` is the container env var name.  Wired in
   *  the chart via `.Values.<key>.database.url` (the friendliest single
   *  knob). */
  dbEnv: SecretEnv[];
  /** Other sensitive env (passwords / app secret keys / tokens), also
   *  sourced from the shared `Secret` but wired via the generic
   *  `.Values.<key>.secrets.<NAME>` map.  Keeps secrets out of the
   *  plaintext `ConfigMap`. */
  secretEnv: SecretEnv[];
  /** Broker channel URLs (`CHANNEL_<NAME>_URL` — M-T4.4).
   *  Secret-sourced (they embed the §7 credentials); `value` is the raw
   *  view's in-cluster URL (plain service name) with `<password>` where the
   *  credential goes, `chartUrl` the URL the chart's Secret template
   *  computes while its own broker (`broker`, a values key) is enabled,
   *  overridable via `.Values.<key>.channels.<NAME>`. */
  channelEnv: (SecretEnv & { broker: string; chartUrl: string })[];
  /** The env contract's `deploy` variables (`PlatformOperations.env`) — the
   *  ones whose code fallback is right only inside the dev compose network.
   *  `value` is the in-cluster wiring when the cluster has one (a sibling api's
   *  Service URL), else empty: the chart then refuses to install until the
   *  operator sets it (`required`), and the raw manifests carry an empty value
   *  the service fails on loudly rather than a dev host it would dial. */
  deployEnv: (WorkloadEnv & {
    /** The value can carry credentials (a mail or queue URL does), so it goes
     *  in the `Secret` under this key instead of the `ConfigMap`. */
    secretKey?: string;
    /** For an in-cluster answer, the printf format the chart resolves with the
     *  release fullname (`http://%s-orders-svc:4000`): the chart prefixes its
     *  Services, so the raw view's plain name does not resolve there. */
    chartFormat?: string;
  })[];
  /** On a backend that signs users in, the values keys of the deployables a
   *  browser reaches it through (`signInFrontDoors`), each with whether the
   *  whole workload can be switched off: the chart allows a sign-in to return
   *  to their Ingress hosts. */
  signInFrom: { valuesKey: string; gated: boolean }[];
}

/** Seconds a stopping container keeps serving before it is told to stop: the
 *  Ingress and the Service learn that the pod is going a moment after the
 *  kubelet does, and requests routed in between would find nobody. */
const PRE_STOP_SECONDS = 5;

/** How long a container may take to start (it migrates its schema first)
 *  before the kubelet restarts it.  A crash still restarts it at once. */
export const STARTUP_SECONDS = 1800;
export const STARTUP_PERIOD_SECONDS = 5;

/** The container's stop hook, indented for `spec.template.spec.containers[]`. */
export function preStopLines(): string[] {
  return [
    "          lifecycle:",
    "            preStop:",
    "              exec:",
    `                command: ["sleep", "${PRE_STOP_SECONDS}"]`,
  ];
}

/** The probe that holds liveness off until the service answers.  Without it a
 *  migration longer than liveness tolerates is killed and begun again, for
 *  ever.  `failureThreshold` is the chart's knob or the default's number. */
export function startupProbeLines(w: WorkloadModel, failureThreshold: string): string[] {
  return [
    "          startupProbe:",
    "            httpGet:",
    `              path: ${w.livenessPath}`,
    `              port: ${w.containerPort}`,
    `            periodSeconds: ${STARTUP_PERIOD_SECONDS}`,
    `            failureThreshold: ${failureThreshold}`,
  ];
}

/** The chart's `<chart>.fullname`, for use inside a template string. */
function chartFullname(sys: DeclaredSystemIR): string {
  return `{{ include \`${PART_OF(sys)}.fullname\` . }}`;
}

/** The chart's password for a broker user: derived in the template from the
 *  one password the operator sets for that broker, so each deployable keeps
 *  its own.  Back-quoted, so it survives inside JSON and double quotes. */
export function chartBrokerPassword(sys: DeclaredSystemIR): BrokerPassword {
  return (storageName, user = "") =>
    `{{ include \`${PART_OF(sys)}.brokerPassword\` (list . \`${storageName}\` \`${user}\`) }}`;
}

/** Every variable of `w` that the shared `Secret` holds. */
export function secretRefsOf(w: WorkloadModel): { name: string; secretKey: string }[] {
  return [
    ...w.dbEnv,
    ...w.secretEnv,
    ...w.channelEnv,
    ...w.deployEnv.flatMap((e) => (e.secretKey ? [{ name: e.name, secretKey: e.secretKey }] : [])),
  ];
}

/** A connection string with its host and password blanked out: the shape an
 *  operator fills in. */
export function connectionShape(value: string): string {
  return value
    .replace(/(:\/\/[^:/@]+):[^@/]+@/, "$1:<password>@")
    .replace(/(Password=)[^;]*/i, "$1<password>")
    .replace(/([@/])db:5432/, "$1<host>:5432")
    .replace(/(Host=)db\b/i, "$1<host>");
}

/** A sensitive env entry sourced from the shared `Secret`. */
export interface SecretEnv {
  /** Container env var name. */
  name: string;
  /** The Secret's data key (deployable-namespaced, DNS-1123). */
  secretKey: string;
  /** The compose stack's dev value.  It is public, so it is never written
   *  into a cluster artefact: it only shows the shape of a connection string
   *  ({@link connectionShape}). */
  value: string;
  /** The service runs without it; every other secret is required. */
  optional?: boolean;
}

/** Convert an identifier (camelCase / snake_case) into a DNS-1123 label:
 *  lowercase, hyphen-separated, no underscores (k8s resource names forbid
 *  them, unlike the compose service slug). */
export function kName(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** A connection-string value is DB-derived iff it points at the compose
 *  `db` host.  Every backend's `composeService` env spells this either as
 *  `…@db:5432/…` (hono/python/elixir url form), `…//db:5432/…` (jdbc) or
 *  `Host=db;…` (the .NET connection-string form).  Such entries become a
 *  `Secret` reference; everything else (ports, build-time `VITE_*`, the
 *  Phoenix `SECRET_KEY_BASE` — a deferred concern, see docs/kubernetes.md)
 *  stays plain `ConfigMap` data in v1. */
function isDbConnection(value: string): boolean {
  return value.includes("db:5432") || /Host=db\b/i.test(value);
}

function exposesUi(d: DeployableIR): boolean {
  const platform = platformFor(d.platform);
  // Standalone frontends (web / feliz / flutter) always serve a
  // browser-facing bundle; a fullstack host (phoenixLiveView, or a dotnet
  // deployable that mounts a `ui:`) does too.  Pure backends stay ClusterIP.
  return platform.isFrontend || (platform.mountsUi && !!d.uiName);
}

/** Build the shared workload model for every deployable in the system. */
export function buildWorkloads(sys: DeclaredSystemIR): WorkloadModel[] {
  // A gateway runs no workload in a cluster: its Ingress is the front door
  // (`renderGatewayIngressRules`).
  const workloadDeployables = sys.deployables.filter(
    (d) => !platformFor(d.platform).facts.gathersWebDeployables,
  );
  return workloadDeployables.map((d) => {
    const platform = platformFor(d.platform);
    const slug = serviceSlug(d.name);
    const view = deployableView(sys, d);
    const shape = platform.composeService({ deployable: d, sys: view, slug });
    const name = kName(d.name);
    const configEnv: WorkloadEnv[] = [];
    const dbEnv: SecretEnv[] = [];
    const secretEnv: SecretEnv[] = [];
    // Secret classification is BACKEND-DECLARED (shape.secretEnvKeys), not
    // name-guessed — the backend owns which of its env is sensitive.  The DB
    // connection is identified by its value embedding the compose `db` host
    // (a structural match generated by the same backend code, deterministic),
    // which only selects the friendlier `database.url` values knob; getting
    // it "wrong" would still keep the value in the Secret, never leak it.
    // Same-origin ingress split: a frontend SPA fetches `/api` relative, so
    // when it `targets:` a distinct, pure backend we capture that backend's
    // service coordinates for the SPA's Ingress (`/api` → backend, `/` → SPA).
    // A fullstack host (serves its own `/api`) or a target that is itself
    // UI-serving keeps the single `/` catch-all, so it stays undefined.
    let apiBackend: { name: string; servicePort: number } | undefined;
    if (exposesUi(d) && d.targetName) {
      const target = sys.deployables.find((t) => t.name === d.targetName);
      if (target && target.name !== d.name && !exposesUi(target)) {
        apiBackend = { name: kName(target.name), servicePort: target.port };
      }
    }
    // Broker channel URLs (M-T4.4): the same credentialed URLs
    // compose injects, re-hosted at the in-cluster broker Service.
    const channelEnv = brokerChannelBindings(d, sys).map((b) => ({
      name: b.envVar,
      secretKey: `${name}-${kName(b.envVar)}`,
      value: brokerUrl(b, d.name, kName(b.storageName), () => "<password>"),
      broker: b.storageName,
      chartUrl: brokerUrl(
        b,
        d.name,
        `${chartFullname(sys)}-${kName(b.storageName)}`,
        chartBrokerPassword(sys),
      ),
    }));
    const secretKeys = new Set(shape.secretEnvKeys ?? []);
    for (const [k, v] of shape.env) {
      if (shape.dependsOnDb && isDbConnection(v)) {
        dbEnv.push({ name: k, secretKey: `${name}-${kName(k)}`, value: v });
      } else if (secretKeys.has(k)) {
        secretEnv.push({ name: k, secretKey: `${name}-${kName(k)}`, value: v });
      } else {
        configEnv.push({ name: k, value: v });
      }
    }
    for (const [name, value] of Object.entries(platform.facts.clusterEnv ?? {})) {
      configEnv.push({ name, value });
    }
    // k8s prod-hardening: disable the interactive OpenAPI UI by default on
    // backends (Java's Swagger UI / Python's /docs+/redoc).  The machine
    // /openapi.json spec stays available; compose leaves it ON for the inner
    // loop.  Override per deployable via the chart's `env:` overlay.
    // A contract-class backend serves no OpenAPI UI, metrics or traces.
    const runsBackendRuntime = !platform.isFrontend && !platform.facts.servesContractOnly;
    if (runsBackendRuntime) {
      configEnv.push({ name: RUNTIME_ENV.openapiUi, value: "false" });
      // OpenTelemetry (M-T7.1): `OTEL_SERVICE_NAME` groups this backend's
      // spans; the OTLP endpoint is an overridable placeholder (empty =
      // export off).  The compose inner loop bundles a jaeger collector; a
      // cluster points this at its own collector Service via the chart's
      // `env:` overlay (`http://<collector>:4318`).
      configEnv.push({ name: OTEL_SERVICE_NAME_ENV, value: slug });
      configEnv.push({ name: OTEL_ENDPOINT_ENV, value: "" });
      // A live backend answers `/metrics` and `/openapi.json` only with the
      // scrape token, so the token is a Secret like the database password
      // (the same development value compose sets; replace it on deploy).
      if (!platform.facts.frozen) {
        const k = RUNTIME_ENV.scrapeToken;
        secretEnv.push({ name: k, secretKey: `${name}-${kName(k)}`, value: DEV_SCRAPE_TOKEN });
      }
    }
    // An adapter's `secret` setting (target-language.md §10) is a Secret the
    // operator fills, never a ConfigMap value.
    if (!platform.isFrontend) {
      for (const b of portBinding(sys, d)) {
        if (b.adapters.length !== 1) continue;
        for (const st of adapterSettings(b.adapters[0]!)) {
          if (st.secret)
            secretEnv.push({
              name: st.env,
              secretKey: `${name}-${kName(st.env)}`,
              value: "",
              optional: st.optional,
            });
        }
      }
    }
    // A confidential OIDC client's secret: a Secret slot the operator fills.
    const clientSecret = platform.isFrontend
      ? undefined
      : oidcClientSecretEnv({ deployable: d, sys: view });
    if (clientSecret) {
      secretEnv.push({
        name: clientSecret,
        secretKey: `${name}-${kName(clientSecret)}`,
        value: "",
      });
    }
    // The env contract's `boot` and `deploy` tiers, minus what the groups
    // above already wire (an env(…)-bound OIDC issuer is boot-tier and has no
    // in-cluster answer, so it is the operator's like any deploy variable).  A `use: <Api>` binding has an in-cluster answer — the server's
    // Service — so it is wired outright; everything else is the operator's.
    const wired = new Set([...configEnv, ...dbEnv, ...secretEnv, ...channelEnv].map((e) => e.name));
    const inCluster = new Map(
      apiResourceBindings(d, sys).map((b) => [
        resourceEnvUrlVar(b.resource.name),
        { host: kName(b.server.name), port: b.server.port },
      ]),
    );
    const deployEnv: WorkloadModel["deployEnv"] = platform.operations
      .env({ deployable: d, sys: view })
      .filter((e) => e.need !== "optional" && !wired.has(e.name))
      .map((e) => {
        const at = inCluster.get(e.name);
        if (!at) {
          return e.name.endsWith("_URL")
            ? { name: e.name, value: "", secretKey: `${name}-${kName(e.name)}` }
            : { name: e.name, value: "" };
        }
        return {
          name: e.name,
          value: `http://${at.host}:${at.port}`,
          chartFormat: `http://%s-${at.host}:${at.port}`,
        };
      });
    const signInFrom =
      !platform.isFrontend &&
      sys.auth?.oidc &&
      deployEnv.some((e) => e.name === "OIDC_REDIRECT_URI")
        ? signInFrontDoors(sys, d).map((f) => ({
            valuesKey: f.name,
            gated: !platformFor(f.platform).facts.gathersWebDeployables,
          }))
        : [];
    return {
      deployableName: d.name,
      name,
      valuesKey: d.name,
      image: name,
      servicePort: d.port,
      containerPort: shape.internalPort,
      // The surface's operations contract owns both probes: liveness is the
      // cheap dependency-free check (a DB blip must not restart the pod),
      // readiness the DB-aware one (it gates traffic instead).
      livenessPath: healthPath(sys, d, platform.operations.health.liveness),
      readinessPath: healthPath(sys, d, platform.operations.health.readiness),
      dependsOnDb: shape.dependsOnDb,
      exposesUi: exposesUi(d),
      // Backends expose Prometheus metrics at /metrics (M-T7.1); pure static
      // frontends do not.  Drives the pod's prometheus.io scrape annotations.
      emitsMetrics: runsBackendRuntime,
      apiBackend,
      configEnv,
      dbEnv,
      secretEnv,
      channelEnv,
      deployEnv,
      signInFrom,
    };
  });
}

// ---------------------------------------------------------------------------
// Broker workloads (M-T4.4) — the in-cluster siblings of the compose
// broker sidecars, carrying the same §7 auth provisioning.  Rendered by both
// the raw view here and the chart (enabled-gated per broker: set
// `.Values.brokers.<storage>.enabled=false` and point the deployables'
// `channels:` URLs at a managed broker instead).
// ---------------------------------------------------------------------------

export interface BrokerModel {
  storageName: string;
  /** values.yaml key under `brokers:` — the storage name verbatim (no
   *  hyphens, so no `index` gymnastics in templates). */
  valuesKey: string;
  /** DNS-1123 workload/service name. */
  name: string;
  transport: BrokerTransport;
  image: string;
  port: number;
  /** Container args (valkey's requirepass). */
  args: string[];
  /** Env, with every `%s` in a value standing for the service-name prefix
   *  (chart: the release fullname via printf; raw: dropped).  Only kafka's
   *  advertised listeners use it. */
  env: [string, string][];
  /** Readiness check: a command run in the container, or a port that accepts. */
  probe: string[] | { tcpPort: number };
  /** ConfigMap-mounted files (the rabbit conf). */
  files: { fileName: string; mountPath: string; content: string }[];
  /** What the broker checks its clients against, from a Secret of its own:
   *  an environment variable or a mounted file.  `content` renders it for a
   *  way of naming passwords. */
  credential: {
    key: string;
    env?: string;
    mountPath?: string;
    content: (password: BrokerPassword) => string;
  };
}

/** A broker's readiness probe.  Its command line tools take longer than the
 *  one second a probe gets by default. */
export function brokerProbeLines(b: BrokerModel): string[] {
  const check = Array.isArray(b.probe)
    ? [
        "            exec:",
        `              command: [${b.probe.map((c) => JSON.stringify(c)).join(", ")}]`,
        "            timeoutSeconds: 10",
      ]
    : ["            tcpSocket:", `              port: ${b.probe.tcpPort}`];
  return [
    "          readinessProbe:",
    ...check,
    "            initialDelaySeconds: 5",
    "            periodSeconds: 5",
  ];
}

const VALKEY_PASSWORD_ENV = "BROKER_PASSWORD";

/** A broker's container lines for its credential: the `env:` entry, or the
 *  mount with its volume. */
export function brokerCredentialLines(
  b: BrokerModel,
  secretName: string,
): { env: string[]; mount: string[]; volume: string[] } {
  const { key, env, mountPath } = b.credential;
  return {
    env: env
      ? [
          `            - name: ${env}`,
          "              valueFrom:",
          "                secretKeyRef:",
          `                  name: ${secretName}`,
          `                  key: ${key}`,
        ]
      : [],
    mount: mountPath
      ? [
          "            - name: credentials",
          `              mountPath: ${mountPath}`,
          `              subPath: ${key}`,
        ]
      : [],
    volume: mountPath
      ? [
          "        - name: credentials",
          "          secret:",
          `            secretName: ${secretName}`,
        ]
      : [],
  };
}

export function buildBrokers(sys: DeclaredSystemIR): BrokerModel[] {
  const out: BrokerModel[] = [];
  for (const storageName of channelTransportStorageNames(sys)) {
    const s = sys.storages.find((st) => st.name === storageName);
    if (!s || (s.type !== "redis" && s.type !== "rabbitmq" && s.type !== "kafka")) continue;
    const name = kName(storageName);
    if (s.type === "redis") {
      out.push({
        storageName,
        valuesKey: storageName,
        name,
        transport: "redis",
        image: "valkey/valkey:8-alpine",
        port: 6379,
        // An empty `requirepass` would leave the broker open.
        args: [
          "sh",
          "-c",
          `test -n "$${VALKEY_PASSWORD_ENV}" && exec valkey-server --requirepass "$${VALKEY_PASSWORD_ENV}"`,
        ],
        env: [],
        probe: ["sh", "-c", `valkey-cli -a "$${VALKEY_PASSWORD_ENV}" ping | grep -q PONG`],
        files: [],
        credential: {
          key: "password",
          env: VALKEY_PASSWORD_ENV,
          content: (password) => password(storageName),
        },
      });
    } else if (s.type === "rabbitmq") {
      out.push({
        storageName,
        valuesKey: storageName,
        name,
        transport: "rabbitmq",
        image: "rabbitmq:4-management-alpine",
        port: 5672,
        args: [],
        env: [],
        probe: ["rabbitmq-diagnostics", "-q", "ping"],
        files: [
          {
            fileName: RABBIT_DEFINITIONS_MOUNT.confFile,
            mountPath: RABBIT_DEFINITIONS_MOUNT.confPath,
            content: RABBIT_DEFINITIONS_MOUNT.confContent,
          },
        ],
        credential: {
          key: RABBIT_DEFINITIONS_MOUNT.definitionsFile,
          mountPath: RABBIT_DEFINITIONS_MOUNT.definitionsPath,
          content: (password) => renderRabbitDefinitions(sys, storageName, password),
        },
      });
    } else {
      // Same single-node KRaft + SASL/PLAIN CLIENT listener as compose; the
      // advertised host is the broker's own Service (`%s` = name prefix in
      // the chart, empty in the raw view).
      out.push({
        storageName,
        valuesKey: storageName,
        name,
        transport: "kafka",
        image: "apache/kafka:4.1.0",
        port: 9092,
        args: [],
        env: [
          ["KAFKA_NODE_ID", "1"],
          ["KAFKA_PROCESS_ROLES", "broker,controller"],
          ["KAFKA_LISTENERS", "CLIENT://:9092,PLAINTEXT://:9094,CONTROLLER://:9093"],
          ["KAFKA_ADVERTISED_LISTENERS", `CLIENT://%s-${name}:9092,PLAINTEXT://%s-${name}:9094`],
          ["KAFKA_CONTROLLER_LISTENER_NAMES", "CONTROLLER"],
          ["KAFKA_CONTROLLER_QUORUM_VOTERS", "1@localhost:9093"],
          [
            "KAFKA_LISTENER_SECURITY_PROTOCOL_MAP",
            "CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT,CLIENT:SASL_PLAINTEXT",
          ],
          ["KAFKA_INTER_BROKER_LISTENER_NAME", "PLAINTEXT"],
          ["KAFKA_LISTENER_NAME_CLIENT_SASL_ENABLED_MECHANISMS", "PLAIN"],
          ["KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR", "1"],
          ["KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR", "1"],
          ["KAFKA_TRANSACTION_STATE_LOG_MIN_ISR", "1"],
          ["KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS", "0"],
          ["KAFKA_NUM_PARTITIONS", "3"],
        ],
        // The client listener accepting is the signal: the admin tools start a
        // JVM per probe and dial the advertised address, which routes here only
        // once the pod is ready.
        probe: { tcpPort: 9092 },
        files: [],
        credential: {
          key: "jaas",
          env: "KAFKA_LISTENER_NAME_CLIENT_PLAIN_SASL_JAAS_CONFIG",
          content: (password) => kafkaJaasConfig(sys, storageName, password),
        },
      });
    }
  }
  return out;
}

/** Same compose-safe slug as `src/system/index.ts` — kept local so this
 *  emitter doesn't reach into the orchestrator (one-directional layering). */
function serviceSlug(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

// ---------------------------------------------------------------------------
// Raw-manifest rendering.  Concrete YAML with the chart's defaults baked in.
// ---------------------------------------------------------------------------

const PART_OF = (sys: DeclaredSystemIR) => kName(sys.name) || "app";

function commonLabels(sys: DeclaredSystemIR, name: string): string[] {
  return [
    `  labels:`,
    `    app.kubernetes.io/name: ${name}`,
    `    app.kubernetes.io/part-of: ${PART_OF(sys)}`,
  ];
}

function renderDeployment(sys: DeclaredSystemIR, w: WorkloadModel): string {
  const lines: string[] = [];
  lines.push("apiVersion: apps/v1");
  lines.push("kind: Deployment");
  lines.push("metadata:");
  lines.push(`  name: ${w.name}`);
  lines.push(...commonLabels(sys, w.name));
  lines.push("spec:");
  lines.push("  replicas: 1");
  lines.push("  selector:");
  lines.push("    matchLabels:");
  lines.push(`      app.kubernetes.io/name: ${w.name}`);
  lines.push("  template:");
  lines.push("    metadata:");
  lines.push("      labels:");
  lines.push(`        app.kubernetes.io/name: ${w.name}`);
  // Prometheus scrape discovery (M-T7.1): the standard prometheus.io pod
  // annotations a Prometheus (agent/Operator with the pod-annotation
  // relabel config) uses to find + scrape this backend's /metrics.  Only
  // backends emit metrics; static frontends get none.  An annotation cannot
  // carry the scrape token a live backend asks for: the scrape job sends it
  // (`authorization` from the workload's Secret, or a ServiceMonitor's
  // `bearerTokenSecret`), docs/observability.md.
  if (w.emitsMetrics) {
    lines.push("      annotations:");
    lines.push('        prometheus.io/scrape: "true"');
    lines.push(`        prometheus.io/port: "${w.containerPort}"`);
    lines.push("        prometheus.io/path: /metrics");
  }
  lines.push("    spec:");
  lines.push("      containers:");
  lines.push(`        - name: ${w.name}`);
  // Empty registry default ⇒ a local image ref (`<image>:latest`).
  lines.push(`          image: ${w.image}:latest`);
  lines.push(`          imagePullPolicy: IfNotPresent`);
  lines.push("          ports:");
  lines.push(`            - containerPort: ${w.containerPort}`);
  if (w.configEnv.length > 0) {
    lines.push("          envFrom:");
    lines.push("            - configMapRef:");
    lines.push(`                name: ${w.name}-config`);
  }
  const secretRefs = secretRefsOf(w);
  if (secretRefs.length > 0) {
    lines.push("          env:");
    for (const e of secretRefs) {
      lines.push(`            - name: ${e.name}`);
      lines.push("              valueFrom:");
      lines.push("                secretKeyRef:");
      lines.push(`                  name: ${PART_OF(sys)}-secrets`);
      lines.push(`                  key: ${e.secretKey}`);
    }
  }
  lines.push(...preStopLines());
  lines.push(...startupProbeLines(w, String(STARTUP_SECONDS / STARTUP_PERIOD_SECONDS)));
  lines.push("          livenessProbe:");
  lines.push("            httpGet:");
  lines.push(`              path: ${w.livenessPath}`);
  lines.push(`              port: ${w.containerPort}`);
  lines.push("            initialDelaySeconds: 10");
  lines.push("            periodSeconds: 10");
  lines.push("          readinessProbe:");
  lines.push("            httpGet:");
  lines.push(`              path: ${w.readinessPath}`);
  lines.push(`              port: ${w.containerPort}`);
  lines.push("            initialDelaySeconds: 5");
  lines.push("            periodSeconds: 5");
  lines.push("          resources:");
  lines.push("            requests:");
  lines.push(`              cpu: ${w.exposesUi && !w.dependsOnDb ? "50m" : "100m"}`);
  lines.push(`              memory: ${w.exposesUi && !w.dependsOnDb ? "128Mi" : "256Mi"}`);
  lines.push("            limits:");
  lines.push(`              cpu: ${w.exposesUi && !w.dependsOnDb ? "250m" : "500m"}`);
  lines.push(`              memory: ${w.exposesUi && !w.dependsOnDb ? "256Mi" : "512Mi"}`);
  return lines.join("\n") + "\n";
}

function renderService(sys: DeclaredSystemIR, w: WorkloadModel): string {
  const lines: string[] = [];
  lines.push("apiVersion: v1");
  lines.push("kind: Service");
  lines.push("metadata:");
  lines.push(`  name: ${w.name}`);
  lines.push(...commonLabels(sys, w.name));
  lines.push("spec:");
  lines.push("  type: ClusterIP");
  lines.push("  selector:");
  lines.push(`    app.kubernetes.io/name: ${w.name}`);
  lines.push("  ports:");
  lines.push(`    - port: ${w.servicePort}`);
  lines.push(`      targetPort: ${w.containerPort}`);
  lines.push("      protocol: TCP");
  return lines.join("\n") + "\n";
}

function renderConfigMap(sys: DeclaredSystemIR, w: WorkloadModel): string {
  const lines: string[] = [];
  lines.push("apiVersion: v1");
  lines.push("kind: ConfigMap");
  lines.push("metadata:");
  lines.push(`  name: ${w.name}-config`);
  lines.push(...commonLabels(sys, w.name));
  lines.push("data:");
  for (const e of [...w.configEnv, ...w.deployEnv.filter((d) => !d.secretKey)]) {
    lines.push(`  ${e.name}: ${JSON.stringify(e.value)}`);
  }
  return lines.join("\n") + "\n";
}

function renderSecret(sys: DeclaredSystemIR, workloads: WorkloadModel[]): string {
  const lines: string[] = [];
  lines.push("apiVersion: v1");
  lines.push("kind: Secret");
  lines.push("metadata:");
  lines.push(`  name: ${PART_OF(sys)}-secrets`);
  lines.push(`  labels:`);
  lines.push(`    app.kubernetes.io/part-of: ${PART_OF(sys)}`);
  lines.push("type: Opaque");
  lines.push("stringData:");
  // Every value is the operator's: a dev value would be public.
  for (const w of workloads) {
    const shapes = new Map(
      [...w.dbEnv, ...w.channelEnv].map((e) => [e.name, connectionShape(e.value)]),
    );
    for (const e of secretRefsOf(w)) {
      const shape = shapes.get(e.name);
      if (shape) lines.push(`  # ${shape}`);
      lines.push(`  ${e.secretKey}: ""`);
    }
  }
  return lines.join("\n") + "\n";
}

/** Raw broker workload — Deployment + Service (+ file ConfigMap), the
 *  chart-defaults view of the enabled-gated broker subchart (5b). */
function renderBroker(sys: DeclaredSystemIR, b: BrokerModel): string {
  const lines: string[] = [];
  if (b.files.length > 0) {
    lines.push("apiVersion: v1");
    lines.push("kind: ConfigMap");
    lines.push("metadata:");
    lines.push(`  name: ${b.name}-files`);
    lines.push(...commonLabels(sys, b.name));
    lines.push("data:");
    for (const f of b.files) {
      lines.push(`  ${f.fileName}: |`);
      for (const l of f.content.replace(/\n$/, "").split("\n")) lines.push(`    ${l}`);
    }
    lines.push("---");
  }
  const credential = brokerCredentialLines(b, `${b.name}-credentials`);
  lines.push("apiVersion: v1");
  lines.push("kind: Secret");
  lines.push("metadata:");
  lines.push(`  name: ${b.name}-credentials`);
  lines.push(...commonLabels(sys, b.name));
  lines.push("type: Opaque");
  lines.push("stringData:");
  // Empty passwords, which every broker refuses: fill them in.
  lines.push(`  ${b.credential.key}: |-`);
  for (const l of b.credential
    .content(() => "")
    .trimEnd()
    .split("\n"))
    lines.push(`    ${l}`);
  lines.push("---");
  lines.push("apiVersion: apps/v1");
  lines.push("kind: Deployment");
  lines.push("metadata:");
  lines.push(`  name: ${b.name}`);
  lines.push(...commonLabels(sys, b.name));
  lines.push("spec:");
  lines.push("  replicas: 1");
  lines.push("  selector:");
  lines.push("    matchLabels:");
  lines.push(`      app.kubernetes.io/name: ${b.name}`);
  lines.push("  template:");
  lines.push("    metadata:");
  lines.push("      labels:");
  lines.push(`        app.kubernetes.io/name: ${b.name}`);
  lines.push("    spec:");
  lines.push("      containers:");
  lines.push(`        - name: ${b.name}`);
  lines.push(`          image: ${b.image}`);
  if (b.args.length > 0) {
    lines.push(`          args: [${b.args.map((a) => JSON.stringify(a)).join(", ")}]`);
  }
  lines.push("          ports:");
  lines.push(`            - containerPort: ${b.port}`);
  if (b.env.length > 0 || credential.env.length > 0) {
    lines.push("          env:");
    for (const [k, v] of b.env) {
      lines.push(`            - name: ${k}`);
      // Raw view: the service is plainly named, so the fullname prefix
      // slot resolves to nothing.
      lines.push(`              value: ${JSON.stringify(v.replaceAll("%s-", ""))}`);
    }
    lines.push(...credential.env);
  }
  if (b.files.length > 0 || credential.mount.length > 0) {
    lines.push("          volumeMounts:");
    for (const f of b.files) {
      lines.push(`            - name: files`);
      lines.push(`              mountPath: ${f.mountPath}`);
      lines.push(`              subPath: ${f.fileName}`);
    }
    lines.push(...credential.mount);
  }
  lines.push(...brokerProbeLines(b));
  if (b.files.length > 0 || credential.volume.length > 0) lines.push("      volumes:");
  if (b.files.length > 0) {
    lines.push("        - name: files");
    lines.push("          configMap:");
    lines.push(`            name: ${b.name}-files`);
  }
  lines.push(...credential.volume);
  lines.push("---");
  lines.push("apiVersion: v1");
  lines.push("kind: Service");
  lines.push("metadata:");
  lines.push(`  name: ${b.name}`);
  lines.push(...commonLabels(sys, b.name));
  lines.push("spec:");
  lines.push("  type: ClusterIP");
  lines.push("  selector:");
  lines.push(`    app.kubernetes.io/name: ${b.name}`);
  lines.push("  ports:");
  lines.push(`    - port: ${b.port}`);
  lines.push(`      targetPort: ${b.port}`);
  return lines.join("\n") + "\n";
}

/** The `rules[].http.paths` of a gateway's Ingress: `/api` to the parts'
 *  backend, then each gathered path to its part, the longer paths first.  A
 *  part is built under its path, so no rewrite is needed.  `service` names a
 *  deployable's Service; the raw manifests and the chart prefix differently. */
export function renderGatewayIngressPaths(
  routes: GatewayRoutes,
  service: (deployable: string) => string,
): string[] {
  const lines: string[] = [];
  const path = (p: string, deployable: string, port: number): void => {
    lines.push(`          - path: ${p}`);
    lines.push("            pathType: Prefix");
    lines.push("            backend:");
    lines.push("              service:");
    lines.push(`                name: ${service(deployable)}`);
    lines.push("                port:");
    lines.push(`                  number: ${port}`);
  };
  // The gateway's own `/_gateway` (its apps list) goes to its own workload,
  // which runs only when it lists apps.
  if (routes.apps) path(GATEWAY_BASE_PATH, routes.gateway, GATEWAY_SELF_PORT);
  if (routes.api) path(API_BASE_PATH, routes.api.deployable, routes.api.servicePort);
  for (const part of routes.parts) path(part.path, part.deployable, part.servicePort);
  return lines;
}

/** The port the gateway's own service listens on in a cluster. */
const GATEWAY_SELF_PORT = 8080;

/** The nginx config of a gateway's own workload in a cluster: it answers only
 *  for itself (`/_gateway`), since the Ingress routes everything else. */
const GATEWAY_SELF_NGINX = [
  "server {",
  `  listen ${GATEWAY_SELF_PORT};`,
  `  location = ${GATEWAY_HEALTH_PATH} {`,
  "    access_log off;",
  '    return 200 "ok\\n";',
  "  }",
  `  location = ${GATEWAY_APPS_PATH} {`,
  "    alias /usr/share/nginx/gateway/apps.json;",
  "    default_type application/json;",
  '    add_header Cache-Control "no-store";',
  "  }",
  "  location / {",
  "    return 404;",
  "  }",
  "}",
].join("\n");

/** A gateway's own workload in a cluster: a ConfigMap carrying its apps list
 *  and nginx config, a Deployment serving them from the stock nginx image, and
 *  its Service.  `name` is the objects' name (the chart prefixes it); `labels`
 *  the indented label block under a `labels:` key.  Undefined when the gateway
 *  lists no apps: then the Ingress alone is the front door. */
export function renderGatewaySelfObjects(
  sys: DeclaredSystemIR,
  gateway: DeployableIR,
  name: string,
  labels: string[],
  translations?: GatewayTranslations,
): string | undefined {
  const apps = renderGatewayApps(sys, gateway, translations);
  if (apps === undefined) return undefined;
  const indent = (text: string, n: number): string[] =>
    text.split("\n").map((l) => `${" ".repeat(n)}${l}`.trimEnd());
  const lines: string[] = [];
  lines.push("apiVersion: v1");
  lines.push("kind: ConfigMap");
  lines.push("metadata:");
  lines.push(`  name: ${name}`);
  lines.push(...labels);
  lines.push("data:");
  lines.push("  default.conf: |");
  lines.push(...indent(GATEWAY_SELF_NGINX, 4));
  lines.push("  apps.json: |");
  lines.push(...indent(apps.trimEnd(), 4));
  lines.push("---");
  lines.push("apiVersion: apps/v1");
  lines.push("kind: Deployment");
  lines.push("metadata:");
  lines.push(`  name: ${name}`);
  lines.push(...labels);
  lines.push("spec:");
  lines.push("  replicas: 1");
  lines.push("  selector:");
  lines.push("    matchLabels:");
  lines.push(`      app.kubernetes.io/name: ${name}`);
  lines.push("  template:");
  lines.push("    metadata:");
  lines.push("      labels:");
  lines.push(`        app.kubernetes.io/name: ${name}`);
  lines.push("    spec:");
  lines.push("      containers:");
  lines.push("        - name: gateway");
  lines.push(`          image: ${GATEWAY_IMAGE}`);
  lines.push("          ports:");
  lines.push(`            - containerPort: ${GATEWAY_SELF_PORT}`);
  lines.push("          readinessProbe:");
  lines.push("            httpGet:");
  lines.push(`              path: ${GATEWAY_HEALTH_PATH}`);
  lines.push(`              port: ${GATEWAY_SELF_PORT}`);
  lines.push("          volumeMounts:");
  lines.push("            - name: config");
  lines.push("              mountPath: /etc/nginx/conf.d/default.conf");
  lines.push("              subPath: default.conf");
  lines.push("            - name: config");
  lines.push("              mountPath: /usr/share/nginx/gateway/apps.json");
  lines.push("              subPath: apps.json");
  lines.push("      volumes:");
  lines.push("        - name: config");
  lines.push("          configMap:");
  lines.push(`            name: ${name}`);
  lines.push("---");
  lines.push("apiVersion: v1");
  lines.push("kind: Service");
  lines.push("metadata:");
  lines.push(`  name: ${name}`);
  lines.push(...labels);
  lines.push("spec:");
  lines.push("  type: ClusterIP");
  lines.push("  selector:");
  lines.push(`    app.kubernetes.io/name: ${name}`);
  lines.push("  ports:");
  lines.push(`    - port: ${GATEWAY_SELF_PORT}`);
  lines.push(`      targetPort: ${GATEWAY_SELF_PORT}`);
  return lines.join("\n") + "\n";
}

function renderGatewayIngress(sys: DeclaredSystemIR, gateway: DeployableIR): string {
  const name = kName(gateway.name);
  const lines: string[] = [];
  lines.push("apiVersion: networking.k8s.io/v1");
  lines.push("kind: Ingress");
  lines.push("metadata:");
  lines.push(`  name: ${name}`);
  lines.push(...commonLabels(sys, name));
  lines.push("spec:");
  lines.push("  rules:");
  lines.push("    - http:");
  lines.push("        paths:");
  lines.push(...renderGatewayIngressPaths(buildGatewayRoutes(sys, gateway), kName));
  return lines.join("\n") + "\n";
}

/** Raw Kubernetes manifests under `k8s/` — the default render of the Helm
 *  chart.  A frontend's own Ingress is omitted (the chart ships it disabled by
 *  default); a gateway's is rendered, host-less, as the chart enables it. */
export function renderKubernetesManifests(
  sys: DeclaredSystemIR,
  translations?: GatewayTranslations,
): Map<string, string> {
  const out = emissionSink("system/kubernetes");
  const workloads = buildWorkloads(sys);
  for (const w of workloads) {
    out.set(`k8s/${w.name}-deployment.yaml`, renderDeployment(sys, w));
    out.set(`k8s/${w.name}-service.yaml`, renderService(sys, w));
    if (w.configEnv.length > 0) out.set(`k8s/${w.name}-config.yaml`, renderConfigMap(sys, w));
  }
  if (workloads.some((w) => secretRefsOf(w).length > 0)) {
    out.set("k8s/secret.yaml", renderSecret(sys, workloads));
  }
  for (const b of buildBrokers(sys)) {
    out.set(`k8s/${b.name}-broker.yaml`, renderBroker(sys, b));
  }
  for (const gw of gatewaysOf(sys)) {
    const name = kName(gw.name);
    out.set(`k8s/${name}-ingress.yaml`, renderGatewayIngress(sys, gw));
    const self = renderGatewaySelfObjects(sys, gw, name, commonLabels(sys, name), translations);
    if (self !== undefined) out.set(`k8s/${name}-gateway.yaml`, self);
  }
  return out;
}
