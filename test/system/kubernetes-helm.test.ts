// Opt-in k8s/helm deployment artifacts (D-K8S-*; docs/kubernetes.md).
// `generate system --k8s` emits a Helm chart (helm/) + raw manifests (k8s/)
// ALONGSIDE the always-present docker-compose.yml.  These tests pin the
// emitter-only contract: compose is never replaced, the DB connection is a
// Secret (external/managed), backends are ClusterIP, frontends get a gated
// Ingress.  The chart's single-replica guard for an `inMemory` by-id cache is
// pinned here as text for D-CACHE-BY-ID (docs/decisions); that it renders is
// review-tier.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { livePages } from "../_helpers/live-pages.js";
import { platformSource } from "../fixtures/corpus/backends.js";

async function filesFor(src: string, emitKubernetes: boolean): Promise<Map<string, string>> {
  return generateSystemFiles(src, { emitKubernetes });
}

// A backend (hono, needs DB) + a react frontend that targets it.
const SRC = `
system Shop {
  subdomain Catalog {
    context Products has handlers {
      aggregate Product is optimisticallyConcurrent { name: string  price: int }
    }
  }
  storage primary { type: postgres }
  resource st { for: Products, kind: state, use: primary }
  api ShopApi has routes(of: Catalog)
  ui Storefront has scaffold(subdomains: [Catalog], api: [ShopApi]) { }
  deployable api { platform: node contexts: [Products] serves: ShopApi dataSources: [st] port: 8080 }
  deployable web { platform: web design: mantine targets: api ui: Storefront { ShopApi: api } port: 3000 }
}
language Domain { term Product { plural: Products } }
`;

describe("kubernetes / helm emitter", () => {
  it("emits nothing under helm/ or k8s/ without the switch", async () => {
    const files = await filesFor(SRC, false);
    expect(files.has("docker-compose.yml")).toBe(true);
    expect([...files.keys()].some((p) => p.startsWith("helm/"))).toBe(false);
    expect([...files.keys()].some((p) => p.startsWith("k8s/"))).toBe(false);
  });

  it("emits the chart + raw manifests ALONGSIDE compose with --k8s", async () => {
    const files = await filesFor(SRC, true);
    // Compose is never replaced.
    expect(files.has("docker-compose.yml")).toBe(true);
    // Chart skeleton.
    expect(files.has("helm/Chart.yaml")).toBe(true);
    expect(files.has("helm/values.yaml")).toBe(true);
    expect(files.has("helm/templates/_helpers.tpl")).toBe(true);
    expect(files.has("helm/templates/NOTES.txt")).toBe(true);
    // One deployment + service per deployable, k8s-safe (hyphenated) names.
    expect(files.has("helm/templates/api-deployment.yaml")).toBe(true);
    expect(files.has("helm/templates/api-service.yaml")).toBe(true);
    expect(files.has("helm/templates/web-deployment.yaml")).toBe(true);
    // Raw render mirror.
    expect(files.has("k8s/api-deployment.yaml")).toBe(true);
    expect(files.has("k8s/web-service.yaml")).toBe(true);
  });

  it("routes the DB connection through a Secret, not inline env", async () => {
    const files = await filesFor(SRC, true);
    const dep = files.get("helm/templates/api-deployment.yaml")!;
    expect(dep).toContain("secretKeyRef");
    expect(dep).toContain("DATABASE_URL");
    // The dev connection string is NOT baked into the deployment.
    expect(dep).not.toContain("postgres://postgres:postgres@db");
    // The Secret carries the url the operator sets.
    const secret = files.get("helm/templates/secret.yaml")!;
    expect(secret).toContain("kind: Secret");
    expect(secret).toContain(".Values.api.database.url");
    // values.yaml shows the shape and holds no value.
    expect(files.get("helm/values.yaml")!).toContain(
      '    # postgres://postgres:<password>@<host>:5432/api\n    migratorUrl: ""',
    );
  });

  it("makes backends ClusterIP and only frontends get an (off-by-default) Ingress", async () => {
    const files = await filesFor(SRC, true);
    expect(files.get("helm/templates/api-service.yaml")!).toContain("type: ClusterIP");
    // Frontend gets an ingress template, gated on values.
    const ing = files.get("helm/templates/web-ingress.yaml")!;
    expect(ing).toContain("{{- if .Values.web.ingress.enabled }}");
    expect(ing).toContain("kind: Ingress");
    // Same-origin split: the SPA `targets: api`, so one host fronts both —
    // `/api` → the backend service (port 8080) and `/` → the SPA (port 3000).
    expect(ing).toContain("- path: /api");
    expect(ing).toMatch(/- path: \/api[\s\S]*name: {{ include "shop\.fullname" \. }}-api/);
    expect(ing).toMatch(/- path: \/api[\s\S]*number: 8080/);
    expect(ing).toMatch(/- path: \/\n[\s\S]*name: {{ include "shop\.fullname" \. }}-web/);
    expect(ing).toMatch(/- path: \/\n[\s\S]*number: 3000/);
    // `/api` must precede the `/` catch-all so the longer prefix wins.
    expect(ing.indexOf("- path: /api")).toBeLessThan(ing.indexOf("- path: /\n"));
    // Backend gets none.
    expect(files.has("helm/templates/api-ingress.yaml")).toBe(false);
    // Default-off ⇒ raw render (default values) omits ingress entirely.
    expect([...files.keys()].some((p) => p.startsWith("k8s/") && p.includes("ingress"))).toBe(
      false,
    );
  });

  it("gates every per-deployable workload on a default-true `enabled` flag", async () => {
    const files = await filesFor(SRC, true);
    // values.yaml carries the toggle per deployable, defaulting on.
    const values = files.get("helm/values.yaml")!;
    expect(values).toMatch(/api:\n(?:.*\n)*?\s+enabled: true/);
    expect(values).toMatch(/web:\n(?:.*\n)*?\s+enabled: true/);
    // Each workload template is wrapped so `--set <key>.enabled=false` drops it
    // (install one backend at a time) without touching the rendered default.
    for (const f of ["api-deployment", "api-service", "web-deployment", "web-service"]) {
      const tpl = files.get(`helm/templates/${f}.yaml`)!;
      const key = f.startsWith("api") ? "api" : "web";
      expect(tpl.startsWith(`{{- if .Values.${key}.enabled }}\n`)).toBe(true);
      expect(tpl.trimEnd().endsWith("{{- end }}")).toBe(true);
    }
    // The frontend ingress keeps its own inner gate, nested under `enabled`.
    const ing = files.get("helm/templates/web-ingress.yaml")!;
    expect(ing.startsWith("{{- if .Values.web.enabled }}\n")).toBe(true);
    expect(ing).toContain("{{- if .Values.web.ingress.enabled }}");
  });

  it("gives the backend a DB-aware readiness probe and a cheap liveness probe", async () => {
    const files = await filesFor(SRC, true);
    const dep = files.get("k8s/api-deployment.yaml")!;
    expect(dep).toContain("livenessProbe");
    expect(dep).toContain("path: /health");
    expect(dep).toContain("readinessProbe");
    expect(dep).toContain("path: /ready");
  });
});

// A Java backend carries SPRING_DATASOURCE_PASSWORD + a /health vs /ready
// split that diverges from its compose healthcheck — the two cases the
// secret-widening + probe-alignment rules exist for.
const JAVA_SRC = `
system Shop {
  subdomain Catalog {
    context Products has handlers {
      aggregate Product is optimisticallyConcurrent { name: string  price: int }
    }
  }
  storage primary { type: postgres }
  resource st { for: Products, kind: state, use: primary }
  api ShopApi has routes(of: Catalog)
  deployable api { platform: java contexts: [Products] serves: ShopApi dataSources: [st] port: 8080 }
}
language Domain { term Product { plural: Products } }
`;

describe("kubernetes / helm — secret widening + probe alignment", () => {
  it("routes a password env into the Secret, not the ConfigMap", async () => {
    const files = await filesFor(JAVA_SRC, true);
    const config = files.get("k8s/api-config.yaml")!;
    const secret = files.get("k8s/secret.yaml")!;
    // The password is a Secret entry…
    expect(secret).toContain("SPRING_DATASOURCE_PASSWORD".toLowerCase().replace(/_/g, "-"));
    expect(secret).toContain("kind: Secret");
    // …and never lands in the plaintext ConfigMap.
    expect(config).not.toContain("SPRING_DATASOURCE_PASSWORD");
    expect(config).not.toContain("postgres\n"); // password value not in config
    // The non-secret username stays config.
    expect(config).toContain("SPRING_DATASOURCE_USERNAME");
    const dep = files.get("k8s/api-deployment.yaml")!;
    expect(dep).toContain("name: SPRING_DATASOURCE_PASSWORD");
    expect(dep).toContain("secretKeyRef");
  });

  it("disables the interactive OpenAPI UI on backends by default (OPENAPI_UI=false)", async () => {
    const files = await filesFor(JAVA_SRC, true);
    // Prod-hardening: the k8s ConfigMap turns off the Swagger UI / FastAPI docs;
    // the /openapi.json spec stays available.  Compose leaves it on (dev loop).
    expect(files.get("k8s/api-config.yaml")!).toContain("OPENAPI_UI");
    expect(files.get("helm/templates/api-config.yaml")!).toContain("OPENAPI_UI");
  });

  it("aligns probes to /health (liveness) + /ready (readiness) from the operations contract", async () => {
    const files = await filesFor(JAVA_SRC, true);
    const dep = files.get("k8s/api-deployment.yaml")!;
    // Both endpoints exist on every backend; liveness is the cheap one.
    expect(dep).toMatch(/livenessProbe[\s\S]*?path: \/health/);
    expect(dep).toMatch(/readinessProbe[\s\S]*?path: \/ready/);
  });
});

// Broker channel wiring (M-T4.4 slice 5b): a wired channelSource gets an
// enabled-gated in-cluster broker workload in the chart (+ raw view), and
// each wired deployable's CHANNEL_*_URL rides the shared Secret with
// the §7 credentials — overridable per deployable via `channels:` values.
const BROKER_SRC = `
system Acme {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, has crud {
        customerId: string
        status: string
        operation place() {
          precondition status == "Draft"
          status := "Placed"
          emit OrderPlaced { order: id, at: now() }
        }
      }
      published event OrderPlaced { order: Order id, at: datetime }
      channel Lifecycle {
        carries: OrderPlaced
        delivery: broadcast
        retention: log
      }
    }
  }
  subdomain Fulfilment {
    context Shipping {
      aggregate Shipment is optimisticallyConcurrent, has crud {
        orderRef: Orders.Order id unchecked
        status: string
      }
      command CreateShipment { orderRef: Orders.Order id  status: string }
      commandHandler CreateShipment(cmd: CreateShipment): Shipment id {
        let o = Shipment.create(orderRef: cmd.orderRef, status: cmd.status)
        return o.id
      }

      workflow Fulfil {
        orderId: Orders.Order id
        create(p: Orders.OrderPlaced) by p.order {
          send CreateShipment { orderRef: p.order, status: "Pending" }
        }
      }
      response ShipmentResponse { orderRef: Orders.Order id, status: string, rowVersion: int }
    }
  }
  storage primary { type: postgres }
  storage bus { type: kafka }
  resource ordersState { for: Orders, kind: state, use: primary }
  resource shippingState { for: Shipping, kind: state, use: primary }
  channelSource lifecycleBus { for: Lifecycle, use: bus }
  deployable salesApi { platform: node contexts: [Orders] dataSources: [ordersState] channels: [lifecycleBus] port: 3000   serves: none
}
  deployable shipApi  { platform: node contexts: [Shipping] dataSources: [shippingState] channels: [lifecycleBus] port: 3001   serves: none
}
}
language Domain { term Order { plural: Orders } term Shipment { plural: Shipments } term Fulfil { plural: Fulfils } }
`;

describe("kubernetes / helm — broker channel wiring (M-T4.4 slice 5b)", () => {
  it("emits an enabled-gated broker workload in the chart with the §7 auth config", async () => {
    const files = await filesFor(BROKER_SRC, true);
    const broker = files.get("helm/templates/bus-broker.yaml") ?? "";
    expect(broker).toContain("{{- if .Values.brokers.bus.enabled }}");
    expect(broker).toContain("image: apache/kafka:4.1.0");
    expect(broker).toMatch(/readinessProbe:\n {12}tcpSocket:\n {14}port: 9092\n/);
    // SASL/PLAIN on the client listener; advertised host = the release-
    // prefixed broker Service.
    expect(broker).toContain(
      'value: "CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT,CLIENT:SASL_PLAINTEXT"',
    );
    expect(broker).toContain(
      'value: {{ printf "CLIENT://%[1]s-bus:9092,PLAINTEXT://%[1]s-bus:9094" (include "acme.fullname" .) | quote }}',
    );
    // Each deployable keeps its own password, derived from the operator's.
    expect(broker).toContain(
      'user_sales_api="{{ include `acme.brokerPassword` (list . `bus` `sales_api`) }}" user_ship_api="{{ include `acme.brokerPassword` (list . `bus` `ship_api`) }}"',
    );
    const values = files.get("helm/values.yaml") ?? "";
    expect(values).toContain("brokers:");
    expect(values).toContain("  bus:\n    enabled: true");
    expect(values).toContain('    password: ""');
    // Per-deployable channels override knob, empty by default.
    expect(values).toContain('    CHANNEL_LIFECYCLE_BUS_URL: ""');
  });

  it("routes the credentialed channel URL through the shared Secret with an in-cluster default", async () => {
    const files = await filesFor(BROKER_SRC, true);
    const secret = files.get("helm/templates/secret.yaml") ?? "";
    expect(secret).toContain(
      "{{- if and (not .Values.salesApi.channels.CHANNEL_LIFECYCLE_BUS_URL) .Values.brokers.bus.enabled }}",
    );
    expect(secret).toContain(
      'sales-api-channel-lifecycle-bus-url: "kafka://sales_api:{{ include `acme.brokerPassword` (list . `bus` `sales_api`) }}@{{ include `acme.fullname` . }}-bus:9092"',
    );
    const deployment = files.get("helm/templates/sales-api-deployment.yaml") ?? "";
    expect(deployment).toContain("- name: CHANNEL_LIFECYCLE_BUS_URL");
    expect(deployment).toContain("key: sales-api-channel-lifecycle-bus-url");
  });

  it("mirrors the broker + secret into the raw k8s/ view with plain service names", async () => {
    const files = await filesFor(BROKER_SRC, true);
    const broker = files.get("k8s/bus-broker.yaml") ?? "";
    expect(broker).toContain("image: apache/kafka:4.1.0");
    expect(broker).toContain('value: "CLIENT://bus:9092,PLAINTEXT://bus:9094"');
    const secret = files.get("k8s/secret.yaml") ?? "";
    // Raw manifests have no value of their own: the comment shows the shape.
    expect(secret).toContain(
      '  # kafka://sales_api:<password>@bus:9092\n  sales-api-channel-lifecycle-bus-url: ""',
    );
    expect(broker).toContain('user_sales_api="" user_ship_api=""');
  });

  it("mounts the generated rabbit definitions, which hold passwords, from a Secret on a rabbitmq storage", async () => {
    const rabbitSrc = BROKER_SRC.replace("type: kafka", "type: rabbitmq")
      .replace("delivery: broadcast", "delivery: queue")
      .replace("retention: log", "retention: work");
    const files = await filesFor(rabbitSrc, true);
    const broker = files.get("helm/templates/bus-broker.yaml") ?? "";
    expect(broker).toContain("kind: ConfigMap");
    expect(broker).toMatch(/kind: Secret[\s\S]*?definitions\.json: \|-/);
    expect(broker).toContain(
      '"password": "{{ include `acme.brokerPassword` (list . `bus` `sales_api`) }}"',
    );
    expect(broker).not.toContain("password_hash");
    expect(broker).toContain("secretName: ");
    expect(broker).toContain("mountPath: /etc/rabbitmq/definitions.json");
    expect(broker).toContain("image: rabbitmq:4-management-alpine");
  });

  it("emits no broker artifacts for a channel-less system", async () => {
    const files = await filesFor(SRC, true);
    for (const path of files.keys()) {
      expect(path).not.toContain("-broker.yaml");
    }
    expect(files.get("helm/values.yaml")).not.toContain("brokers:");
  });
});

// Deploy-tier env from the operations contract (wiring only — a chart's values
// and `required` guards are invisible to every compile and boot tier short of a
// cluster install).  A `use: <Api>` binding is wired to the server's Service; a
// mailer on a dev sidecar has no in-cluster answer, so the chart refuses to
// install until the operator sets it.
function corpusOnNode(name: string): string {
  return readFileSync(
    new URL(`../fixtures/corpus/${name}.ddd`, import.meta.url),
    "utf8",
  ).replaceAll("__PLATFORM__", platformSource("node"));
}

describe("kubernetes / helm — deploy-tier wiring", () => {
  it("wires a use: <Api> binding to the server's Service", async () => {
    const files = await filesFor(corpusOnNode("api-call"), true);
    expect(files.get("k8s/shipping-svc-config.yaml")).toContain(
      'ORDERS_URL: "http://orders-svc:4000"',
    );
    expect(files.get("helm/templates/shipping-svc-config.yaml")).toContain(
      'ORDERS_URL: {{ .Values.shippingSvc.wiring.ORDERS_URL | default (printf "http://%s-orders-svc:4000" ',
    );
    // The chart prefixes its Services with the release, so the plain name the
    // raw manifests use must not be the chart's default.
    expect(files.get("helm/values.yaml")).toMatch(
      /shippingSvc:[\s\S]*?wiring:[\s\S]*?ORDERS_URL: ""/,
    );
  });

  it("gives a declared env(…) client secret a Secret slot, never a ConfigMap value", async () => {
    const src = SRC.replace(
      "system Shop {",
      `system Shop {
  user { id: string }
  auth {
    enforcement: opt
    provider: keycloak
    oidc { issuer: env("OIDC_ISSUER") clientId: env("OIDC_CLIENT_ID") clientSecret: env("SHOP_IDP_SECRET") }
  }`,
    ).replace("port: 8080 }", "port: 8080 auth: required }");
    const files = await filesFor(src, true);
    expect(files.get("helm/values.yaml")).toMatch(
      /\napi:[\s\S]*?\n {2}secrets:[\s\S]*?\n {4}SHOP_IDP_SECRET: ""/,
    );
    expect(files.get("helm/templates/secret.yaml")).toContain(
      'api-shop-idp-secret: {{ required "set api.secrets.SHOP_IDP_SECRET" .Values.api.secrets.SHOP_IDP_SECRET | quote }}',
    );
    expect(files.get("k8s/secret.yaml")).toContain('api-shop-idp-secret: ""');
    for (const dir of ["k8s", "helm/templates"]) {
      expect(files.get(`${dir}/api-deployment.yaml`)).toContain("- name: SHOP_IDP_SECRET");
      expect(files.get(`${dir}/api-config.yaml`)).not.toContain("SHOP_IDP_SECRET");
    }
  });

  it("refuses the install until a sidecar-only endpoint is set", async () => {
    const files = await filesFor(corpusOnNode("resources"), true);
    // A mail URL can carry credentials, so it is a Secret entry.
    expect(files.get("k8s/secret.yaml")).toContain('d-mail-url: ""');
    expect(files.get("helm/templates/secret.yaml")).toContain(
      'd-mail-url: {{ required "set d.wiring.MAIL_URL" .Values.d.wiring.MAIL_URL | quote }}',
    );
    for (const dir of ["k8s", "helm/templates"]) {
      expect(files.get(`${dir}/d-config.yaml`)).not.toContain("MAIL_URL");
      expect(files.get(`${dir}/d-deployment.yaml`)).toContain("- name: MAIL_URL");
    }
  });
});

// String pin, not a booted claim: what it guards is a chart guard that only
// `helm template` evaluates (the opt-in k8s-validate tier renders the default
// replica count, which passes).
describe("kubernetes / helm — inMemory by-id cache", () => {
  const cached = (storageType: string) =>
    bindUiApis(`
system Shop {
  subdomain Catalog { context Products has handlers { aggregate Product is optimisticallyConcurrent, has crud { name: string } } }
  storage primary { type: postgres }
  storage hot { type: ${storageType} }
  resource st { for: Products, kind: state, use: primary }
  resource pc { for: Products, kind: cache, use: hot }
  api ShopApi has routes(of: Catalog)
  deployable api { platform: node contexts: [Products] serves: ShopApi dataSources: [st, pc] port: 8080 }
}
language Domain { term Product { plural: Products } }
`);

  it("refuses to render more than one replica of a deployable whose cache lives in its process", async () => {
    const deployment = (await filesFor(cached("inMemory"), true)).get(
      "helm/templates/api-deployment.yaml",
    )!;
    expect(deployment).toContain("{{- if gt (int .Values.api.replicas) 1 }}");
    expect(deployment).toContain("{{- fail ");
  });

  it("does not limit replicas when the cache is a shared redis store", async () => {
    const deployment = (await filesFor(cached("redis"), true)).get(
      "helm/templates/api-deployment.yaml",
    )!;
    expect(deployment).not.toContain("{{- fail ");
  });
});

// String pins: a rollout, a second release in a namespace and an ingress host
// are only observable on a cluster, and the cluster smoke installs one release
// of one backend once.
describe("kubernetes / helm — running in production", () => {
  const selectorBlocks = (yaml: string): string[] =>
    [...yaml.matchAll(/(?:matchLabels|selector):\n((?: +app\.kubernetes\.io\/.*\n)+)/g)].map(
      (m) => m[1]!,
    );

  it("puts the release name in every selector and pod label", async () => {
    const files = await filesFor(BROKER_SRC, true);
    let seen = 0;
    for (const [path, body] of files) {
      if (!path.startsWith("helm/templates/")) continue;
      for (const block of selectorBlocks(body)) {
        seen++;
        expect(block, path).toContain("app.kubernetes.io/instance: {{ .Release.Name }}");
      }
      if (!body.includes("kind: Deployment")) continue;
      expect(body, path).toMatch(
        / {6}labels:\n {8}app\.kubernetes\.io\/name: .*\n {8}app\.kubernetes\.io\/instance: /,
      );
    }
    expect(seen).toBeGreaterThanOrEqual(6);
  });

  it("restarts the pods when only the ConfigMap or the Secret changed", async () => {
    const files = await filesFor(SRC, true);
    const api = files.get("helm/templates/api-deployment.yaml")!;
    expect(api).toContain(
      'checksum/config: {{ include (print $.Template.BasePath "/api-config.yaml") . | sha256sum }}',
    );
    expect(api).toContain(
      'checksum/secret: {{ include (print $.Template.BasePath "/secret.yaml") . | sha256sum }}',
    );
    // A frontend reads no Secret, so another workload's never restarts it.
    expect(files.get("helm/templates/web-deployment.yaml")).not.toContain("checksum/secret");
  });

  it("lets a pod migrate for as long as startupSeconds before liveness counts", async () => {
    const files = await filesFor(SRC, true);
    expect(files.get("helm/values.yaml")).toContain("  startupSeconds: 1800");
    expect(files.get("helm/templates/api-deployment.yaml")).toMatch(
      /startupProbe:\n {12}httpGet:\n {14}path: \/health\n.*\n {12}periodSeconds: 5\n {12}failureThreshold: \{\{ max 1 \(div \(int \.Values\.api\.startupSeconds\) 5\) \}\}/,
    );
    expect(files.get("k8s/api-deployment.yaml")).toContain("failureThreshold: 360");
  });

  it("keeps serving for a moment after the pod is told to stop", async () => {
    const files = await filesFor(SRC, true);
    for (const dir of ["k8s", "helm/templates"]) {
      for (const w of ["api", "web"]) {
        expect(files.get(`${dir}/${w}-deployment.yaml`)).toMatch(
          /preStop:\n {14}exec:\n {16}command: \["sleep", "5"\]/,
        );
      }
    }
  });

  it("refuses the install until each secret is set, and ships no dev value", async () => {
    const elixir = JAVA_SRC.replace("platform: java", "platform: elixir design: coreComponents");
    const rabbit = BROKER_SRC.replace("type: kafka", "type: rabbitmq")
      .replace("delivery: broadcast", "delivery: queue")
      .replace("retention: log", "retention: work");
    for (const [src, knobs] of [
      [SRC, ["database.url", "database.migratorUrl", "secrets.SCRAPE_TOKEN"]],
      [JAVA_SRC, ["database.url", "secrets.SPRING_DATASOURCE_PASSWORD"]],
      [elixir, ["database.url", "secrets.SECRET_KEY_BASE"]],
      [BROKER_SRC, []],
      [rabbit, []],
      [
        BROKER_SRC.replace("type: kafka", "type: redis").replace(
          "retention: log",
          "retention: ephemeral",
        ),
        [],
      ],
    ] as const) {
      const files = await filesFor(src, true);
      const secret = files.get("helm/templates/secret.yaml")!;
      for (const knob of knobs) {
        expect(secret).toContain(`{{ required "set api.${knob}" .Values.api.${knob} | quote }}`);
        expect(files.get("helm/README.md")).toContain(`\`api.${knob}\``);
      }
      // The compose file has these; no cluster artefact may.
      const compose = files.get("docker-compose.yml")!;
      const dev = [...compose.matchAll(/(?:SCRAPE_TOKEN|SECRET_KEY_BASE): "([^"]+)"/g)].map(
        (m) => m[1]!,
      );
      for (const [path, body] of files) {
        if (!/^(helm|k8s)\//.test(path)) continue;
        for (const value of [...dev, ":postgres@", "Password=postgres", "_runtime@", "dev-bus"]) {
          expect(body, path).not.toContain(value);
        }
      }
    }
  });

  it("lets a sign-in return to the hosts of the Ingresses in front of the backend", async () => {
    const src = SRC.replace(
      "system Shop {",
      `system Shop {
  user { id: string }
  auth {
    enforcement: opt
    provider: keycloak
    oidc { issuer: env("OIDC_ISSUER") clientId: env("OIDC_CLIENT_ID") }
  }`,
    ).replace("port: 8080 }", "port: 8080 auth: required }");
    const config = (await filesFor(src, true)).get("helm/templates/api-config.yaml")!;
    expect(config).toContain("{{- if and .Values.web.enabled .Values.web.ingress.enabled }}");
    expect(config).toContain('OIDC_RETURN_ORIGINS: {{ join "," (uniq $origins) | quote }}');
    // A backend that signs nobody in gets no such setting.
    expect((await filesFor(SRC, true)).get("helm/templates/api-config.yaml")).not.toContain(
      "OIDC_RETURN_ORIGINS",
    );
  });

  it("bounds the Erlang VM's port table, which the open-file limit would size", async () => {
    const elixir = JAVA_SRC.replace("platform: java", "platform: elixir design: coreComponents");
    const files = await filesFor(elixir, true);
    for (const dir of ["k8s", "helm/templates"]) {
      expect(files.get(`${dir}/api-config.yaml`)).toContain('ERL_MAX_PORTS: "65536"');
    }
  });

  it("prints --set flags that helm accepts", async () => {
    const notes = (await filesFor(SRC, true)).get("helm/templates/NOTES.txt")!;
    expect(notes).toContain(
      "--set web.ingress.enabled=true \\\n  --set web.ingress.host=app.example.com",
    );
  });

  it("says in the chart's README what an older release needs before its upgrade", async () => {
    const readme = (await filesFor(SRC, true)).get("helm/README.md")!;
    expect(readme).toContain("kubectl delete deployment -l app.kubernetes.io/part-of=shop");
  });
});

// String pins: the host check and the config loader are the static server's
// own settings; the smoke tests reach the page as localhost on a writable disk.
describe("web image on the shadcn pack", () => {
  it("answers for any hostname and writes no file", async () => {
    const files = await filesFor(
      livePages(SRC.replace("design: mantine", "design: shadcn")),
      false,
    );
    expect(files.get("web/vite.config.ts")).toMatch(/preview: \{[^\n]*allowedHosts: true/);
    expect(files.get("web/vite.config.ts")).not.toMatch(/server: \{[^\n]*allowedHosts/);
    // `native` runs the config as a module, where `__dirname` does not exist.
    expect(files.get("web/vite.config.ts")).not.toContain("__dirname");
    expect(files.get("web/Dockerfile")).toContain('"--configLoader", "native"');
  });
});
