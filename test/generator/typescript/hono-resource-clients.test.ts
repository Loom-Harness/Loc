// Phase 2.4 foundation — hono emits boot-time client modules + deps for
// objectStore / queue / api resources a deployable wires.  No call-sites.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const SRC = `
system Sys {
  subdomain Sales {
    context Sales has handlers { aggregate Order is optimisticallyConcurrent { name: string } }
  }
  storage pg    { type: postgres }
  storage files { type: s3,    config: { region: "eu-central-1", bucket: "app-files" } }
  storage bus   { type: rabbitmq, config: { vhost: "/" } }
  storage pay   { type: restApi,  config: { baseUrl: "https://pay.example.com" } }

  resource salesState { for: Sales, kind: state,       use: pg }
  resource salesFiles { for: Sales, kind: objectStore, use: files }
  resource salesJobs  { for: Sales, kind: queue,       use: bus }
  resource salesApi   { for: Sales, kind: api,         use: pay }

  deployable api {
    platform: node
    contexts: [Sales]
    dataSources: [salesState, salesFiles, salesJobs, salesApi]
    port: 3000
    serves: none
}
}
`;

describe("hono resource-client emission", () => {
  it("emits one client module per sourceType with the resource's config", async () => {
    const files = await generateSystemFiles(SRC);
    const s3 = files.get("api/platform/resources/s3.ts")!;
    expect(s3).toMatch(/S3Client/);
    expect(s3).toMatch(/from "@aws-sdk\/client-s3";/);
    expect(s3).toMatch(/export const salesFiles = new S3Client\(\{/);
    expect(s3).toMatch(/salesFilesBucket = .*"app-files"/);
    expect(s3).toMatch(/"eu-central-1"/);

    const mq = files.get("api/platform/resources/rabbitmq.ts")!;
    expect(mq).toMatch(/import \* as amqp from "amqplib";/);
    expect(mq).toMatch(/export async function salesJobs\$enqueue\(message: unknown\)/);

    const api = files.get("api/platform/resources/restApi.ts")!;
    expect(api).toMatch(/salesApiBaseUrl = .*"https:\/\/pay.example.com"/);
    expect(api).toMatch(/export async function salesApi\$get\(path: string\)/);
  });

  it("adds the client deps to package.json and side-effect-imports the modules at boot", async () => {
    const files = await generateSystemFiles(SRC);
    const pkg = files.get("api/package.json")!;
    expect(pkg).toMatch(/"@aws-sdk\/client-s3"/);
    expect(pkg).toMatch(/"amqplib"/);

    const index = files.get("api/host/index.ts")!;
    expect(index).toMatch(/import "\.\.\/platform\/resources\/s3";/);
    expect(index).toMatch(/import "\.\.\/platform\/resources\/rabbitmq";/);
    expect(index).toMatch(/import "\.\.\/platform\/resources\/restApi";/);
  });

  it("emits nothing extra for a postgres-only deployable (byte-identical path)", async () => {
    const postgresOnly = `
system Sys {
  subdomain Sales { context Sales has handlers { aggregate Order is optimisticallyConcurrent { name: string } } }
  storage pg { type: postgres }
  resource salesState { for: Sales, kind: state, use: pg }
  deployable api { platform: node, contexts: [Sales], dataSources: [salesState], port: 3000, serves: none
}
}
`;
    const files = await generateSystemFiles(postgresOnly);
    expect([...files.keys()].some((k) => k.startsWith("api/resources/"))).toBe(false);
    expect(files.get("api/package.json")!).not.toMatch(/aws-sdk|amqplib/);
    expect(files.get("api/host/index.ts")!).not.toMatch(/\.\/resources\//);
  });
});
