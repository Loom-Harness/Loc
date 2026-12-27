// An AST check follows a declaration into whichever file of the project wrote
// it: a top-level member of a file with no `system { }` of its own composes
// into the project's single system, and is checked there.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDddServices } from "../../../src/language/ddd-module.js";
import { loadProject } from "../../../src/language/project-loader.js";
import { asRoots } from "../../_helpers/versioned.js";

/** `<file>:<line> <code>` for every AST error across the import graph. */
async function errorsOf(dir: string, files: Record<string, string>): Promise<string[]> {
  for (const [rel, content] of Object.entries(asRoots(files))) {
    fs.writeFileSync(path.join(dir, rel), content, "utf8");
  }
  const services = createDddServices(NodeFileSystem);
  const { all } = await loadProject(URI.file(path.join(dir, "main.ddd")), services.shared);
  return all
    .flatMap((d) =>
      (d.diagnostics ?? [])
        .filter((x) => x.severity === 1)
        .map(
          (x) =>
            `${path.basename(d.uri.fsPath)}:${x.range.start.line + 1} ${(x.data as { code?: string } | undefined)?.code ?? x.code}`,
        ),
    )
    .sort();
}

const DOMAIN = `subdomain L { context C has handlers {
  aggregate A is optimisticallyConcurrent, has crud { n: int
    invariant dup: n >= 0
    invariant dup: n <= 9 } } }
`;

const SYSTEM_BODY = `
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: node, contexts: [C], dataSources: [st], serves: X, port: 3000 }
`;

const CLEAN_DOMAIN = `subdomain L { context C has handlers { aggregate A has crud { n: int } } }\n`;

describe("AST checks reach every file of a project", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "loom-mf-ast-"));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("reports a check in an imported top-level subdomain at its own file and line", async () => {
    const errors = await errorsOf(tmp, {
      "lib.ddd": DOMAIN,
      "main.ddd": `import "./lib.ddd"\nsystem S {\n  api X has routes(of: L)${SYSTEM_BODY}}\n`,
    });
    expect(errors).toEqual(["lib.ddd:4 loom.rule-name-duplicate"]);
  });

  it("reports an imported deployment member, when the system sits in the entry file", async () => {
    const errors = await errorsOf(tmp, {
      "lib.ddd": `storage files { type: nothingKnown }\n`,
      "main.ddd": `import "./lib.ddd"\nsystem S {\n  ${CLEAN_DOMAIN}  api X has routes(of: L)${SYSTEM_BODY}}\n`,
    });
    expect(errors).toEqual(["lib.ddd:1 loom.storage-type-unknown"]);
  });

  it("charges a name declared in two files once, to the file that is not the system's", async () => {
    const errors = await errorsOf(tmp, {
      "lib.ddd": `api X has routes(of: L)\nstorage db { type: postgres }\n`,
      "main.ddd": `import "./lib.ddd"\nsystem S {\n  ${CLEAN_DOMAIN}  api X has routes(of: L)${SYSTEM_BODY}}\n`,
    });
    expect(errors).toEqual(["lib.ddd:1 loom.duplicate-api", "lib.ddd:2 loom.duplicate-storage"]);
  });

  it("finds the `user` block an `auth` block needs in another file", async () => {
    const errors = await errorsOf(tmp, {
      "lib.ddd": `user { id: guid }\n`,
      "main.ddd": `import "./lib.ddd"\nsystem S {\n  ${CLEAN_DOMAIN}  auth { oidc { issuer: env("I") clientId: env("C") audience: env("A") } }\n  api X has routes(of: L)${SYSTEM_BODY}}\n`,
    });
    expect(errors).toEqual([]);
  });

  it("is silent on a project split across files with nothing wrong", async () => {
    const errors = await errorsOf(tmp, {
      "lib.ddd": `${CLEAN_DOMAIN}api X has routes(of: L)\n`,
      "main.ddd": `import "./lib.ddd"\nsystem S {${SYSTEM_BODY}}\n`,
    });
    expect(errors).toEqual([]);
  });

  it("resolves a `refetch(<Aggregate>)` against the aggregates of every file", async () => {
    const errors = await errorsOf(tmp, {
      "lib.ddd": `ui W {
  on C.Placed(e) { refetch(A) }
}
`,
      "main.ddd": `import "./lib.ddd"
system S {
  subdomain L { context C has handlers {
    aggregate A has crud { n: int }
    published event Placed { n: int }
    channel Life { carries: [Placed] delivery: broadcast retention: ephemeral }
  } }
  api X has routes(of: L)${SYSTEM_BODY}}
`,
    });
    expect(errors).toEqual([]);
  });
});
