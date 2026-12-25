// A call on a hand-written route (`route <METHOD> <PATH> -> <Context>.<Handler>`)
// from a `test e2e`: `A.sum(a: 2, b: 3)`.
//
// What these tests pin, and why each matters:
//   - the REQUEST: the method comes off the route, each `{token}` is filled by
//     the argument of its name, and the rest rides the JSON body (the query
//     string on a GET / DELETE), which is the split every backend's
//     explicit-route emitter reads (`routedParamBindings`);
//   - the REFUSAL of an argument left out, which would render `undefined` into
//     a URL segment.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const head = (extra = "") => `
  system Routed {
    subdomain D {
      context Sales has handlers {
        aggregate Order has crud {
          code: string
        }
        command Echo { text: string }
        commandHandler Echo(cmd: Echo): string { return cmd.text }
        query Sum { a: int  b: int }
        queryHandler Sum(q: Sum): int { return q.a + q.b }
        command Note { sku: string  memo: string }
        commandHandler Note(cmd: Note): string { return cmd.memo }
      }
    }
    api A has routes(of: D) {
      route POST "/echo/{text}" send Sales.Echo
      route GET  "/sum/{a}/{b}" send Sales.Sum
      route POST "/notes/{sku}" send Sales.Note
    }
    storage pg { type: postgres }
    resource s { for: Sales, kind: state, use: pg }
    deployable d {
      platform: node
      contexts: [Sales]
      dataSources: [s]
      serves: A
      port: 4000
    }
${extra}
  }

language Domain { term Order { plural: Orders } }
`;

const SYS = head(`
    test e2e "routed handlers" against d {
      expect(A.echo(text: "hi")).toBe("hi")
      expect(A.sum(a: 2, b: 3)).toBe(5)
      expect(A.note(sku: "SKU-1", memo: "hello")).toBe("hello")
    }
`);

const e2eOf = async (src: string): Promise<string> =>
  (await generateSystemFiles(src)).get("e2e/Routed.e2e.test.ts") as string;

/** The phase-⑦ (IR-validate) diagnostic codes a source raises. */
async function codesOf(src: string): Promise<string[]> {
  const { model, errors } = await parseString(src);
  expect(errors).toEqual([]);
  // `LoomDiagnostic.code` is optional — an uncoded diagnostic is spelled so
  // rather than dropped, since a missing entry would read as "not raised".
  return validateLoomModel(toLoomModel(model)).map((d) => d.code ?? "<uncoded>");
}

/** The phase-⑦ diagnostics themselves, for message assertions. */
async function diagsOf(src: string): Promise<{ code: string; message: string }[]> {
  const { model } = await parseString(src);
  return validateLoomModel(toLoomModel(model)).map((d) => ({
    code: d.code ?? "<uncoded>",
    message: d.message,
  }));
}

describe("e2e routed handlers — the request", () => {
  it("takes the METHOD from the route, not from the verb name", async () => {
    const e2e = await e2eOf(SYS);
    expect(e2e).toContain('await route("POST", `${base}/api/echo/');
    expect(e2e).toContain("await get(`${base}/api/sum/");
  });

  it("substitutes each {token} from the param of the SAME NAME", async () => {
    const e2e = await e2eOf(SYS);
    // Two tokens, bound by name.
    expect(e2e).toContain(
      "`${base}/api/sum/${encodeURIComponent(String(2))}/${encodeURIComponent(String(3))}`",
    );
  });

  it("sends the params NO {token} binds as the JSON body", async () => {
    const e2e = await e2eOf(SYS);
    // `Note(sku, memo)` on `POST /notes/{sku}`: `sku` is path-bound, `memo` is
    // not — and every backend's emitter reads `memo` off `body.memo`.
    expect(e2e).toContain(
      '`${base}/api/notes/${encodeURIComponent(String("SKU-1"))}`, { memo: "hello" }',
    );
  });

  it("every emitted routed request is a route the api DECLARES", async () => {
    const { model } = await parseString(SYS);
    const declared = new Set<string>();
    for (const sys of toLoomModel(model).systems) {
      for (const api of sys.apis) {
        for (const r of api.routes) declared.add(`${r.method.toUpperCase()} /api${r.path}`);
      }
    }
    const emitted = new Set<string>();
    for (const m of (await e2eOf(SYS)).matchAll(
      /await (?:route\("(\w+)", |(get|post)\()`\$\{base\}([^`]*)`/g,
    )) {
      emitted.add(`${(m[1] ?? m[2]!).toUpperCase()} ${m[3]!.replace(/\$\{[^}]*\}/g, "{}")}`);
    }
    expect(emitted.size).toBe(3);
    for (const e of emitted) {
      // Collapse the declared `{token}` names the same way, so the comparison
      // is route-shape to route-shape.
      const shapes = new Set([...declared].map((d) => d.replace(/\{\w+\}/g, "{}")));
      expect(shapes, `emitted a request for an undeclared route: ${e}`).toContain(e);
    }
  });
});

describe("e2e routed handlers — the refusals", () => {
  it("accepts the well-formed calls with no diagnostic", async () => {
    // Non-vacuity for the refusals below: the same system minus the defect
    // must be clean, or a refusal could be firing for an unrelated reason.
    expect(await codesOf(SYS)).toEqual([]);
  });

  it("refuses an argument left out", async () => {
    const short = head(`
    test e2e "short call" against d {
      expect(A.sum(a: 2)).toBe(5)
    }
`);
    expect(await codesOf(short)).toContain("loom.e2e-call-argument");
  });

  it("takes a request record's fields as the arguments, not the record", async () => {
    const withRecord = (call: string) =>
      head(`
    test e2e "record call" against d {
      expect(${call}).toBe("SKU-1")
    }
`)
        .replace(
          "command Note { sku: string  memo: string }  commandHandler Note(cmd: Note): string { return cmd.memo }",
          `command Note { sku: string  memo: string }  commandHandler Note(cmd: Note): string { return cmd.memo }
        query FindSku { sku: string }
        queryHandler Lookup(q: FindSku): string { return q.sku }`,
        )
        .replace(
          `route POST "/notes/{sku}" send Sales.Note`,
          `route POST "/notes/{sku}" send Sales.Note
      route GET  "/lookup" send Sales.FindSku`,
        );
    expect(await codesOf(withRecord(`A.lookup(q: "SKU-1")`))).toEqual(["loom.e2e-call-argument"]);
    expect(await codesOf(withRecord(`A.lookup(sku: "SKU-1")`))).toEqual([]);
  });

  it("sends a bodyless method's unbound param on the query string", async () => {
    // `GET /quote` + `queryHandler Quote(sku: string)`: a GET carries no body,
    // so every backend reads `sku` from the query string and the call sends it
    // there — the wire a declared find's `GET /<aggs>/<find>?<param>=…` has.
    const bodyless = `
  system Bodyless {
    subdomain D {
      context Sales has handlers {
        aggregate Order is optimisticallyConcurrent, has crud { code: string }
        query Quote { sku: string }
        queryHandler Quote(q: Quote): string { return q.sku }
      }
    }
    api A has routes(of: D) { route GET "/quote" send Sales.Quote }
    storage pg { type: postgres }
    resource s { for: Sales, kind: state, use: pg }
    deployable d {
      platform: node contexts: [Sales] dataSources: [s] serves: A port: 4000
    }
    test e2e "query-bound" against d {
      expect(A.quote(sku: "SKU-1")).toBe("SKU-1")
    }
  }

language Domain { term Order { plural: Orders } }
`;
    expect(await codesOf(bodyless)).toEqual([]);
    const e2e = (await generateSystemFiles(bodyless)).get("e2e/Bodyless.e2e.test.ts") as string;
    expect(e2e).toContain('await getQuery(`${base}/api/quote`, { sku: "SKU-1" })');
  });

  it("refuses an operation the api does not route, and names the near one", async () => {
    const typo = head(`
    test e2e "typo" against d {
      expect(A.ecco(text: "hi")).toBe("hi")
    }
`);
    const unknown = (await diagsOf(typo)).find((d) => d.code === "loom.e2e-unknown-operation");
    expect(unknown?.message).toContain("Did you mean 'echo'?");
  });
});
