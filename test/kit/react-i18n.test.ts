// The React kit's i18n runtime (`kit/react/src/i18n.ts`) run as the real source
// against the generated `i18n.params.ts` and a faked browser: the negotiation
// order, base-language aliases, persistence and the `t()` fallback + ICU path.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { renderI18nParams } from "../../src/generator/_frontend/i18n-runtime.js";

const root = join(__dirname, "../..");
const nodeRequire = createRequire(join(root, "package.json"));
const kitSource = readFileSync(join(root, "kit/react/src/i18n.ts"), "utf8");

interface Browser {
  search?: string;
  stored?: string;
  languages?: string[];
}

function compile(src: string): string {
  return ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

function load(
  locales: string[],
  source: string,
  browser: Browser = {},
  catalogs: Record<string, Record<string, string>> = {},
) {
  const storage = new Map<string, string>();
  if (browser.stored !== undefined) storage.set("demo.locale", browser.stored);
  const doc = { documentElement: { lang: "", dir: "" }, cookie: "", querySelector: () => null };
  const win = {
    location: { search: browser.search ?? "", href: `https://app.test/${browser.search ?? ""}` },
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
    },
    history: { state: null, replaceState: () => {} },
  };
  const nav = { languages: browser.languages, language: undefined };
  const run = (js: string, req: (id: string) => unknown) => {
    const mod = { exports: {} as Record<string, unknown> };
    new Function("exports", "require", "module", "window", "navigator", "document", js)(
      mod.exports,
      req,
      mod,
      win,
      nav,
      doc,
    );
    return mod.exports;
  };
  const params = run(compile(renderI18nParams("demo", locales, source)), (id) => {
    const m = /^\.\/locales\/(.+)\.json$/.exec(id);
    if (m) return catalogs[m[1]!] ?? {};
    throw new Error(`unexpected import ${id}`);
  });
  const kit = run(compile(kitSource), (id) => (id === "./i18n.params" ? params : nodeRequire(id)));
  return { ...(kit as object), storage, doc } as unknown as {
    getLocale(): string;
    setLocale(tag: string): void;
    t(key: string, d: string, values?: Record<string, unknown>): string;
    storage: Map<string, string>;
    doc: typeof doc;
  };
}

describe("react kit: i18n", () => {
  it("negotiates ?lang= before the stored choice before navigator.languages", () => {
    const rt = load(["de", "fr"], "en", { search: "?lang=fr", stored: "de", languages: ["de"] });
    expect(rt.getLocale()).toBe("fr");
    expect(load(["de", "fr"], "en", { stored: "de", languages: ["fr"] }).getLocale()).toBe("de");
    expect(load(["de", "fr"], "en", { languages: ["xx", "fr-CA"] }).getLocale()).toBe("fr");
    expect(load(["de"], "en", { languages: ["xx"] }).getLocale()).toBe("en");
  });

  it("aliases a base language only when one regional variant ships", () => {
    expect(load(["pt-BR"], "en", { languages: ["pt"] }).getLocale()).toBe("pt-BR");
    expect(load(["pt-BR", "pt-PT"], "en", { languages: ["pt"] }).getLocale()).toBe("en");
  });

  it("setLocale persists the choice, sets <html lang dir> and ignores unknown tags", () => {
    const rt = load(["ar"], "en");
    rt.setLocale("ar");
    expect(rt.getLocale()).toBe("ar");
    expect(rt.storage.get("demo.locale")).toBe("ar");
    expect(rt.doc.documentElement).toMatchObject({ lang: "ar", dir: "rtl" });
    rt.setLocale("zz");
    expect(rt.getLocale()).toBe("ar");
  });

  it("t() falls back to the default per key and formats ICU holes", () => {
    const rt = load(["fr"], "en", { stored: "fr" }, { fr: { hello: "Bonjour {name}" } });
    expect(rt.t("hello", "Hello {name}", { name: "Ada" })).toBe("Bonjour Ada");
    expect(rt.t("missing", "Plain")).toBe("Plain");
  });
});
