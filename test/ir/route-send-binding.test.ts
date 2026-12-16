import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";

// A `send` route's binding block and the `bytes(max: N)` type it binds the raw
// body to: the validator rules.  The runtime behaviour (the raw body reaching
// the handler byte for byte, 413 past the maximum, the header binding, a JSON
// base64 field's 422) is the `webhook-binding` corpus fixture's.

const sys = (decls: string, routes: string, platform = "node") => `
system S {
  subdomain M { context C with scaffoldHandlers {
    ${decls}
  } }
  api A with scaffoldApi(of: M) {
    ${routes}
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${platform} contexts: [C] dataSources: [st] serves: A port: 8080 }
}`;

const HOOK = `
    command Hook { payload: bytes(max: 1024)  signature: string }
    commandHandler OnHook(cmd: Hook): string extern { requires true }`;

async function codes(src: string): Promise<string[]> {
  const report = await validate(src);
  return report.diagnostics.filter((d) => d.severity === "error").map((d) => d.code ?? "");
}

async function messages(src: string, code: string): Promise<string[]> {
  const report = await validate(src);
  return report.diagnostics.filter((d) => d.code === code).map((d) => d.message);
}

describe("route binding block", () => {
  it("admits a raw body bound to a bytes field and a header bound to a string field", async () => {
    expect(
      await codes(
        sys(
          HOOK,
          `route POST "/hooks" send C.Hook { payload: raw body, signature: header "X-Sig" }`,
        ),
      ),
    ).toEqual([]);
  });

  it("admits a header-only binding beside a JSON body (#6911)", async () => {
    expect(
      await codes(
        sys(
          `command Ping { note: string  trace: string? }
    commandHandler OnPing(cmd: Ping): string extern { requires true }`,
          `route POST "/ping" send C.Ping { trace: header "X-Trace" }`,
        ),
      ),
    ).toEqual([]);
  });

  it("refuses a raw body bound to a field that is not bytes", async () => {
    const msgs = await messages(
      sys(
        `command Hook { payload: string }
    commandHandler OnHook(cmd: Hook): string extern { requires true }`,
        `route POST "/hooks" send C.Hook { payload: raw body }`,
      ),
      "loom.route-send-binding",
    );
    expect(msgs.join("\n")).toContain("which is not a byte string");
  });

  it("refuses a header bound to a field that is not a string", async () => {
    const msgs = await messages(
      sys(
        `command Ping { n: int }
    commandHandler OnPing(cmd: Ping): string extern { requires true }`,
        `route POST "/ping" send C.Ping { n: header "X-N" }`,
      ),
      "loom.route-send-binding",
    );
    expect(msgs.join("\n")).toContain("A header is text");
  });

  it("refuses a JSON field beside a raw body", async () => {
    const msgs = await messages(
      sys(HOOK, `route POST "/hooks" send C.Hook { payload: raw body }`),
      "loom.route-send-binding",
    );
    expect(msgs.join("\n")).toContain("field 'signature' would ride a JSON body");
  });

  it("refuses a raw body on a bodyless method", async () => {
    const msgs = await messages(
      sys(
        HOOK.replace("command Hook", "query Hook").replace("commandHandler", "queryHandler"),
        `route GET "/hooks" send C.Hook { payload: raw body, signature: header "X-Sig" }`,
      ),
      "loom.route-send-binding",
    );
    expect(msgs.join("\n")).toContain("a GET request carries no body");
  });

  it("refuses a field bound both by the block and by a path placeholder", async () => {
    const msgs = await messages(
      sys(
        `command Ping { tag: string }
    commandHandler OnPing(cmd: Ping): string extern { requires true }`,
        `route POST "/ping/{tag}" send C.Ping { tag: header "X-Tag" }`,
      ),
      "loom.route-send-binding",
    );
    expect(msgs.join("\n")).toContain("its path placeholder '{tag}' binds it too");
  });

  it("refuses a header the runtime reads or writes itself, on any spelling", async () => {
    for (const header of [
      "Authorization",
      "Cookie",
      "Idempotency-Key",
      "X-Org-Context",
      "x-access-reason",
    ]) {
      const msgs = await messages(
        sys(
          `command Ping { note: string  who: string }
    commandHandler OnPing(cmd: Ping): string extern { requires true }`,
          `route POST "/ping" send C.Ping { who: header "${header}" }`,
        ),
        "loom.route-send-binding",
      );
      expect(msgs.join("\n"), header).toContain("which the runtime reads or writes itself");
    }
  });

  it("refuses a handler-form path placeholder that binds no parameter", async () => {
    const msgs = await messages(
      sys(
        `command Close { id: P id }
    commandHandler OnClose(cmd: Close): string extern { requires true }`,
        `route POST "/close/{orderId}" -> C.OnClose
    route POST "/close2/{id}" -> C.OnClose`,
      ).replace(
        "context C with scaffoldHandlers {",
        "context C with scaffoldHandlers {\n    aggregate P with crudish { name: string }",
      ),
      "loom.route-send-placeholder",
    );
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain("'{orderId}' names no parameter of 'OnClose'");
  });

  it("is refused on a frozen backend", async () => {
    const msgs = await messages(
      sys(
        HOOK,
        `route POST "/hooks" send C.Hook { payload: raw body, signature: header "X-Sig" }`,
        "python",
      ),
      "loom.target-frozen-unsupported",
    );
    expect(msgs.some((m) => m.includes("binding block"))).toBe(true);
    expect(msgs.some((m) => m.includes("`bytes(max: N)` field"))).toBe(true);
  });
});

describe("bytes(max: N)", () => {
  const record = (field: string, kind = "command") =>
    sys(
      `${kind} Upload { ${field} }
    ${kind === "query" ? "queryHandler" : "commandHandler"} OnUpload(${kind === "query" ? "q" : "cmd"}: Upload): string extern { requires true }`,
      `route POST "/uploads" send C.Upload`,
    );

  it("takes its maximum positionally or named", async () => {
    expect(await codes(record("blob: bytes(65536)"))).toEqual([]);
    expect(await codes(record("blob: bytes(max: 65536)"))).toEqual([]);
    expect(await codes(record("blob: bytes(max: 65536)?"))).toEqual([]);
  });

  it("requires a positive maximum named `max`", async () => {
    expect(await codes(record("blob: bytes"))).toContain("loom.bytes-max");
    expect(await codes(record("blob: bytes(0)"))).toContain("loom.bytes-max");
    expect(await codes(record("blob: bytes(size: 8)"))).toContain("loom.bytes-max");
  });

  it("stands only on a command or query record, as one value", async () => {
    expect(await codes(record("blob: bytes(max: 8)[]"))).toContain("loom.bytes-position");
    const stored = sys(
      `aggregate P with crudish { blob: bytes(max: 8) }
    repository Ps for P`,
      "",
    );
    expect(await codes(stored)).toContain("loom.bytes-position");
    const event = sys(`event Uploaded { blob: bytes(max: 8) }`, "");
    expect(await codes(event)).toContain("loom.bytes-position");
    const response = sys(`response Got { blob: bytes(max: 8) }`, "");
    expect(await codes(response)).toContain("loom.bytes-record");
  });
});
