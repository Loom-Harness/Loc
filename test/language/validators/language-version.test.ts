// `version N`: the language version a model is written for.  Each case drives a
// real source through the host that reads it (the toolkit's `validate()`, the
// file-system project loader, the LSP-shaped workspace) and reads the coded
// diagnostics that come out.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { EmptyFileSystem, URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CodeAction } from "vscode-languageserver";
import { applyPatches, generate, validate } from "../../../src/api/index.js";
import { renderStarter } from "../../../src/cli/new-templates.js";
import { createDddServices } from "../../../src/language/ddd-module.js";
import { scanLanguageVersion, withVersionLine } from "../../../src/language/language-version.js";
import { loadProject } from "../../../src/language/project-loader.js";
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
    expect(await codes(`version ${LANGUAGE_VERSION}\n${BODY}import "other.ddd"\n`)).toEqual([
      "loom.import-misplaced",
    ]);
  });

  it("refuses a root without the line, on every transport of the toolkit", async () => {
    expect(await codes(BODY)).toEqual(["loom.version-missing"]);
    const report = await generate(BODY);
    expect(report.ok).toBe(false);
    expect(report.diagnostics.filter((d) => d.severity === "error").map((d) => d.code)).toEqual([
      "loom.version-missing",
    ]);
  });
});

describe("language version: where a missing line goes", () => {
  const V = `version ${LANGUAGE_VERSION}`;
  it.each([
    ["at the top", "system S {}\n", `${V}\n\nsystem S {}\n`],
    ["below the header comment", "// Head.\n\nsystem S {}", `// Head.\n\n${V}\n\nsystem S {}`],
    [
      "above a comment that belongs to the first declaration",
      "// About S.\nsystem S {}",
      `${V}\n\n// About S.\nsystem S {}`,
    ],
    [
      "between the header and that comment",
      "/* Head\n\n still head */\n\n// About S.\nsystem S {}",
      `/* Head\n\n still head */\n\n${V}\n\n// About S.\nsystem S {}`,
    ],
    ["below a file name", "// main.ddd\nsystem S {}", `// main.ddd\n${V}\n\nsystem S {}`],
    ["straight above an import", 'import "a.ddd"\n', `${V}\nimport "a.ddd"\n`],
    ["with the file's line ends", "// H\r\n\r\nsystem S {}", `// H\r\n\r\n${V}\r\n\r\nsystem S {}`],
    ["behind a byte-order mark", "\uFEFFsystem S {}", `\uFEFF${V}\n\nsystem S {}`],
    [
      "in the place of another number",
      "// H\nversion 977;\nsystem S {}",
      `// H\n${V};\nsystem S {}`,
    ],
  ])("%s", (_what, before, after) => {
    expect(withVersionLine(before)).toBe(after);
    expect(withVersionLine(after)).toBe(after);
  });
});

describe("language version: the quick fixes", () => {
  const V = `version ${LANGUAGE_VERSION}`;
  /** Apply the hint of the first diagnostic with `code`, as an agent does. */
  async function repaired(source: string, code: string): Promise<string> {
    const { diagnostics } = await validate(source);
    const patch = diagnostics.find((d) => d.code === code)?.fixHint?.patch;
    expect(patch, `${code} carries a patch`).toBeDefined();
    const r = await applyPatches(source, [patch!]);
    expect(r.errors).toEqual([]);
    return r.text;
  }

  it("adds a missing line, below the header comment", async () => {
    const fixed = await repaired(`// The shop.\n\n${BODY}`, "loom.version-missing");
    expect(fixed).toBe(`// The shop.\n\n${V}\n\n${BODY}`);
    expect(await codes(fixed)).toEqual([]);
  });

  it("moves a misplaced line to the top", async () => {
    const fixed = await repaired(`${BODY}${V}\n`, "loom.version-misplaced");
    expect(fixed).toBe(`${V}\n\n${BODY}`);
  });

  it("keeps one of several lines", async () => {
    const fixed = await repaired(`${V}\n${V}\n${BODY}${V}`, "loom.version-repeated");
    expect(fixed).toBe(`${V}\n${BODY}`);
  });

  it("removes the line from an imported file", async () => {
    const r = await applyPatches(`${V}\nvalueObject Label { text: string }\n`, [
      { op: "remove", target: "version" },
    ]);
    expect(r.text).toBe("valueObject Label { text: string }\n");
  });

  it("refuses to set anything else on the line", async () => {
    const bad = await applyPatches(BODY, [
      { op: "replace", target: "version", source: "system X {}" },
    ]);
    expect(bad.ok).toBe(false);
    const none = await applyPatches(BODY, [{ op: "remove", target: "version" }]);
    expect(none.ok).toBe(false);
  });

  it("offers the editor the same repair", async () => {
    const services = createDddServices(EmptyFileSystem);
    const { LangiumDocumentFactory, LangiumDocuments, DocumentBuilder } = services.shared.workspace;
    const doc = LangiumDocumentFactory.fromString(BODY, URI.parse("memory:///main.ddd"));
    LangiumDocuments.addDocument(doc);
    await DocumentBuilder.build([doc], { validation: true });
    const actions = await services.Ddd.lsp.CodeActionProvider!.getCodeActions(doc, {
      textDocument: { uri: doc.uri.toString() },
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
      context: { diagnostics: doc.diagnostics ?? [] },
    });
    const fix = actions?.find((a) => "isPreferred" in a && a.isPreferred) as CodeAction | undefined;
    expect(fix?.title).toBe(`Start the file with '${V}'`);
    expect(fix?.edit?.changes?.[doc.uri.toString()]?.[0]?.newText).toBe(`${V}\n\n`);
  });
});

describe("language version: the editor follows a file's role", () => {
  it("drops the missing-line error once a file is imported, and brings it back", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-version-role-"));
    try {
      const V = `version ${LANGUAGE_VERSION}`;
      const services = createDddServices(NodeFileSystem);
      const { LangiumDocuments, DocumentBuilder } = services.shared.workspace;
      DocumentBuilder.updateBuildOptions = { validation: true };
      const uri = (name: string) => URI.file(path.join(dir, name));
      const write = (name: string, text: string) => fs.writeFileSync(path.join(dir, name), text);
      write("main.ddd", `${V}\n${BODY}`);
      write("lib.ddd", "valueObject Label { text: string }\n");
      const lib = await LangiumDocuments.getOrCreateDocument(uri("lib.ddd"));
      const main = await LangiumDocuments.getOrCreateDocument(uri("main.ddd"));
      await DocumentBuilder.build([main, lib], { validation: true });
      const codesOf = () => (lib.diagnostics ?? []).map((d) => d.code);
      expect(codesOf()).toEqual(["loom.version-missing"]);
      // Only a hint: the workspace has a root, which may be about to import it.
      expect(lib.diagnostics?.[0]?.severity).toBe(4);

      const edit = async (text: string) => {
        write("main.ddd", text);
        await DocumentBuilder.update([uri("main.ddd")], []);
      };
      await edit(`${V}\nimport "lib.ddd"\n${BODY}`);
      expect(codesOf()).toEqual([]);
      await edit(`${V}\n${BODY}`);
      expect(codesOf()).toEqual(["loom.version-missing"]);
      await edit(`${V}\nimport "lib.ddd"\n${BODY}`);
      await DocumentBuilder.update([], [uri("main.ddd")]);
      expect(codesOf()).toEqual(["loom.version-missing"]);
      expect(lib.diagnostics?.[0]?.severity).toBe(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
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
