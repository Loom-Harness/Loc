// Two role gates in one body: past the throw of the first, TypeScript narrows
// `currentUser.role` to the value it compared, and the second gate's comparison to
// another value is an error (TS2367) in the generated project's own typecheck.
// Checked by compiling the emitted gate lines, not by reading them.

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const model = (members: string) =>
  `
language Domain { term Note { plural: Notes } }
system Desk {
  roles { agent manager }
  user { id: string  role: string  team: string? }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    context Notes has handlers {
      policy IsAgent(): bool = currentUser.role == agent
      ${members}
    }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Notes, kind: state, use: pg }
  deployable desk { platform: node contexts: [Notes] dataSources: [st] serves: A port: 3000 auth: required }
}
`;

/** Every emitted `throw new ForbiddenError` line, per handler function. */
async function gateRuns(src: string): Promise<string[][]> {
  const files = await generateSystemFiles(src);
  const runs: string[][] = [];
  for (const [path, text] of files) {
    if (!/dispatch\.ts$|workflows\.ts$/.test(path)) continue;
    for (const body of text.split(
      /db\.transaction\(async|async \(httpCtx\)|export async function/,
    )) {
      const lines = body.split("\n").filter((l) => l.includes("throw new ForbiddenError("));
      if (lines.length > 0) runs.push(lines);
    }
  }
  return runs;
}

/** The type errors of one handler's gate lines, run in their order. */
function typeErrors(lines: string[]): string[] {
  const source = `
class ForbiddenError extends Error {}
type Role = "agent" | "manager";
declare function given(): { role: Role; team: string | null; isSystem?: boolean };
export function handler(cmd: { secret?: string | null }): void {
  const currentUser = given();
${lines.join("\n")}
}`;
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
  };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile;
  host.getSourceFile = (name, ...rest) =>
    name === "gates.ts"
      ? ts.createSourceFile(name, source, ts.ScriptTarget.ES2022)
      : read(name, ...rest);
  return ts
    .getPreEmitDiagnostics(ts.createProgram(["gates.ts"], options, host))
    .map((d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
}

describe("node: several role gates in one body", () => {
  it("compile when a mask's write gate follows the lifecycle gate", async () => {
    const runs = await gateRuns(
      model(`aggregate Note has crud(requires: IsAgent) {
        title: string
        secret: string? mask unless currentUser.role == manager
      }`),
    );
    expect(Math.max(...runs.map((r) => r.length))).toBe(2);
    for (const run of runs) expect(typeErrors(run), run.join("\n")).toEqual([]);
  });

  it("leave a lone gate, and a null test the body may rely on, as written", async () => {
    const runs = await gateRuns(
      model(`aggregate Note has crud(requires: IsAgent) { title: string }
      workflow file {
        create(title: string) requires currentUser.team != null && currentUser.role == agent {
          send CreateNote { title: title }
        }
      }`),
    );
    const lines = runs.flat();
    expect(lines.filter((l) => l.includes("team")).join()).not.toContain("as boolean");
    for (const run of runs.filter((r) => r.length === 1)) {
      expect(run[0]).not.toContain("as boolean");
    }
  });
});
