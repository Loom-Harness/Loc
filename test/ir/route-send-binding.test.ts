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

  it("admits query, path, form and part sources under their own wire names", async () => {
    expect(
      await codes(
        sys(
          `query Find { text: string  page: int?  code: string }
    queryHandler OnFind(q: Find): string extern { requires true }
    command Post { email: string  cv: bytes(max: 8)  note: string? }
    commandHandler OnPost(cmd: Post): string extern { requires true }`,
          `route GET "/find/{c}" send C.Find { text: query "q", page: query "p", code: path "c" }
    route POST "/post" send C.Post { email: form "e_mail", cv: part "cv", note: part "note" }`,
        ),
      ),
    ).toEqual([]);
  });

  it("refuses each misuse of the named sources", async () => {
    const cases: [string, string, string][] = [
      [
        `query Find { tags: string[] }`,
        `route GET "/find" send C.Find { tags: query "t" }`,
        "which one text value cannot carry",
      ],
      [
        `query Find { code: string }`,
        `route GET "/find" send C.Find { code: path "c" }`,
        "its path has no placeholder '{c}'",
      ],
      [
        `query Find { a: string  b: string }`,
        `route GET "/find" send C.Find { a: query "x", b: query "x" }`,
        'binds query "x" to more than one field',
      ],
      [
        `query Find { a: string }`,
        `route GET "/find" send C.Find { a: form "a" }`,
        "a GET request carries no body",
      ],
      [
        `command Post { n: int }`,
        `route POST "/post" send C.Post { n: part "n" }`,
        "neither `bytes(max: N)` nor `string`",
      ],
      [
        `command Post { a: string  b: string }`,
        `route POST "/post" send C.Post { a: form "a" }`,
        "would ride a JSON body",
      ],
      [
        `command Post { a: bytes(max: 8)  b: string }`,
        `route POST "/post" send C.Post { a: raw body, b: form "b" }`,
        "binds both the raw body and a form field or part",
      ],
    ];
    for (const [decl, route, want] of cases) {
      const handler = decl.startsWith("query")
        ? `queryHandler OnIt(q: ${decl.split(" ")[1]}): string extern { requires true }`
        : `commandHandler OnIt(cmd: ${decl.split(" ")[1]}): string extern { requires true }`;
      const msgs = await messages(sys(`${decl}\n    ${handler}`, route), "loom.route-send-binding");
      expect(msgs.join("\n"), route).toContain(want);
    }
  });

  it("admits a reply block over the handler's result record", async () => {
    expect(
      await codes(
        sys(
          `response Csv { content: string  name: string }
    query Export { since: string }
    queryHandler OnExport(q: Export): Csv extern { requires true }
    response Counted { total: int  note: string }
    query Count { tag: string }
    queryHandler OnCount(q: Count): Counted extern { requires true }`,
          `route GET "/x.csv" send C.Export reply { content: raw body "text/csv", name: attachment }
    route GET "/count" send C.Count reply { total: header "X-Total-Count" }`,
        ),
      ),
    ).toEqual([]);
  });

  it("refuses each misuse of a reply block", async () => {
    const REC = `response Out { content: string  name: string  n: int  tags: string[] }
    query Q { a: string }`;
    const cases: [string, string, string][] = [
      [
        `queryHandler OnQ(q: Q): string extern { requires true }`,
        `reply { a: raw body "text/plain" }`,
        "returns no declared record",
      ],
      [
        `queryHandler OnQ(q: Q): Out extern { requires true }`,
        `reply { nope: header "X-A" }`,
        "not a field of 'Out'",
      ],
      [
        `queryHandler OnQ(q: Q): Out extern { requires true }`,
        `reply { content: raw body "csv", name: attachment, n: header "X-N", tags: header "X-T" }`,
        "not a `type/subtype` media type",
      ],
      [
        `queryHandler OnQ(q: Q): Out extern { requires true }`,
        `reply { n: raw body "text/plain" }`,
        "neither `bytes(max: N)` nor `string`",
      ],
      [
        `queryHandler OnQ(q: Q): Out extern { requires true }`,
        `reply { content: raw body "text/plain", name: attachment }`,
        "no JSON remains to carry 'Out' field 'n', 'tags'",
      ],
      [
        `queryHandler OnQ(q: Q): Out extern { requires true }`,
        `reply { name: header "Set-Cookie" }`,
        "which the runtime writes itself",
      ],
      [
        `queryHandler OnQ(q: Q): Out extern { requires true }`,
        `reply { tags: header "X-Tags" }`,
        "one header carries one scalar",
      ],
      [
        `queryHandler OnQ(q: Q): Out extern { requires true }`,
        `reply { n: attachment }`,
        "is not a `string`",
      ],
      [
        `queryHandler OnQ(q: Q): Out extern { requires true }`,
        `reply { content: header "X-A", name: header "x-a" }`,
        "from more than one field",
      ],
    ];
    for (const [handler, reply, want] of cases) {
      const msgs = await messages(
        sys(`${REC}\n    ${handler}`, `route GET "/q" send C.Q ${reply}`),
        "loom.route-reply",
      );
      expect(msgs.join("\n"), reply).toContain(want);
    }
  });

  it("admits a redirect whose reply names its Location, and refuses one that does not", async () => {
    const decls = `response Target { url: string }
    query Go { code: string }
    queryHandler OnGo(q: Go): Target extern { requires true }`;
    expect(
      await codes(
        sys(
          decls,
          `httpStatus Go -> 302
    route GET "/s/{code}" send C.Go reply { url: header "Location" }`,
        ),
      ),
    ).toEqual([]);
    const noLocation = await messages(
      sys(
        decls,
        `httpStatus Go -> 302
    route GET "/s/{code}" send C.Go`,
      ),
      "loom.api-status-command-code",
    );
    expect(noLocation.join("\n")).toContain('with no `header "Location"` in its reply');
    const notModified = await messages(
      sys(
        decls,
        `httpStatus Go -> 304
    route GET "/s/{code}" send C.Go reply { url: header "Location" }`,
      ),
      "loom.api-status-command-code",
    );
    expect(notModified).toHaveLength(1);
    const body = await messages(
      sys(
        `response Target { url: string  note: string }
    query Go { code: string }
    queryHandler OnGo(q: Go): Target extern { requires true }`,
        `httpStatus Go -> 303
    route GET "/s/{code}" send C.Go reply { url: header "Location" }`,
      ),
      "loom.route-reply",
    );
    expect(body.join("\n")).toContain("answers a redirect, which carries no body");
  });

  it("refuses a deployable origin that is not an origin", async () => {
    const src = sys(
      `query Go { code: string }
    queryHandler OnGo(q: Go): string extern { requires true }`,
      `route GET "/s/{code}" send C.Go`,
    ).replace(
      "serves: A port: 8080",
      'serves: A origins: ["https://shop.example", "https://shop.example/path", "ftp://x"] port: 8080',
    );
    const msgs = await messages(src, "loom.deployable-origin");
    expect(msgs).toHaveLength(2);
  });

  it("refuses a reply block on a frozen backend", async () => {
    const msgs = await messages(
      sys(
        `response Csv { content: string  name: string }
    query Export { since: string }
    queryHandler OnExport(q: Export): Csv extern { requires true }`,
        `route GET "/x.csv" send C.Export reply { content: raw body "text/csv", name: attachment }`,
        "python",
      ),
      "loom.target-frozen-unsupported",
    );
    expect(msgs.some((m) => m.includes("`reply { … }` block"))).toBe(true);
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
