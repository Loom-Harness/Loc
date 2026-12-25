// Gate for D-CONSUMER-INBOX (docs/decisions).
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { isLiveSource } from "../_helpers/live-sources.js";

/** The inbox table as a SQL token: `_inbox` on its own, not inside an
 *  identifier (`_inbox_retention_days`) or a member (`_inbox.ApplyOnceAsync`). */
const INBOX_TABLE_SPELLED = /(?<![A-Za-z0-9_.])_inbox(?![A-Za-z0-9_.(]|\s*[=;])/;

// Consumer inbox census.
//
// The consumer inbox (D-CONSUMER-INBOX) is spelled once: every claim and
// every prune goes through `inboxClaimSql` / `inboxPurgeSql`, so a string or
// template literal naming the inbox table in an emitter is a hand-written copy
// of the statement.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const SCANNED_ROOTS = ["src/generator/", "src/platform/"];

interface Scan {
  /** Literals in the scanned roots that name the inbox table. */
  inboxLiterals: string[];
  /** Files calling each inbox helper. */
  inboxCallers: Map<string, Set<string>>;
}

const INBOX_HELPERS = ["inboxClaimSql", "inboxPurgeSql"];

let cached: Scan | null = null;

function scan(): Scan {
  if (cached) return cached;
  const configFile = ts.readConfigFile(path.join(repoRoot, "tsconfig.json"), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, repoRoot);
  const out: Scan = {
    inboxLiterals: [],
    inboxCallers: new Map(INBOX_HELPERS.map((h) => [h, new Set<string>()])),
  };
  for (const file of parsed.fileNames) {
    const rel = path.relative(repoRoot, file).replaceAll(path.sep, "/");
    if (!SCANNED_ROOTS.some((r) => rel.startsWith(r)) || !isLiveSource(rel)) continue;
    const sf = ts.createSourceFile(file, ts.sys.readFile(file)!, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        INBOX_HELPERS.includes(node.expression.text)
      ) {
        out.inboxCallers.get(node.expression.text)?.add(rel);
      }
      if (
        (ts.isStringLiteralLike(node) ||
          ts.isTemplateHead(node) ||
          ts.isTemplateMiddle(node) ||
          ts.isTemplateTail(node)) &&
        INBOX_TABLE_SPELLED.test(node.text)
      ) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        out.inboxLiterals.push(`${rel}:${line}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  cached = out;
  return out;
}

describe("consumer inbox census — the claim and the prune are spelled once", () => {
  it("every backend claims through the shared statement", () => {
    expectReach(
      "files calling inboxClaimSql",
      scan().inboxCallers.get("inboxClaimSql")?.size ?? 0,
      2,
    );
  });

  it("every backend's purge runs the shared statement", () => {
    // node, .NET, python, java, elixir.
    expectReach(
      "files calling inboxPurgeSql",
      scan().inboxCallers.get("inboxPurgeSql")?.size ?? 0,
      1,
    );
  });

  it("no emitter spells the inbox table itself", () => {
    const { inboxLiterals } = scan();
    expect(
      inboxLiterals,
      `${inboxLiterals.join("\n")}\n— build the statement with \`inboxClaimSql\` / ` +
        "`inboxPurgeSql` (src/ir/plan/consumer-inbox.ts).",
    ).toEqual([]);
  });
});
