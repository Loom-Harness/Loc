// What a node consumer takes for a broker envelope: the decoder of the generated
// `host/channels.ts`, run as it is.  The transports park or drop what it throws on
// (`channels-{rabbit,kafka}-transport-run.test.ts`); no booted suite puts text on a wire.
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";

const source = (type: string, retention: string, auth: boolean) => `
system Acme {
  ${auth ? "user { id: string }\n  auth { provider: keycloak  enforcement: opt }" : ""}
  subdomain Sales {
    context Orders has handlers {
      aggregate Order has crud { status: string }
      published event OrderPlaced { order: Order id }
      channel Lifecycle { carries: OrderPlaced  ${retention} }
      workflow Note { orderId: Order id  create(p: OrderPlaced) by p.order { } }
    }
  }
  storage primary { type: postgres }
  storage bus { type: ${type} }
  resource state { for: Orders, kind: state, use: primary }
  channelSource lifecycleBus { for: Lifecycle, use: bus }
  deployable api {
    platform: node contexts: [Orders] resources: [state] channels: [lifecycleBus] port: 3000 serves: none
    ${auth ? "auth: required" : ""}
  }
}
`;

/** The generated decoder. */
async function decoder(...shape: Parameters<typeof source>) {
  const text = (await generateSystemFiles(source(...shape))).get("api/host/channels.ts")!;
  const parsed = ts.createSourceFile("channels.ts", text, ts.ScriptTarget.ES2022, true);
  const wanted = parsed.statements.filter(
    (s) =>
      (ts.isFunctionDeclaration(s) && s.name?.text === "envelopeIn") ||
      (ts.isVariableStatement(s) &&
        s.declarationList.declarations.some((d) => d.name.getText() === "TEXT_ATTRIBUTES")),
  );
  const { outputText } = ts.transpileModule(wanted.map((s) => s.getText()).join("\n"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  });
  const decode = new Function(`${outputText}\nreturn envelopeIn;`)() as (text: string) => unknown;
  return (envelope: unknown) => decode(JSON.stringify(envelope));
}

const SENT = {
  specversion: "1.0",
  id: "m1",
  type: "Orders.OrderPlaced",
  source: "/acme/api",
  time: "2026-01-01T00:00:00Z",
  channel: "Lifecycle",
  data: { order: "o1" },
};

describe("a broker envelope", () => {
  it.each([
    ["redis", "delivery: broadcast  retention: ephemeral"],
    ["rabbitmq", "delivery: queue  retention: work"],
    ["kafka", "key: order  delivery: broadcast  retention: log"],
  ])("with an attribute that is not text is malformed (%s)", async (type, retention) => {
    const decode = await decoder(type, retention, true);
    const origin = { tenantid: "t1", sentfrom: "t1", causedby: "ann" };
    expect(decode({ ...SENT, ...origin })).toEqual({ ...SENT, ...origin });
    for (const name of ["causedby", "tenantid", "sentfrom", "id", "type", "source"])
      for (const value of [{ id: "ann" }, ["ann"], 7, true])
        expect(() => decode({ ...SENT, ...origin, [name]: value }), name).toThrow(name);
    if (type === "kafka")
      expect(() => decode({ ...SENT, partitionkey: 7 })).toThrow("partitionkey");
    // An absent one stays absent, and one the app does not read says nothing.
    expect(decode({ ...SENT, causedby: null, traceflags: 1 })).toMatchObject({ causedby: null });
  });

  it("is not judged by an origin the app does not read", async () => {
    const decode = await decoder("redis", "delivery: broadcast  retention: ephemeral", false);
    expect(decode({ ...SENT, causedby: { id: "ann" } })).toMatchObject({ id: "m1" });
  });
});
