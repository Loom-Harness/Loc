// The live built-in pack's templates name what they import by reference
// (`src/generator/_packs/template-references.ts`): a name a template writes but
// does not declare would reach the page without an import.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import Handlebars from "handlebars";
import { describe, expect, it } from "vitest";
import { finalizeFrontendModule } from "../../../src/generator/_frontend/ts-frontend-symbols.js";
import { hasMarkers, ref, spellMarkers } from "../../../src/generator/_imports/symbol.js";
import { tsNamed } from "../../../src/generator/_imports/ts.js";
import { loadPack, resolvePackDir } from "../../../src/generator/_packs/loader-fs.js";
import {
  clauseLocal,
  clauseRef,
  holdsReferences,
  referencedTemplate,
} from "../../../src/generator/_packs/template-references.js";
import { reactSlot, routerSlot, viewSlots } from "../../../src/generator/react/react-symbols.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const packDir = resolvePackDir("shadcn");
const pack = loadPack(packDir);

/** The static text of a template, a space where a mustache stands. */
function staticText(name: string): string {
  const source = fs.readFileSync(path.join(packDir, pack.manifest.emits[name]!), "utf8");
  const text = (body: readonly hbs.AST.Statement[]): string =>
    body
      .map((n) => {
        if (n.type === "ContentStatement") return (n as hbs.AST.ContentStatement).value;
        if (n.type !== "BlockStatement") return "§";
        const b = n as hbs.AST.BlockStatement;
        return ` ${text(b.program.body)} ${text(b.inverse?.body ?? [])} `;
      })
      .join("");
  return text(Handlebars.parse(source).body)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

const fragments = Object.keys(pack.manifest.emits).filter(holdsReferences);
const declaredBy = (name: string): string[] =>
  (pack.manifest.imports?.[name] ?? []).flatMap((s) => s.named.map(clauseLocal));

describe("the lines of a pack whose templates spell plain names", () => {
  const useState = clauseRef("react", "useState");
  const written = (body: string, lines: readonly string[]): string =>
    finalizeFrontendModule([...lines, body].join("\n"), "src/pages/x.tsx");

  it("hold the names code references beside the ones a template says", () => {
    const body = `const [a] = ${useState}(<Fragment />);`;
    expect(written(body, [reactSlot(body, ["Fragment"], body)])).toBe(
      'import { useState, Fragment } from "react";\nconst [a] = useState(<Fragment />);',
    );
    const link = "<RouterLink />";
    expect(written(link, [routerSlot(true, link)])).toBe(
      'import { Link as RouterLink } from "react-router";\n<RouterLink />',
    );
  });

  it("bind a referenced name under the alias its references carry", () => {
    const t = ref({ ...tsNamed("~/src/i18n", "t"), alias: "translate" });
    const body = `${t}("k", "Text"); const t = <Card />;`;
    const imports = new Map([
      ["../i18n", new Set(["t"])],
      ["ui/card", new Set(["Card", "CardTitle", "type CardProps"])],
    ]);
    expect(written(body, viewSlots(imports, body, { whole: false }))).toBe(
      [
        'import { t as translate } from "../i18n";',
        'import { Card } from "ui/card";',
        'translate("k", "Text"); const t = <Card />;',
      ].join("\n"),
    );
    expect(written(body, viewSlots(imports, body, { whole: true }))).toContain(
      'import { Card, CardTitle, type CardProps } from "ui/card";',
    );
  });
});

/** Names a template declares itself, or that the file it is rendered into does. */
const LOCAL: Record<string, readonly string[]> = {
  main: ["Toasts"],
  "app-shell": [
    "App",
    "AppErrorBoundary",
    "AppShellLayout",
    "NavLink",
    "NavLinkProps",
    "NotFound",
    "RouteLoading",
    "useIsActive",
  ],
  "primitive-frame": ["AppErrorBoundary", "RouteLoading"],
  "primitive-subframe": ["AppErrorBoundary", "RouteLoading"],
};

/** Declared names the emitter hands the template, in a line of its own. */
const HANDED: Record<string, readonly string[]> = { "app-shell": ["useSession"] };

describe("the live pack's templates name their imports by reference", () => {
  it("each template declares the components and hooks it writes, and no other name", () => {
    expect(fragments.length).toBeGreaterThan(60);
    // A name another template imports is one this template imports too.
    const imported = [...new Set(fragments.flatMap(declaredBy))];
    for (const name of fragments) {
      const text = staticText(name);
      const declared = new Set(declaredBy(name));
      const written = [
        ...imported.filter((n) => new RegExp(`(?<![\\w$.'"§-]|(?<!<)/)${n}(?![\\w$-])`).test(text)),
        ...[...text.matchAll(/<\/?([A-Z]\w*)/g)]
          .filter((m) => !/^(ReturnType)$/.test(m[1]!))
          .map((m) => m[1]!),
        ...[...text.matchAll(/(?<![\w.])(use[A-Z]\w*)(?=[(<])/g)].map((m) => m[1]!),
        ...[...text.matchAll(/(?<![\w$.'"§-])([A-Z]\w*)(?=[.(]|\s&&|\))/g)]
          .map((m) => m[1]!)
          .filter((n) => !(n in globalThis)),
        ...[...text.matchAll(/instanceof (\w+)/g)]
          .map((m) => m[1]!)
          .filter((n) => !(n in globalThis)),
      ];
      expect(
        written.filter((n) => !declared.has(n) && !LOCAL[name]?.includes(n)),
        `${name}.hbs writes a name pack.json's imports["${name}"] does not declare`,
      ).toEqual([]);
      expect(
        [...declared].filter(
          (n) => !HANDED[name]?.includes(n) && !new RegExp(`(?<![\\w$])${n}(?![\\w$])`).test(text),
        ),
        `pack.json's imports["${name}"] declares a name ${name}.hbs never writes`,
      ).toEqual([]);
    }
  });

  it("only the static text is searched", () => {
    const render = (source: string, ctx: object): string =>
      Handlebars.compile(
        referencedTemplate(source, [{ from: "@/components/ui/card", named: ["Card"] }]),
      )(ctx);
    const out = render('<Card title="Card">{{{text}}} {{op}}Card</Card>', {
      text: "Card",
      op: "My",
    });
    expect(spellMarkers(out)).toBe('<Card title="Card">Card MyCard</Card>');
    expect(out.match(/@\/components\/ui\/card/g)).toHaveLength(2);
  });

  it("a page imports what its body holds, and a word in its text imports nothing", async () => {
    const home = (await generateSystemFiles(app("shadcn"))).get("web/src/pages/home.tsx")!;
    expect(home).toContain('import { Card, CardContent } from "@/components/ui/card";');
    expect(home).toContain("CardTitle and Button");
    expect(home).not.toContain("components/ui/button");
  });

  it("a user's own pack keeps plain names, whose import a word in the text holds", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-own-pack-"));
    try {
      fs.cpSync(packDir, dir, { recursive: true });
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, "pack.json"), "utf8"));
      fs.writeFileSync(path.join(dir, "pack.json"), JSON.stringify({ ...manifest, name: "acme" }));
      const own = loadPack(dir);
      expect(own.references).toBe(false);
      expect(hasMarkers(own.render("primitive-divider", { testidAttr: "", styleAttr: "" }))).toBe(
        false,
      );
      const files = await generateSystemFiles(app(dir));
      const shell = files.get("web/src/App.tsx")!;
      expect(shell).toContain(
        'import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";',
      );
      expect(shell).toContain('import { default as React, useState } from "react";');
      expect(shell).not.toContain("useOptionalSession");
      const home = files.get("web/src/pages/home.tsx")!;
      expect(home).toContain(
        'import { Card, CardContent, CardTitle } from "@/components/ui/card";',
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

const app = (design: string): string => `
  system S {
    subdomain M { context Sales has handlers { aggregate Order { code: string } } }
    api SalesApi has routes(of: M)
    ui WebApp {
      page Home { route: "/" body: Card { Text { "CardTitle and Button" } } }
    }
    storage loomDb { type: postgres }
    resource salesState { for: Sales, kind: state, use: loomDb }
    deployable api { platform: node, contexts: [Sales], dataSources: [salesState], serves: SalesApi, port: 3000 }
    deployable web { platform: web, design: ${JSON.stringify(design)}, targets: api, ui: WebApp, port: 3001 }
  }
`;
