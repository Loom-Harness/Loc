// Phase 4b — hono emits the full verb helper set + imports for queue/api
// and the remaining objectStore verbs.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { workflowText } from "../../_helpers/node-layout.js";

const SRC = `
system Sys {
  subdomain Sales { context Sales has handlers {
    aggregate Order is optimisticallyConcurrent { name: string }
    workflow Archive {
      create(name: string) {
      let url = salesFiles.signedUrl("k/" + name)
      let keys = salesFiles.list("k/")
      salesFiles.delete("k/" + name)
      salesJobs.enqueue(name)
      salesJobs.publish("events", name)
      let rate = salesApi.get("/rate")
      let res = salesApi.post("/charge", name)
    }
    }
  } }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  storage files { type: s3, config: { bucket: "app-files" } }
  storage bus { type: rabbitmq }
  storage pay { type: restApi, config: { baseUrl: "https://pay.example.com" } }
  resource salesState { for: Sales, kind: state, use: pg }
  resource salesFiles { for: Sales, kind: objectStore, use: files }
  resource salesJobs  { for: Sales, kind: queue, use: bus }
  resource salesApi   { for: Sales, kind: api, use: pay }
  deployable api { platform: node, contexts: [Sales], dataSources: [salesState, salesFiles, salesJobs, salesApi], port: 3000 serves: SalesApi }
}`;

describe("hono 4b verb emission", () => {
  it("emits objectStore list/signedUrl/delete helpers + presigner import/dep", async () => {
    const files = await generateSystemFiles(SRC);
    const s3 = files.get("api/platform/resources/s3.ts")!;
    expect(s3).toMatch(/getSignedUrl/);
    expect(s3).toMatch(/ListObjectsV2Command/);
    expect(s3).toMatch(/DeleteObjectCommand/);
    expect(s3).toMatch(/export async function salesFiles\$signedUrl/);
    expect(s3).toMatch(/export async function salesFiles\$list/);
    expect(s3).toMatch(/export async function salesFiles\$delete/);
    expect(files.get("api/package.json")!).toMatch(/@aws-sdk\/s3-request-presigner/);
  });

  it("emits queue enqueue/publish helpers", async () => {
    const files = await generateSystemFiles(SRC);
    const mq = files.get("api/platform/resources/rabbitmq.ts")!;
    expect(mq).toMatch(/export async function salesJobs\$enqueue/);
    expect(mq).toMatch(/export async function salesJobs\$publish/);
    expect(mq).toMatch(/assertQueue\("salesJobs"/);
  });

  it("emits api get/post helpers", async () => {
    const files = await generateSystemFiles(SRC);
    const api = files.get("api/platform/resources/restApi.ts")!;
    expect(api).toMatch(/export async function salesApi\$get/);
    expect(api).toMatch(/export async function salesApi\$post/);
  });

  it("imports every used helper into the workflow file", async () => {
    const files = await generateSystemFiles(SRC);
    const wf = workflowText(files);
    expect(wf).toMatch(/from "\.\.\/platform\/resources\/s3"/);
    expect(wf).toMatch(/from "\.\.\/platform\/resources\/rabbitmq"/);
    expect(wf).toMatch(/from "\.\.\/platform\/resources\/restApi"/);
    expect(wf).toMatch(/await salesFiles\$signedUrl\(/);
    expect(wf).toMatch(/await salesJobs\$publish\(/);
    expect(wf).toMatch(/await salesApi\$post\(/);
  });
});
