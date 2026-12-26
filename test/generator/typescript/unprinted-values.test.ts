// A hidden value in the server's own log, run, not read: the generated
// aggregate is transpiled and driven, and every line it logs under `--trace`
// is captured.  No booted tier reads a trace line (the behavioural legs run
// without `--trace`).

import { randomUUID } from "node:crypto";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const SRC = `
system S {
  roles { hr }
  user { id: guid  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M { sensitivity { pii }
    context C has handlers {
      valueObject Key { label: string  raw: string secret }
      valueObject Phone { area: string  digits: string sensitive(pii) of this }
      aggregate Acct is optimisticallyConcurrent, has crud {
        name: string
        hash: string secret
        ssn: string sensitive(pii) of this internal = "the-ssn"
        pay: string mask unless currentUser.role == hr
        key: Key
        phone: Phone mask unless currentUser.role == hr
        invariant differs: hash != name
        operation renew(v: string) { ssn := v }
      }
    }
  }
  api A has routes(of: M)
  storage primary { type: postgres }
  resource cState { for: C, kind: state, use: primary }
  deployable d { platform: node, contexts: [C], dataSources: [cState], serves: A, port: 3000, auth: required }
}
language L { term Acct { plural: Accts } }`;

type Module = Record<string, unknown>;
type Row = { update(...values: unknown[]): void; renew(ssn: string): void };

/** The generated domain modules, with the request logger replaced by `lines`. */
async function load(lines: unknown[]) {
  const files = await generateSystemFiles(SRC, { emitTrace: true });
  const loaded = new Map<string, Module>();
  const stub: Module = {
    requestLog: () => ({ trace: (line: unknown) => lines.push(line) }),
    requestContext: () => undefined,
  };
  const need = (path: string): Module => {
    if (path.startsWith("d/platform/obs/")) return stub;
    if (!path.startsWith("d/")) return { uuidv7: randomUUID };
    const seen = loaded.get(path);
    if (seen) return seen;
    const source = files.get(path);
    if (source === undefined) throw new Error(`no generated module ${path}`);
    const js = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const exports: Module = {};
    loaded.set(path, exports);
    const from = new URL(`file:///${path}`);
    new Function("exports", "require", js)(exports, (spec: string) =>
      need(spec.startsWith(".") ? `${new URL(spec, from).pathname.slice(1)}.ts` : spec),
    );
    return exports;
  };
  return { Acct: need("d/c/acct.ts").Acct, vos: need("d/c/value-objects.ts") };
}

describe("what the generated node server prints of a hidden field", () => {
  const HIDDEN = ["the-hash", "the-ssn", "the-pay", "the-raw", "the-digits"];

  async function row(name = "Ada") {
    const lines: unknown[] = [];
    const { Acct, vos } = await load(lines);
    const make = (vo: string, ...of: string[]) =>
      new (vos[vo] as new (...a: string[]) => unknown)(...of);
    const values = {
      name,
      hash: "the-hash",
      pay: "the-pay",
      key: make("Key", "main", "the-raw"),
      phone: make("Phone", "020", "the-digits"),
    };
    const acct = (Acct as { create(v: object): Row }).create(values);
    return { acct, values, lines };
  }

  it("`inspect` shows none, and each other field", async () => {
    const { acct } = await row();
    const text = `${acct}`;
    for (const shown of ["Ada", "main"]) expect(text).toContain(shown);
    for (const hidden of HIDDEN) expect(text).not.toContain(hidden);
  });

  it("a trace line names the field it wrote and not its value", async () => {
    const { acct, values, lines } = await row();
    lines.length = 0;
    acct.update(...Object.values(values));
    acct.renew("the-ssn");
    const written = lines as { event: string; field?: string; value?: unknown }[];
    const of = (field: string) =>
      written.find((l) => l.event === "value_computed" && l.field === field)?.value;
    expect(of("name")).toBe("Ada");
    for (const field of ["hash", "ssn", "pay", "key", "phone"]) {
      expect([field, of(field)]).toEqual([field, "<redacted>"]);
    }
    const text = JSON.stringify(lines);
    for (const hidden of HIDDEN) expect(text).not.toContain(hidden);
  });

  it("a broken rule names the values it read, without a `secret`", async () => {
    const error = await row("the-hash").then(
      () => undefined,
      (e: { params?: object }) => e,
    );
    expect(error?.params).toEqual({ name: "the-hash" });
  });
});
