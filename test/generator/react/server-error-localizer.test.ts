// The React app's one server-error localizer (#4473): the server never
// translates a response, so `applyServerErrors` renders each refusal through
// `t` BY ITS CODE — `t(e.code, e.message, e.params)` per field,
// `t(pd.code ?? "problem.internal", pd.detail, pd.params)` for the refusal —
// and every `problem.*` / `field.*` code is in the app catalog.  A client-side
// zod issue is localized when the form RENDERS (`fieldErrorText`), by the
// catalog code its Loom check carries through `zod-resolver.ts`.
//
// The emitted module is RUN here (transpiled, its `../i18n` import bound to a
// French catalog), so the assertion is on what the user sees, not on source.

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { WIRE_ERROR_MESSAGES } from "../../../src/generator/_i18n/wire-error-text.js";
import { DATABASE_UNAVAILABLE } from "../../../src/ir/plan/database-unavailable.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const SYSTEM = (pageBody: string) =>
  bindUiApis(`
  system Shop {
    subdomain Sales {
      context Sales has handlers {
        aggregate Order is optimisticallyConcurrent, has crud {
          status: string
          qty: int
          invariant qtyPositive: qty > 0
        }
      }
    }
    api SalesApi has routes(of: Sales)
    ui Web has scaffold(subdomains: [Sales], api: [SalesApi]) {
      page Home { route: "/" body: ${pageBody} }
    }
    storage primary { type: postgres }
    resource salesState { for: Sales, kind: state, use: primary }
    deployable api {
      platform: node
      contexts: [Sales]
      dataSources: [salesState]
      serves: SalesApi
      port: 3000
    }
    deployable web { platform: web design: mantine targets: api ui: Web port: 3100 }
  }
`);

const fileOf = (files: Map<string, string>, suffix: string): string => {
  const hit = [...files].find(([p]) => p.endsWith(suffix));
  if (!hit) throw new Error(`${suffix} not emitted`);
  return hit[1];
};

/** Run an emitted TS module with `../i18n` bound to `t`. */
function load(source: string, t: (key: string, d: string, v?: Record<string, unknown>) => string) {
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const exports: Record<string, unknown> = {};
  const require = (id: string) => {
    if (id === "../i18n") return { t };
    throw new Error(`unexpected import ${id}`);
  };
  new Function("require", "exports", js)(require, exports);
  return exports;
}

/** A French catalog with ICU-ish `{x}` holes, the way the real `t` fills them. */
const FR: Record<string, string> = {
  "field.rule": "Valeur invalide",
  "field.min": "Au moins {min}",
  "problem.not-found": "Introuvable",
  "problem.unavailable": "Indisponible, réessayez",
  "Sales.Order.rule.qtyPositive": "Quantité {qty} refusée",
};
const frT = (key: string, d: string, v?: Record<string, unknown>) =>
  (FR[key] ?? d).replace(/\{(\w+)\}/g, (_, k: string) => String(v?.[k] ?? `{${k}}`));

describe("React — server errors are localized by code", () => {
  it("renders a server field error through t by its code, with its params", async () => {
    const files = await generateSystemFiles(SYSTEM(`Heading { "Storefront" }`));
    const source = fileOf(files, "web/src/lib/apply-server-errors.ts");
    expect(source).toContain('import { t } from "../i18n";');
    const { applyServerErrors } = load(source, frT) as {
      applyServerErrors: (a: unknown) => { kind: string };
    };

    const set: Record<string, { type: string; message: string }> = {};
    const outcome = applyServerErrors({
      error: {
        status: 422,
        body: {
          code: "problem.field-invalid",
          detail: "One or more fields are invalid.",
          errors: [
            {
              pointer: "/qty",
              message: "Qty positive",
              code: "Sales.Order.rule.qtyPositive",
              params: { qty: -1 },
            },
            { pointer: "/status", message: "Status must be at least 1", code: "field.rule" },
          ],
        },
      },
      setError: (name: string, e: { type: string; message: string }) => {
        set[name] = e;
      },
      fieldMap: {},
    });
    expect(outcome.kind).toBe("fields");
    expect(set.qty?.message).toBe("Quantité -1 refusée");
    expect(set.status?.message).toBe("Valeur invalide");
  });

  it("shows an error whose pointer names no rendered field on the form", async () => {
    const files = await generateSystemFiles(SYSTEM(`Heading { "Storefront" }`));
    const { applyServerErrors } = load(
      fileOf(files, "web/src/lib/apply-server-errors.ts"),
      frT,
    ) as { applyServerErrors: (a: unknown) => { kind: string } };
    const run = (
      errors: { pointer: string; message: string; code?: string }[],
      fields?: string[],
    ) => {
      const set: Record<string, string> = {};
      const outcome = applyServerErrors({
        error: { status: 422, body: { errors } },
        setError: (name: string, e: { message: string }) => {
          set[name] = e.message;
        },
        fieldMap: {},
        fields,
      });
      return { outcome, set };
    };
    // A cross-field rule answers pointer "" (or a field the form does not
    // render, like `/spent` on a form that only edits `n`): nothing would show.
    const floor = run(
      [{ pointer: "", message: "Within budget", code: "Shop.rule.withinBudget" }],
      ["n"],
    );
    expect(floor.outcome.kind).toBe("form");
    expect(floor.set["root.submit"]).toBe("Within budget");
    const other = run([{ pointer: "/spent", message: "Too much", code: "field.rule" }], ["n"]);
    expect(other.outcome.kind).toBe("form");
    expect(other.set["root.submit"]).toBe("Valeur invalide");
    // A rendered field keeps its own error; a nested path matches its root.
    const mixed = run(
      [
        { pointer: "/n", message: "bad n", code: "Shop.rule.n" },
        { pointer: "/lines/0/sku", message: "bad sku", code: "Shop.rule.sku" },
        { pointer: "", message: "whole", code: "Shop.rule.whole" },
      ],
      ["n", "lines"],
    );
    expect(mixed.outcome.kind).toBe("fields");
    expect(mixed.set).toEqual({ n: "bad n", "lines.0.sku": "bad sku", "root.submit": "whole" });
    // A form that lists no fields (an older call site) treats every pointer as a field.
    expect(run([{ pointer: "/spent", message: "x", code: "Shop.rule.x" }]).set).toEqual({
      spent: "x",
    });
  });

  it("renders a refusal with no errors[] by its top-level code", async () => {
    const files = await generateSystemFiles(SYSTEM(`Heading { "Storefront" }`));
    const { applyServerErrors } = load(
      fileOf(files, "web/src/lib/apply-server-errors.ts"),
      frT,
    ) as { applyServerErrors: (a: unknown) => { kind: string; title?: string } };
    const set: Record<string, { type: string; message: string }> = {};
    const outcome = applyServerErrors({
      error: { status: 422, body: { code: "problem.not-found", detail: "Order 7 not found" } },
      setError: (name: string, e: { type: string; message: string }) => {
        set[name] = e;
      },
      fieldMap: {},
    });
    expect(outcome).toEqual({ kind: "form" });
    expect(set["root.submit"]?.message).toBe("Introuvable");
  });

  it("words a server that cannot answer now, whether it or a proxy says so", async () => {
    const files = await generateSystemFiles(SYSTEM(`Heading { "Storefront" }`));
    const { applyServerErrors } = load(
      fileOf(files, "web/src/lib/apply-server-errors.ts"),
      frT,
    ) as { applyServerErrors: (a: unknown) => { kind: string } };
    for (const body of [{ code: "problem.unavailable", detail: "away" }, undefined]) {
      let shown = "";
      const setError = (_name: string, e: { message: string }) => {
        shown = e.message;
      };
      applyServerErrors({ error: { status: 503, body }, setError, fieldMap: {} });
      expect(shown).toBe("Indisponible, réessayez");
    }
    const catalog = JSON.parse(fileOf(files, "web/src/locales/en.json")) as Record<string, string>;
    expect(catalog["problem.unavailable"]).toBe(DATABASE_UNAVAILABLE.detail);
  });

  it("an app without a catalog shows the English the server sent", async () => {
    // No scaffold and no authored string: nothing turns i18n on.
    const plain = SYSTEM(`Stack { }`).replace(
      " has scaffold(subdomains: [Sales], api: [SalesApi])",
      "",
    );
    const files = await generateSystemFiles(plain);
    expect([...files.keys()].some((p) => p.endsWith("src/i18n.ts"))).toBe(false);
    const source = fileOf(files, "web/src/lib/apply-server-errors.ts");
    expect(source).not.toContain("../i18n");
    const { applyServerErrors } = load(source, () => {
      throw new Error("no catalog to read");
    }) as { applyServerErrors: (a: unknown) => { kind: string; title?: string } };
    const set: Record<string, { type: string; message: string }> = {};
    expect(
      applyServerErrors({
        error: { status: 422, body: { code: "problem.not-found", detail: "Order 7 not found" } },
        setError: (name: string, e: { type: string; message: string }) => {
          set[name] = e;
        },
        fieldMap: {},
      }),
    ).toEqual({ kind: "form" });
    expect(set["root.submit"]?.message).toBe("Order 7 not found");
  });

  it("the app catalog carries every problem.* / field.* code", async () => {
    const files = await generateSystemFiles(SYSTEM(`Heading { "Storefront" }`));
    const catalog = JSON.parse(fileOf(files, "web/src/locales/en.json")) as Record<string, string>;
    for (const [code, english] of Object.entries(WIRE_ERROR_MESSAGES)) {
      expect(catalog[code], code).toBe(english);
    }
  });

  it("a form's field error localizes at render time, by the code zod-resolver keeps", async () => {
    const files = await generateSystemFiles(SYSTEM(`Heading { "Storefront" }`));
    const fieldError = fileOf(files, "web/src/lib/field-error.ts");
    const { fieldErrorText } = load(fieldError, frT) as {
      fieldErrorText: (e: unknown) => string | undefined;
    };
    // A named rule's issue: the resolver put its catalog code on the error.
    expect(
      fieldErrorText({
        type: "custom",
        message: "Qty positive",
        messageCode: "Sales.Order.rule.qtyPositive",
      }),
    ).toBe("Quantité {qty} refusée");
    // A declared field limit: the resolver kept its code AND its bound.
    expect(
      fieldErrorText({
        type: "custom",
        message: "Qty must be at least 1",
        messageCode: "field.min",
        messageValues: { min: 1 },
      }),
    ).toBe("Au moins 1");
    // A zod issue with no Loom code is an unnamed rule.
    expect(fieldErrorText({ type: "too_small", message: "Qty must be at least 1" })).toBe(
      "Valeur invalide",
    );
    // A server error was localized when applied; it renders as-is.
    expect(fieldErrorText({ type: "server", message: "déjà traduit" })).toBe("déjà traduit");
    expect(fieldErrorText(undefined)).toBeUndefined();
    // The forms take the resolver that keeps the code.
    const forms = [...files].filter(([p]) => p.startsWith("web/src/pages/") && p.endsWith(".tsx"));
    const withResolver = forms.filter(([, s]) => s.includes("zodResolver("));
    expect(withResolver.length).toBeGreaterThan(0);
    for (const [path, s] of withResolver) {
      expect(s, path).toMatch(/import \{ zodResolver \} from "(\.\.\/)+lib\/zod-resolver";/);
    }
    const resolver = fileOf(files, "web/src/lib/zod-resolver.ts");
    expect(resolver).toContain("node.messageCode = code;");
    expect(resolver).toContain("node.messageValues = issue.params.values;");
  });
});
