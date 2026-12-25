// `version N`: the language version a model is written for.  Each case drives a
// real source through the host that reads it (the toolkit's `validate()`, the
// file-system project loader, the LSP-shaped workspace) and reads the coded
// diagnostics that come out.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { EmptyFileSystem, URI, type ValidationAcceptor } from "langium";
import { NodeFileSystem } from "langium/node";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { validate } from "../../../src/api/index.js";
import { renderStarter } from "../../../src/cli/new-templates.js";
import { createDddServices } from "../../../src/language/ddd-module.js";
import type { Model } from "../../../src/language/generated/ast.js";
import { scanLanguageVersion } from "../../../src/language/language-version.js";
import { loadProject } from "../../../src/language/project-loader.js";
import { checkLanguageVersion } from "../../../src/language/validators/file-statements.js";
import { LANGUAGE_VERSION, TOOLCHAIN_VERSION } from "../../../src/util/toolchain-version.js";

const BODY = `system Shop {
  context Docs {
    aggregate Doc is optimisticallyConcurrent { version: int  title: string }
  }
}
`;

async function codes(source: string): Promise<string[]> {
  const report = await validate(source);
  return report.diagnostics.filter((d) => d.severity === "error").map((d) => d.code);
}

describe("language version: the constant", () => {
  it("is the toolchain's semver major", () => {
    expect(LANGUAGE_VERSION).toBe(Number(TOOLCHAIN_VERSION.split(".")[0]));
  });
});

describe("language version: the pre-scan", () => {
  it("reads `version N` past whitespace, comments and a BOM", () => {
    expect(
      scanLanguageVersion("\uFEFF// head\n/* block\n */  version   12\nsystem S {}"),
    ).toMatchObject({
      version: 12,
    });
  });

  it("reads nothing when the first statement is something else", () => {
    expect(scanLanguageVersion("system S {}\nversion 0")).toBeUndefined();
    expect(scanLanguageVersion("versioned 3")).toBeUndefined();
    expect(scanLanguageVersion("version 3s")).toBeUndefined();
    expect(scanLanguageVersion("version x")).toBeUndefined();
  });
});

describe("language version: one source", () => {
  it("accepts the current version as the first statement, and keeps `version` a field name", async () => {
    expect(await codes(`version ${LANGUAGE_VERSION}\n${BODY}`)).toEqual([]);
    expect(
      await codes(`// comment first\nversion ${LANGUAGE_VERSION};\nimport "x.ddd"\n${BODY}`),
    ).not.toContain("loom.version-misplaced");
  });

  it("makes a mismatch the only diagnostic, even over a source this grammar cannot read", async () => {
    const report = await validate(`version ${LANGUAGE_VERSION + 1}\nthis is { not loom\n`);
    expect(report.diagnostics.map((d) => [d.code, d.phase])).toEqual([
      ["loom.version-mismatch", "parse"],
    ]);
    expect(report.diagnostics[0]?.message).toContain(
      `written for language version ${LANGUAGE_VERSION + 1}; this toolchain compiles version ${LANGUAGE_VERSION}`,
    );
  });

  it("refuses a version after a declaration, and a second one", async () => {
    expect(await codes(`${BODY}version ${LANGUAGE_VERSION}\n`)).toEqual(["loom.version-misplaced"]);
    expect(
      await codes(`version ${LANGUAGE_VERSION}\nversion ${LANGUAGE_VERSION}\n${BODY}`),
    ).toEqual(["loom.version-repeated"]);
  });

  it("refuses an import after a declaration", async () => {
    expect(await codes(`${BODY}import "other.ddd"\n`)).toEqual(["loom.import-misplaced"]);
  });

  it("refuses a root without the line once it is required", () => {
    const services = createDddServices(EmptyFileSystem);
    const documents = services.shared.workspace.LangiumDocuments;
    const doc = documents.createDocument(URI.parse("memory:///main.ddd"), BODY);
    const raised: string[] = [];
    const accept = ((_s: unknown, _m: unknown, info: { code?: string }) => {
      if (info.code) raised.push(info.code);
    }) as unknown as ValidationAcceptor;
    checkLanguageVersion(doc.parseResult.value as Model, accept, documents, true);
    expect(raised).toEqual(["loom.version-missing"]);
    raised.length = 0;
    checkLanguageVersion(doc.parseResult.value as Model, accept, documents, false);
    expect(raised).toEqual([]);
  });
});

describe("language version: a project", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-version-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  async function load(files: Record<string, string>): Promise<Map<string, string[]>> {
    for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, rel), text);
    const services = createDddServices(NodeFileSystem);
    const { all } = await loadProject(URI.file(path.join(dir, "main.ddd")), services.shared);
    return new Map(
      all.map((d) => [
        path.basename(d.uri.fsPath),
        (d.diagnostics ?? []).map((x) => String(x.code)),
      ]),
    );
  }

  it("refuses the line in an imported file", async () => {
    const byFile = await load({
      "main.ddd": `version ${LANGUAGE_VERSION}\nimport "lib.ddd"\n${BODY}`,
      "lib.ddd": `version ${LANGUAGE_VERSION}\nvalueObject Label { text: string }\n`,
    });
    expect(byFile.get("main.ddd")).toEqual([]);
    expect(byFile.get("lib.ddd")).toEqual(["loom.version-not-root"]);
  });

  it("does not follow the imports of a root written for another version", async () => {
    const byFile = await load({
      "main.ddd": `version ${LANGUAGE_VERSION + 1}\nimport "lib.ddd"\n${BODY}`,
      "lib.ddd": "this is { not loom\n",
    });
    expect([...byFile]).toEqual([["main.ddd", ["loom.version-mismatch"]]]);
  });
});

describe("language version: the CLI", () => {
  it("`ddd new` writes the current version as the model's first statement", () => {
    for (const template of ["blank", "crud"] as const) {
      const text = renderStarter({
        name: "shop",
        template,
        platform: "node",
        design: "shadcn",
        invocation: "ddd",
      });
      expect(scanLanguageVersion(text)?.version).toBe(LANGUAGE_VERSION);
    }
  });

  it("`ddd diff` refuses a baseline written for another language version", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-version-diff-"));
    try {
      fs.writeFileSync(path.join(dir, "main.ddd"), `version ${LANGUAGE_VERSION}\n${BODY}`);
      fs.writeFileSync(path.join(dir, "old.ddd"), `version ${LANGUAGE_VERSION + 1}\n${BODY}`);
      const cli = path.resolve(__dirname, "../../../bin/cli.js");
      const r = spawnSync(process.execPath, [cli, "diff", "main.ddd", "--baseline", "old.ddd"], {
        cwd: dir,
        encoding: "utf8",
      });
      expect(r.status).toBe(2);
      expect(r.stderr + r.stdout).toContain(
        `old.ddd is written for language version ${LANGUAGE_VERSION + 1}`,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
