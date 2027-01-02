// Every derivation reads the `language` dictionary of the model it derives from.
//
// `plural()` reads one process-wide registry, and a process holds several
// models: an editor's projects, a tool server's calls, the two sides of
// `ddd diff`.  An entry point that is handed a lowered model or system scopes
// the registry to it (`inLanguageOf`, `src/util/naming.ts`).

import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { AstUtils, EmptyFileSystem, URI } from "langium";
import { afterAll, describe, expect, it } from "vitest";
import { diff } from "../../src/api/evolve.js";
import { hatchViews } from "../../src/api/render.js";
import { planTestStubs } from "../../src/api/test-stubs.js";
import { backendProbeSets } from "../../src/conformance/model.js";
import { buildFrontendContract } from "../../src/ir/contract/frontend-contract.js";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import type { EnrichedLoomModel } from "../../src/ir/types/loom-ir.js";
import { tenancyViews } from "../../src/ir/util/tenancy-view.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { createDddServices } from "../../src/language/ddd-module.js";
import { isLambda, isRepository, type Model } from "../../src/language/generated/ast.js";
import { typingSession } from "../../src/language/typing/index.js";
import { systemBriefs } from "../../src/system/briefs.js";
import { evolveSystem, renderSystemReferences } from "../../src/system/migration-diff.js";
import { renderSystemOpenApi } from "../../src/system/openapi.js";
import { inLanguageOf, plural, setDeclaredPlurals } from "../../src/util/naming.js";
import { expectReach } from "../_helpers/census-reach.js";
import { generateSystemFilesFromLoom } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";
import { asRoot } from "../_helpers/versioned.js";

const model = (language: string): string => `
${language}
system S {
  subdomain D { context C has handlers { aggregate Person has crud { name: string } } }
  api A has routes(of: D)
  ui W has pages(of: [A]), home { }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node, contexts: [C], resources: [st], serves: A, port: 4000 }
  deployable w { platform: web, design: shadcn, targets: d, ui: W { A: d }, port: 4001 }
}`;
const PEOPLE = model("language L { term Person { plural: People } }");
const PERSONS = model("language L { term Person { plural: Persons } }");

const lowered = async (source: string): Promise<EnrichedLoomModel> => {
  const { model: ast, errors } = await parseString(source);
  expect(errors).toEqual([]);
  return enrichLoomModel(lowerModel(ast));
};

/** What each entry point answers for one model, as plain data. */
const DERIVATIONS: Record<string, (loom: EnrichedLoomModel) => unknown> = {
  validateLoomModel: (l) => validateLoomModel(l),
  generateSystemsFromLoom: async (l) => [...(await generateSystemFilesFromLoom(l))],
  renderSystemOpenApi: (l) => [...renderSystemOpenApi(l.systems[0]!)],
  renderSystemReferences: (l) => renderSystemReferences(l.systems[0]!),
  evolveSystem: (l) => evolveSystem(l, l.systems[0]!, null, null).deltas,
  systemBriefs: (l) => systemBriefs(l.systems[0]!),
  buildFrontendContract: (l) => buildFrontendContract(l, tenancyViews(l.systems[0]!)[0]!),
  backendProbeSets: (l) => backendProbeSets(l.systems[0]!),
  planTestStubs: (l) => planTestStubs(l),
  hatchViews: (l) => hatchViews(new Map(), l),
};

describe("a cached model keeps its own dictionary", () => {
  it.each(Object.keys(DERIVATIONS))("%s", async (name) => {
    const derive = DERIVATIONS[name]!;
    const people = await lowered(PEOPLE);
    const alone = JSON.stringify(await derive(people));
    await lowered(PERSONS);
    expect(JSON.stringify(await derive(people))).toBe(alone);
  });

  it("lowering reads the dictionary of the parsed model, not of the last one built", async () => {
    // `Entry` has no create, so lowering drops the create button of its list
    // page, found by the test id its plural spells.
    const entries = (language: string): string =>
      model(language).replace("aggregate Person", "aggregate Entry { n: int }  aggregate Person");
    const { model: ast } = await parseString(
      entries("language L { term Entry { plural: Entries } }"),
    );
    const alone = JSON.stringify(lowerModel(ast));
    expect(alone).not.toContain("entries-list-create");
    await parseString(entries("language L { term Entry { plural: Entrys } }"));
    expect(JSON.stringify(lowerModel(ast))).toBe(alone);
  });
});

describe("the typing pass, outside any derivation", () => {
  it("types a page's list read by the model's own dictionary", async () => {
    // Validation would type the document, in scope, and cache the answers; and
    // a scaffolded list handler would type the read without its call name.
    const source = PEOPLE.replace("has handlers ", "");
    const { model: ast } = await parseString(source, { validate: false });
    // Enriching another model leaves that model's dictionary installed.
    await lowered(PERSONS);
    const session = typingSession([ast]);
    const untyped = [...AstUtils.streamAst(ast)].filter(isLambda).filter((l) => {
      const type = session.synthAt(l);
      return type?.kind === "unknown" && type.cause === "contextual-lambda";
    });
    expect(untyped.map((l) => l.$cstNode?.text ?? l.$type)).toEqual([]);
    expect([...AstUtils.streamAst(ast)].filter(isLambda).length).toBeGreaterThan(0);
  });
});

describe("two live models in one derivation", () => {
  it("`diff` reports the routes a changed plural moved as removed", async () => {
    const report = await diff(asRoot(PERSONS), asRoot(PEOPLE));
    expect(report.breakingForClients).toBe(true);
    const removed = report.wireChanges.filter((c) => c.kind === "operation-removed");
    expect(removed.map((c) => c.detail).join("\n")).toContain("/api/people");
    const added = report.wireChanges.filter((c) => c.kind === "operation-added");
    expect(added.map((c) => c.detail).join("\n")).toContain("/api/persons");
  });
});

describe("two projects in one workspace", () => {
  it("each document's macros name things from its own project", async () => {
    const { shared } = createDddServices(EmptyFileSystem);
    const docs = [PEOPLE, PERSONS].map((text, i) => {
      const d = shared.workspace.LangiumDocumentFactory.fromString<Model>(
        asRoot(text),
        URI.parse(`memory:///p${i}/main.ddd`),
      );
      shared.workspace.LangiumDocuments.addDocument(d);
      return d;
    });
    await shared.workspace.DocumentBuilder.build(docs, { validation: true });
    const repositories = docs.map((d) => {
      const system = d.parseResult.value.members.find((m) => m.$type === "System")!;
      const context = (system as { members: { contexts?: { members: never[] }[] }[] }).members[0]!
        .contexts![0]!;
      return context.members.filter(isRepository).map((r) => (r as { name: string }).name);
    });
    expect(repositories).toEqual([["People"], ["Persons"]]);
    expect(docs.flatMap((d) => d.diagnostics ?? []).filter((x) => x.severity === 1)).toEqual([]);
  });
});

describe("inLanguageOf", () => {
  it("restores the outer dictionary, on a throw too", () => {
    const outer = { language: [{ name: "Person", plural: "People" }] };
    const inner = { language: [{ name: "Person", plural: "Persons" }] };
    inLanguageOf(outer, () => {
      expect(inLanguageOf(inner, () => plural("Person"))).toBe("Persons");
      expect(plural("Person")).toBe("People");
      expect(() =>
        inLanguageOf(inner, () => {
          throw new Error("x");
        }),
      ).toThrow("x");
      expect(plural("Person")).toBe("People");
    });
  });

  it("refuses an asynchronous derivation", () => {
    expect(() => inLanguageOf({ language: [] }, async () => 1)).toThrow(/asynchronous/);
  });
});

// Every exported function that is handed an enriched model or system scopes the
// registry, or is listed here with the reason it need not.
const UNSCOPED: Record<string, string> = {
  "src/api/evolve.ts diffModels": "derives nothing itself: `evolveSystem` scopes each side",
  "src/api/migrate.ts migrationStatusModels": "delegates to `migrationStatus`",
  "src/api/migrate.ts recordMigrationModels": "delegates to `recordPendingMigrations`",
  "src/api/sign-in.ts signInPlan": "spells claims and principals, no plural",
  "src/ir/validate/validate.ts validateLoomModel": "runs `validateLoomModelSteps`",
  "src/ir/validate/validate.ts validateLoomModelSteps": "scopes each step (`scopedSteps`)",
  "src/system/chain-order.ts migrationsForDeployable": "picks recorded generations by chain name",
  "src/system/chain-order.ts refuseUnorderedChains":
    "reads recorded steps, whose names are settled",
  "src/system/deployable-view.ts namedView": "prefixes a name with its context, never inflects one",
  "src/system/deployable-view.ts systemForSchema": "copies the system and marks audited members",
  "src/system/deployable-view.ts tenancyViewFor": "renames one field, which spells no plural",
  "src/system/deployable-view.ts viewForEmission":
    "rewrites authorization predicates, which spell no plural",
  "src/system/give-up-report.ts unrenderedIn": "reads page paths lowering already wrote",
  "src/system/i18n-catalog.ts buildMessageCatalog": "keys and texts carry names as written",
  "src/system/i18n-catalog.ts renderMessageCatalog": "keys and texts carry names as written",
  "src/system/i18n-catalog.ts buildMessageSites": "keys and texts carry names as written",
  "src/system/i18n-catalog.ts untranslatedTexts": "keys and texts carry names as written",
  "src/system/i18n-catalog.ts withRuleTranslations": "keys and texts carry names as written",
  "src/system/migration-diff.ts migrationIntents": "copies the model's declared steps",
  "src/system/migration-diff.ts pendingMigrations": "every name comes from `buildMigrations`",
  "src/system/traceability.ts renderTraceabilityArtifacts": "prints declaration names as written",
};

describe("census: exported entry points", () => {
  it("each scopes the dictionary or says why not", () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
    const files = [
      ...["src/api", "src/system", "src/conformance", "src/ir/contract"].flatMap((dir) =>
        readdirSync(path.join(root, dir))
          .filter((f) => f.endsWith(".ts"))
          .map((f) => `${dir}/${f}`),
      ),
      "src/ir/validate/validate.ts",
    ];
    const found: string[] = [];
    const unscoped: string[] = [];
    for (const file of files) {
      const text = readFileSync(path.join(root, file), "utf8");
      for (const m of text.matchAll(
        /^export (?:async )?function\*? (\w+)\(([\s\S]*?)\)(?:: [^\n]+)? \{\n([^\n]*)/gm,
      )) {
        const params = m[2]!.split(/\): /)[0]!;
        if (!/:\s*Enriched(?:LoomModel|(?:Declared)?SystemIR)\b/.test(params)) continue;
        const site = `${file} ${m[1]}`;
        found.push(site);
        if (!m[3]!.includes("inLanguageOf(")) unscoped.push(site);
      }
    }
    expectReach("entry points handed an enriched model or system", found.length, 20);
    expect(unscoped.sort()).toEqual(Object.keys(UNSCOPED).sort());
  });
});

// The registry is global state this file writes.
afterAll(() => setDeclaredPlurals(new Map()));
