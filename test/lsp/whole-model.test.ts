// The editor shows what `ddd parse` reports (`src/lsp/whole-model.ts`): the same codes,
// at the same place, in the right file, after any edit and only once.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection, Diagnostic, PublishDiagnosticsParams } from "vscode-languageserver";
import {
  createConnection,
  StreamMessageReader,
  StreamMessageWriter,
} from "vscode-languageserver/node";
import { validateDocuments } from "../../src/api/index.js";
import {
  type DddDocumentBuilder,
  TYPING_PAUSE_MS,
} from "../../src/language/ddd-document-builder.js";
import { createDddServices } from "../../src/language/ddd-module.js";
import { loadProject } from "../../src/language/project-loader.js";
import { startServer } from "../../src/lsp/server.js";
import { WholeModelChecks } from "../../src/lsp/whole-model.js";
import { asRoot } from "../_helpers/versioned.js";

const TASKS = `context Projects {
  aggregate Task { headline: string  rank: int }
  criterion Any of Task = headline != ""
  retrieval Sorted of Task { where Any  sort: [title asc] }
}
`;
const MAIN = `import "./tasks.ddd"
system Shop { }
`;
const HOLDS_ITSELF = `system S {
  subdomain D { context C has handlers {
    valueObject Address { street: string  inner: Address? }
    aggregate A has crud { name: string  home: Address }
  } }
  api Api has routes(of: D)
  ui Web has pages(of: [Api]) { }
}
`;
const CODE = "loom.retrieval-sort-unknown-field";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "loom-whole-model-"));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

const SEVERITY = { 1: "error", 2: "warning", 3: "info", 4: "info" } as const;
const at = (r: Diagnostic["range"]): string =>
  `${r.start.line}:${r.start.character}-${r.end.line}:${r.end.character}`;

/** An editor on the files of `dir`, of which it has loaded `names`. */
async function open(files: Record<string, string>, names = Object.keys(files)) {
  const published: { file: string; diagnostics: Diagnostic[] }[] = [];
  const shown = new Map<string, Diagnostic[]>();
  const any: unknown = new Proxy(() => any, {
    get: (_, key) =>
      key === "then"
        ? undefined
        : key === "sendDiagnostics"
          ? async ({ uri, diagnostics }: PublishDiagnosticsParams) => {
              const file = basename(URI.parse(uri).fsPath);
              published.push({ file, diagnostics });
              shown.set(file, diagnostics);
            }
          : any,
    apply: () => any,
  });
  const checks = new WholeModelChecks(any as Connection);
  const { shared } = createDddServices({ connection: checks.connection, ...NodeFileSystem });
  const builder = shared.workspace.DocumentBuilder as DddDocumentBuilder;
  builder.updateBuildOptions = { validation: true };
  let runs = 0;
  let running = 0;
  const onRest = builder.onRest.bind(builder);
  builder.onRest = (run) =>
    onRest(async (token) => {
      running++;
      await run(token).finally(() => running--);
      runs++;
    });
  checks.watch(shared);
  // What Langium's server does with a build.
  builder.onUpdate((_, deleted) => {
    for (const uri of deleted)
      void checks.connection.sendDiagnostics({ uri: uri.toString(), diagnostics: [] });
  });
  const { DocumentState } = await import("langium");
  builder.onDocumentPhase(DocumentState.Validated, async (doc) => {
    void checks.connection.sendDiagnostics({
      uri: doc.uri.toString(),
      diagnostics: doc.diagnostics ?? [],
    });
  });

  const uri = (name: string): URI => URI.file(join(dir, name));
  const put = (texts: Record<string, string>): URI[] =>
    Object.entries(texts).map(([name, text]) => {
      writeFileSync(join(dir, name), text);
      return uri(name);
    });
  /** Typing pauses, and every check it starts has ended. */
  const pause = async (): Promise<void> => {
    const before = runs;
    for (let i = 0; runs === before || running > 0 || vi.getTimerCount() > 0; i++) {
      if (i > 20_000) throw new Error("the checks never ended");
      await vi.advanceTimersByTimeAsync(TYPING_PAUSE_MS);
      await new Promise((done) => setImmediate(done));
      // A check that had a file read ends before the build it asked for does.
      await shared.workspace.WorkspaceLock.read(() => {});
    }
  };
  put(files);
  const docs = [];
  for (const name of names)
    docs.push(await shared.workspace.LangiumDocuments.getOrCreateDocument(uri(name)));
  await builder.build(docs, { validation: true });
  await pause();
  return {
    published,
    shown,
    pause,
    type: (texts: Record<string, string>) => builder.update(put(texts), []),
    edit: async (texts: Record<string, string>) => {
      await builder.update(put(texts), []);
      await pause();
    },
    remove: async (name: string) => {
      rmSync(join(dir, name));
      await builder.update([], [uri(name)]);
      await pause();
    },
    lines: (): string[] =>
      [...shown]
        .flatMap(([file, list]) =>
          list.map((d) => `${file} ${at(d.range)} ${SEVERITY[d.severity!]} ${d.code} ${d.message}`),
        )
        .sort(),
    /** Where `code` is shown, as `file:line`. */
    where: (code: string): string[] =>
      [...shown].flatMap(([file, list]) =>
        list.filter((d) => d.code === code).map((d) => `${file}:${d.range.start.line + 1}`),
      ),
  };
}

/** What `ddd parse <entry>` reports on the files as they are on disk. */
async function parsed(entry: string): Promise<string[]> {
  const project = await loadProject(
    URI.file(join(dir, entry)),
    createDddServices(NodeFileSystem).shared,
  );
  return validateDocuments(project, { path: join(dir, entry) })
    .diagnostics.map((d) =>
      d.range
        ? `${basename(d.file ?? entry)} ${at(d.range)} ${d.severity} ${d.code} ${d.message}`
        : `${entry} 0:0-0:0 ${d.severity} ${d.code} ${d.node}: ${d.message}`,
    )
    .sort();
}

const files = { "main.ddd": asRoot(MAIN), "tasks.ddd": TASKS };

describe("the whole-model checks in the editor", () => {
  it("are shown in the file of the project they are about", async () => {
    const e = await open(files);
    expect(e.where(CODE)).toEqual(["tasks.ddd:4"]);
    expect(e.lines()).toEqual(await parsed("main.ddd"));
  });

  it("say once what two projects that share a file report on it", async () => {
    const e = await open({ ...files, "other.ddd": asRoot(MAIN) });
    expect(e.where(CODE)).toEqual(["tasks.ddd:4"]);
    await e.remove("other.ddd");
    expect(e.where(CODE)).toEqual(["tasks.ddd:4"]);
    expect(e.lines()).toEqual(await parsed("main.ddd"));
  });

  it("go along with the text until typing pauses, and then are the new ones", async () => {
    const e = await open(files);
    await e.type({ "tasks.ddd": `\n\n${TASKS}` });
    expect(e.where(CODE)).toEqual(["tasks.ddd:6"]);
    await e.pause();
    expect(e.lines()).toEqual(await parsed("main.ddd"));
    await e.type({ "tasks.ddd": TASKS.replace("title asc", "rank asc") });
    await e.pause();
    expect(e.where(CODE)).toEqual([]);
    expect(e.lines()).toEqual(await parsed("main.ddd"));
  });

  it("are left out while a file has a syntax error, and come back with the repair", async () => {
    const e = await open(files);
    await e.edit({ "main.ddd": files["main.ddd"].replace("{ }", "{") });
    expect(e.where("loom.parse-error")).toHaveLength(1);
    expect(e.where(CODE)).toEqual([]);
    await e.edit({ "main.ddd": files["main.ddd"] });
    expect(e.lines()).toEqual(await parsed("main.ddd"));
    expect(e.where(CODE)).toEqual(["tasks.ddd:4"]);
    await e.edit({ "tasks.ddd": TASKS.replace("rank: int", "rank: : int") });
    expect(e.shown.get("tasks.ddd")!.map((d) => d.code)).toEqual(["loom.parse-error"]);
    await e.edit({ "tasks.ddd": TASKS.replace("title asc", "rank asc") });
    expect(e.lines()).toEqual(await parsed("main.ddd"));
  });

  it("leave with a deleted file, whose import is then refused", async () => {
    const e = await open(files);
    await e.remove("tasks.ddd");
    expect(e.shown.get("tasks.ddd")).toEqual([]);
    expect(e.where("loom.import-not-found")).toEqual(["main.ddd:1"]);
    expect(e.lines()).toEqual(await parsed("main.ddd"));
  });

  it("read an imported file the editor has not loaded", async () => {
    const e = await open(files, ["main.ddd"]);
    expect(e.where(CODE)).toEqual(["tasks.ddd:4"]);
    expect(e.lines()).toEqual(await parsed("main.ddd"));
  });

  // Nobody tells the server what happens to a file outside the opened folder.
  it("follow an imported file the editor has not loaded: changed, no longer imported, gone", async () => {
    const e = await open(files, ["main.ddd"]);
    let note = 0;
    const editMain = (text = files["main.ddd"]) => e.edit({ "main.ddd": `${text}// ${++note}\n` });
    writeFileSync(join(dir, "tasks.ddd"), TASKS.replace("title asc", "rank asc"));
    await editMain();
    expect(e.where(CODE)).toEqual([]);
    expect(e.lines()).toEqual(await parsed("main.ddd"));
    writeFileSync(join(dir, "tasks.ddd"), TASKS);
    await editMain();
    expect(e.where(CODE)).toEqual(["tasks.ddd:4"]);
    await editMain(asRoot("system Shop { }\n"));
    expect(e.shown.get("tasks.ddd")).toEqual([]);
    expect(e.lines()).toEqual(await parsed("main.ddd"));
    await editMain();
    expect(e.where(CODE)).toEqual(["tasks.ddd:4"]);
    rmSync(join(dir, "tasks.ddd"));
    await editMain();
    expect(e.where("loom.import-not-found")).toEqual(["main.ddd:1"]);
    expect(e.lines()).toEqual(await parsed("main.ddd"));
  });

  it("go on for the other projects when a page macro fails in one", async () => {
    const e = await open({ ...files, "bad.ddd": asRoot(HOLDS_ITSELF) });
    expect(e.where("loom.macro-threw")).toContain("bad.ddd:7");
    expect(e.where(CODE)).toEqual(["tasks.ddd:4"]);
  });

  it("refuse a circle of imports where `ddd parse` does", async () => {
    const e = await open({
      "a.ddd": asRoot(`import "./b.ddd"\nsystem S { }\n`),
      "b.ddd": `import "./a.ddd"\ncontext C { aggregate T { name: string } }\n`,
    });
    expect(e.where("loom.import-cycle")).toEqual(["b.ddd:1"]);
    expect(e.lines()).toEqual(await parsed("a.ddd"));
  });

  it("stop for a newer edit, and nothing of the older text is shown", async () => {
    const e = await open(files);
    e.published.length = 0;
    await e.type({ "tasks.ddd": TASKS.replace("title asc", "older asc") });
    vi.advanceTimersByTime(TYPING_PAUSE_MS);
    await e.type({ "tasks.ddd": TASKS.replace("title asc", "newer asc") });
    await e.pause();
    const said = e.published.flatMap((p) => p.diagnostics.map((d) => String(d.message)));
    expect(said.filter((m) => m.includes("'older'"))).toEqual([]);
    expect(said.some((m) => m.includes("'newer'"))).toBe(true);
    expect(e.lines()).toEqual(await parsed("main.ddd"));
  });

  it("publish no file again whose messages did not change", async () => {
    const e = await open(files);
    e.published.length = 0;
    await e.edit({ "tasks.ddd": TASKS.replace("rank: int", "rank: int = 2") });
    // The build publishes the edited file and the one that reads it.
    expect(e.published.map((p) => p.file).sort()).toEqual(["main.ddd", "tasks.ddd", "tasks.ddd"]);
  });
});

it("the server outlives a build that throws", async () => {
  const connection = createConnection(
    new StreamMessageReader(new PassThrough()),
    new StreamMessageWriter(new PassThrough()),
  );
  const { workspace } = startServer(connection, NodeFileSystem);
  const said = vi.spyOn(console, "error").mockImplementation(() => {});
  const build = workspace.WorkspaceLock.write(() => Promise.reject(new RangeError("too deep")));
  await expect(build).resolves.toBeUndefined();
  expect(said).toHaveBeenCalledOnce();
  said.mockRestore();
});

// ---------------------------------------------------------------------------
// Edits nobody chose: lines removed, doubled and words swapped in shipped models.
// ---------------------------------------------------------------------------

const importsIn = (text: string): string[] =>
  [...text.matchAll(/^\s*import\s+"([^"]+)"/gm)].map((m) => m[1]!);

/** A model of the repository, its files beside each other under their own names. */
function model(entry: string): Record<string, string> {
  const out: Record<string, string> = {};
  const read = (path: string): void => {
    if (basename(path) in out) return;
    const text = readFileSync(path, "utf8");
    out[basename(path)] = text.replace(/^(\s*import\s+")[^"]*\/([^"/]+")/gm, "$1./$2");
    for (const path2 of importsIn(text)) read(resolve(dirname(path), path2));
  };
  read(resolve(entry));
  return out;
}

function edited(text: string, next: (n: number) => number): string {
  const lines = text.split("\n");
  const line = next(lines.length);
  const words = [...text.matchAll(/\b[A-Za-z]\w+\b/g)];
  const word = words[next(words.length)]!;
  const put = (w: string): string =>
    text.slice(0, word.index) + w + text.slice(word.index + word[0].length);
  switch (next(5)) {
    case 0:
      return lines.filter((_, i) => i !== line).join("\n");
    case 1:
      return [...lines.slice(0, line + 1), ...lines.slice(line)].join("\n");
    case 2:
      return [...lines.slice(0, line), "// a note", "", ...lines.slice(line)].join("\n");
    case 3:
      return put(words[next(words.length)]![0]);
    default:
      return put(`${word[0]}X`);
  }
}

it.each([
  "examples/value-collections.ddd",
  "web/src/examples/multifile-main.ddd",
])("any edit of %s leaves the editor with what `ddd parse` reports", async (path) => {
  const original = model(path);
  const entry = basename(path);
  const e = await open(original);
  expect(e.lines()).toEqual(await parsed(entry));
  const now = { ...original };
  let seed = 7;
  const next = (n: number): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * n);
  };
  const names = Object.keys(original);
  let compared = 0;
  for (let i = 0; i < 16; i++) {
    const name = names[next(names.length)]!;
    now[name] = edited(now[name]!, next);
    // An import line is not edited: a name the workspace still holds then resolves.
    if (importsIn(now[name]!).join() !== importsIn(original[name]!).join())
      now[name] = original[name]!;
    await e.edit({ [name]: now[name]! });
    const report = await parsed(entry);
    if (report.some((l) => l.includes(" loom.parse-error ") || l.includes(" loom.lex-error "))) {
      // The other files keep what was last reported on them; the whole-model checks stop.
      const broken = report.filter((l) => l.startsWith(`${name} `));
      expect(e.lines().filter((l) => l.startsWith(`${name} `))).toEqual(broken);
      now[name] = original[name]!;
      await e.edit({ [name]: now[name]! });
    }
    expect(e.lines()).toEqual(await parsed(entry));
    compared++;
  }
  expect(compared).toBe(16);
}, 120_000);
