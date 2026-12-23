// ---------------------------------------------------------------------------
// A validator rule reads bodies from the list (`src/ir/util/bodies.ts`), never
// from the owners.
//
// A check that walks `ctx.workflows`, `ctx.commandHandlers`, … itself decides
// by omission which bodies it covers, and the omission is silent: the rule
// passes a handler it was never shown.  `eachBody` / `eachContextBody` hand a
// rule every body unless it excludes a kind by name, with a reason.
//
// The scan is type-checked: it counts every read, in
// `src/ir/validate/checks/`, of a property that HOLDS a body — a statement
// list, a markup or predicate `body`, an entry point's `returnValue`.
// `LEFT_TO_MIGRATE` is the only way a file may still do that, and it may only
// shrink: a new read fails, and so does a count higher than what is there.  It
// is deleted with its last entry, leaving the rule "no check reads a body".
// ---------------------------------------------------------------------------

import { readdirSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { declarationExprSites, siteId } from "../_helpers/expr-sites.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const CHECKS = "src/ir/validate/checks";

/** `<declaring type>.<property>` of every property that holds a body. */
const BODY_PROPERTIES = new Set([
  // Statement lists.
  "ActionIR.body",
  "ApplyIR.statements",
  "CommandHandlerIR.statements",
  "CreateIR.statements",
  "DomainServiceOperationIR.body",
  "ObserverIR.body",
  "OnIR.statements",
  "OperationIR.statements",
  "ProjectionOnIR.statements",
  "QueryHandlerIR.statements",
  "TestE2EIR.statements",
  "TestIR.statements",
  "WorkflowIR.statements",
  "FunctionIR.body",
  "FunctionBodyIR.stmts",
  "FunctionBodyIR.expr",
  // Bodies that are one expression, and the value an entry point answers.
  "Answering.returnValue",
  "ComponentIR.body",
  "CriterionIR.body",
  "PageIR.body",
]);

/** Files that still read bodies off the owners, with how many reads each. */
const LEFT_TO_MIGRATE: Readonly<Record<string, number>> = {
  "src/ir/validate/checks/aggregate-constructible-checks.ts": 4,
  "src/ir/validate/checks/api-checks.ts": 2,
  "src/ir/validate/checks/append-only-checks.ts": 3,
  "src/ir/validate/checks/backend-syntax-checks.ts": 3,
  "src/ir/validate/checks/body-stmt-vocabulary.ts": 13,
  "src/ir/validate/checks/call-result-checks.ts": 3,
  "src/ir/validate/checks/capability-checks.ts": 2,
  "src/ir/validate/checks/context-filter-checks.ts": 4,
  "src/ir/validate/checks/datasource-checks.ts": 4,
  "src/ir/validate/checks/default-deny-checks.ts": 3,
  "src/ir/validate/checks/domain-service-checks.ts": 6,
  "src/ir/validate/checks/e2e-route-checks.ts": 4,
  "src/ir/validate/checks/elixir-match-stmt-checks.ts": 8,
  "src/ir/validate/checks/event-stream-checks.ts": 5,
  "src/ir/validate/checks/exists-checks.ts": 6,
  "src/ir/validate/checks/frozen-target-checks.ts": 15,
  "src/ir/validate/checks/history-read-checks.ts": 6,
  "src/ir/validate/checks/if-stmt-checks.ts": 5,
  "src/ir/validate/checks/index-suggestion-checks.ts": 1,
  "src/ir/validate/checks/loop-gate-implication-checks.ts": 4,
  "src/ir/validate/checks/member-resolution-checks.ts": 1,
  "src/ir/validate/checks/observe-checks.ts": 2,
  "src/ir/validate/checks/optional-binding-checks.ts": 4,
  "src/ir/validate/checks/page-call-checks.ts": 1,
  "src/ir/validate/checks/policy-scope-checks.ts": 1,
  "src/ir/validate/checks/principal-guard-checks.ts": 1,
  "src/ir/validate/checks/projection-checks.ts": 3,
  "src/ir/validate/checks/repo-access-checks.ts": 7,
  "src/ir/validate/checks/resource-read-gate-checks.ts": 2,
  "src/ir/validate/checks/store-checks.ts": 4,
  "src/ir/validate/checks/structural-checks.ts": 29,
  "src/ir/validate/checks/target-capability-checks.ts": 12,
  "src/ir/validate/checks/tenant-scope-checks.ts": 4,
  "src/ir/validate/checks/test-checks.ts": 13,
  "src/ir/validate/checks/test-org-context-checks.ts": 3,
  "src/ir/validate/checks/test-throw-checks.ts": 2,
  "src/ir/validate/checks/timer-checks.ts": 4,
  "src/ir/validate/checks/transaction-hint-checks.ts": 2,
  "src/ir/validate/checks/ui-action-body-checks.ts": 1,
  "src/ir/validate/checks/ui-backend-binding-checks.ts": 1,
  "src/ir/validate/checks/ui-body-vocabulary-checks.ts": 8,
  "src/ir/validate/checks/ui-checks-shared.ts": 1,
  "src/ir/validate/checks/ui-checks.ts": 6,
  "src/ir/validate/checks/ui-collection-display-checks.ts": 1,
  "src/ir/validate/checks/ui-component-deferral-checks.ts": 9,
  "src/ir/validate/checks/ui-framework-checks.ts": 17,
  "src/ir/validate/checks/ui-page-structure-checks.ts": 2,
  "src/ir/validate/checks/ui-render-slot-checks.ts": 2,
  "src/ir/validate/checks/union-read-checks.ts": 4,
  "src/ir/validate/checks/union-return-match-checks.ts": 2,
  "src/ir/validate/checks/unused-let-checks.ts": 8,
  "src/ir/validate/checks/update-gate-suggestion-checks.ts": 4,
  "src/ir/validate/checks/with-org-checks.ts": 5,
  "src/ir/validate/checks/workflow-checks.ts": 23,
  "src/ir/validate/checks/workflow-send-checks.ts": 3,
  "src/ir/validate/checks/workflow-unused-param-checks.ts": 2,
};

/** The declaring type of a property: the interface or alias around it. */
function ownerOf(decl: ts.Declaration): string | undefined {
  for (let n: ts.Node = decl.parent; n; n = n.parent) {
    if (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) return n.name.text;
  }
  return undefined;
}

function bodyReads(files: readonly string[]): Map<string, string[]> {
  const config = ts.readConfigFile(path.join(repoRoot, "tsconfig.json"), ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, repoRoot);
  const program = ts.createProgram({ rootNames: [...files], options });
  const checker = program.getTypeChecker();
  const out = new Map<string, string[]>();
  for (const file of files) {
    const sf = program.getSourceFile(file);
    if (!sf) throw new Error(`census could not load ${file}`);
    const rel = path.relative(repoRoot, file).replaceAll(path.sep, "/");
    const record = (symbol: ts.Symbol | undefined, at: ts.Node): void => {
      for (const decl of symbol?.declarations ?? []) {
        const key = `${ownerOf(decl)}.${symbol?.name}`;
        if (!BODY_PROPERTIES.has(key)) continue;
        const line = sf.getLineAndCharacterOfPosition(at.getStart()).line + 1;
        const list = out.get(rel) ?? [];
        list.push(`${line}: ${key}`);
        out.set(rel, list);
        return;
      }
    };
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node)) {
        record(checker.getSymbolAtLocation(node.name), node);
      } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        const name = node.propertyName ?? node.name;
        if (ts.isIdentifier(name)) {
          record(checker.getTypeAtLocation(node.parent).getProperty(name.text), node);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return out;
}

describe("validator body census", () => {
  const files = readdirSync(path.join(repoRoot, CHECKS))
    .filter((f) => f.endsWith(".ts"))
    .map((f) => path.join(repoRoot, CHECKS, f));
  const reads = bodyReads(files);

  it("reaches the checks", () => {
    expectReach("validator check files", files.length, 100);
  });

  it("names every statement-holding property the IR declares", () => {
    // Statements nested INSIDE a statement (`thenBody`, …) are `walk.ts`'s.
    const nested = /^(StmtIR|WorkflowStmtIR|TestStmtIR)\./;
    const missing = declarationExprSites()
      .filter((s) => /\b(StmtIR|WorkflowStmtIR|TestStmtIR)\b(\)?\[\])/.test(s.type))
      .map(siteId)
      .filter((id) => !nested.test(id) && !BODY_PROPERTIES.has(id));
    expect(missing).toEqual([]);
  });

  it("reads bodies only in the files left to migrate", () => {
    const over = [...reads]
      .filter(([file, hits]) => hits.length > (LEFT_TO_MIGRATE[file] ?? 0))
      .map(([file, hits]) => `${file} (${hits.length})\n    ${hits.join("\n    ")}`);
    expect(
      over,
      "read bodies through `eachBody` / `eachContextBody` (src/ir/util/bodies.ts)",
    ).toEqual([]);
  });

  it("keeps no allowance a file no longer needs", () => {
    const stale = Object.entries(LEFT_TO_MIGRATE)
      .filter(([file, n]) => (reads.get(file)?.length ?? 0) < n)
      .map(([file, n]) => `${file}: allows ${n}, reads ${reads.get(file)?.length ?? 0}`);
    expect(stale, "lower or delete the entry in LEFT_TO_MIGRATE").toEqual([]);
  });
});
