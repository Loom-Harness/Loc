// How the node resource clients fail: an empty variable falls back to the
// declared setting, and a call that fails raises the failure the error ladder
// answers 502.  The booted 502 is `test/fixtures/corpus/resource-call-fails`;
// these read the emitted text for what one boot cannot reach (every client,
// and the absence of a `??` fallback).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const SRC = `
system Sys {
  subdomain Sales {
    context Sales has handlers { aggregate Order is optimisticallyConcurrent { name: string } }
    context Stock has handlers { aggregate Item is optimisticallyConcurrent { name: string } }
  }
  storage pg    { type: postgres }
  storage files { type: s3,       config: { region: "eu-central-1", bucket: "app-files" } }
  storage disk  { type: localDisk }
  storage bus   { type: rabbitmq, config: { vhost: "/" } }
  storage pay   { type: restApi,  config: { baseUrl: "https://pay.example.com" } }
  storage mail  { type: smtp,     config: { from: "no-reply@shop.test" } }

  resource salesState { for: Sales, kind: state,       use: pg }
  resource salesFiles { for: Sales, kind: objectStore, use: files }
  resource stockState { for: Stock, kind: state,       use: pg }
  resource stockDisk  { for: Stock, kind: objectStore, use: disk }
  resource salesJobs  { for: Sales, kind: queue,       use: bus }
  resource salesApi   { for: Sales, kind: api,         use: pay }
  resource salesMail  { for: Sales, kind: mailer,      use: mail }

  deployable api {
    platform: node
    contexts: [Sales, Stock]
    dataSources: [salesState, salesFiles, stockState, stockDisk, salesJobs, salesApi, salesMail]
    port: 3000
    serves: none
  }
}
`;

describe("node resource clients", () => {
  it("read no setting with a fallback an empty variable would defeat", async () => {
    const files = await generateSystemFiles(SRC);
    const clients = [...files].filter(([p]) => p.startsWith("api/platform/resources/"));
    expect(clients.length).toBeGreaterThan(5);
    for (const [path, text] of clients) {
      expect(text, path).not.toMatch(/process\.env\.\w+ \?\? "[^"]/);
    }
  });

  it("run every verb as an outside call", async () => {
    const files = await generateSystemFiles(SRC);
    for (const kind of ["s3", "localDisk", "rabbitmq", "restApi"]) {
      const text = files.get(`api/platform/resources/${kind}.ts`)!;
      const verbs = text.match(/^export async function \w+\$\w+\(/gm) ?? [];
      const wrapped = text.match(/return upstreamCall\(/g) ?? [];
      expect(verbs.length, kind).toBeGreaterThan(0);
      expect(wrapped.length, kind).toBe(verbs.length);
    }
  });
});
