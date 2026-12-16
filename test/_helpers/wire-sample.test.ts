import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { renderSystemOpenApi } from "../../src/system/openapi.js";
import { buildLoomModel } from "./index.js";
import { sampleWireBody, sampleWireValue, type WireOpenApiDocument } from "./wire-sample.js";

// The synthesizer is only worth having if it follows the REAL emitted spec, so
// every case here builds the document through `renderSystemOpenApi` (the function
// behind `contracts/<deployable>.openapi.json`) rather than a hand-written schema.

const here = path.dirname(fileURLToPath(import.meta.url));

async function specOf(src: string): Promise<WireOpenApiDocument> {
  const loom = await buildLoomModel(src);
  const docs = renderSystemOpenApi(loom.systems[0]!);
  return JSON.parse([...docs.values()][0]!) as WireOpenApiDocument;
}

describe("sampleWireBody", () => {
  it("covers every reference-document vocabulary member, required members only", async () => {
    const spec = await specOf(`
system S {
  subdomain D {
    context C with scaffoldHandlers {
      enum Status { Draft, Live }
      valueobject Address { street: string  zip: string? }
      aggregate Other with crudish { name: string }
      aggregate Thing with crudish {
        title: string
        status: Status
        price: money
        ratio: decimal
        count: int
        ok: bool
        at: datetime
        tags: string[]
        home: Address
        other: Other id
        note: string?
      }
      repository Others for Other { }
      repository Things for Thing { }
    }
  }
  api A with scaffoldApi(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 }
}`);
    expect(sampleWireBody(spec, "Thing")).toEqual({
      id: "00000000-0000-4000-8000-000000000001",
      title: "sample",
      status: "Draft",
      price: "sample",
      ratio: 1,
      count: 1,
      ok: false,
      at: "sample",
      tags: [],
      home: { street: "sample" },
      other: "sample",
      rowVersion: 1,
    });
  });

  it("yields exactly the auth-gate fixture's wire members (incl. rowVersion)", async () => {
    const src = fs.readFileSync(
      path.join(here, "..", "e2e", "fixtures", "auth-gate-e2e", "auth-gate.ddd"),
      "utf-8",
    );
    const body = sampleWireBody(await specOf(src), "Job");
    expect(Object.keys(body).sort()).toEqual(["id", "rowVersion", "status", "title"]);
    expect(body.rowVersion).toBe(1);
  });

  it("fails loudly on a schema it cannot satisfy rather than guessing", () => {
    const doc: WireOpenApiDocument = { components: { schemas: {} } };
    expect(() => sampleWireBody(doc, "Missing")).toThrow(/no 'MissingResponse' schema/);
    expect(() => sampleWireValue({ type: "string", format: "ipv6" }, doc)).toThrow(
      /unknown string format/,
    );
    expect(() => sampleWireValue({ $ref: "#/components/schemas/Gone" }, doc)).toThrow(
      /unresolvable/,
    );
    expect(() => sampleWireValue({ type: "object", properties: {}, required: ["x"] }, doc)).toThrow(
      /required member 'x'/,
    );
  });
});
