// Sibling emission: an aggregate-hosted macro may emit declarations BESIDE its
// host (into the host's context) through `ExpandContext.sibling`.  The
// expander splices them override-by-name, expands each emitted aggregate's own
// `with` clause exactly once, keeps a `marker` macro's name as the host's
// capability tag, and refuses a sibling from a host with no context around it.
// `unfold` prints the siblings into the context and keeps a marker's `with`.
//
// Registration is process-global, so the test macros use unique `__unitTest_`
// names and are in the registry only while this file runs.

import { AstUtils } from "langium";
import { NodeFileSystem } from "langium/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CodeAction, Position, TextEdit } from "vscode-languageserver";
import { createDddServices } from "../../src/language/ddd-module.js";
import {
  type Aggregate,
  type BoundedContext,
  isAggregate,
  isBoundedContext,
  isEnumDecl,
  type Model,
} from "../../src/language/generated/ast.js";
import type { MacroDefinition, MacroTarget, ParamSpec } from "../../src/macros/api/define.js";
import { aggregate, enumDecl, field, primType } from "../../src/macros/api/index.js";
import { _unregisterMacroForTests, registerMacro } from "../../src/macros/registry.js";
import { loadStdlibMacros } from "../../src/macros/stdlib/index.js";
import { CAPABILITIES_TAG } from "../../src/util/capability-tag.js";
import { parseString } from "../_helpers/parse.js";
import { withPlurals } from "../_helpers/plurals.js";
import { validationHelper } from "../_helpers/versioned.js";

loadStdlibMacros();

const MINE: MacroDefinition[] = [];
beforeAll(() => {
  for (const def of MINE) registerMacro(def);
});
afterAll(() => {
  for (const def of MINE) _unregisterMacroForTests(def.name);
});
function ensure<T extends MacroTarget>(def: MacroDefinition<ParamSpec, T>): void {
  MINE.push(def as MacroDefinition);
}

const NOTE = "__unitTest_siblingNote";
// Emits `<Host>Kind` and `<Host>Note is timestamped, attributed` next to the host, reading
// the workspace's tenancy registry through `facts`.
ensure<"aggregate">({
  name: NOTE,
  target: "aggregate",
  marker: true,
  expand: (ctx) => {
    const host = ctx.target;
    return [
      ctx.sibling!(enumDecl(`${host.name}Kind`, ["A", "B"])),
      ctx.sibling!(
        aggregate(
          `${host.name}Note`,
          [field("text", primType("string")), field("registry", primType("string"))],
          { is: ["timestamped", "attributed"] },
        ),
      ),
      ...(ctx.facts?.tenancyRegistry
        ? [ctx.sibling!(enumDecl(`${host.name}${ctx.facts.tenancyRegistry.name}Kind`, ["X"]))]
        : []),
    ];
  },
});

const CTX_SIBLING = "__unitTest_contextSibling";
// A context host has no context around it: its sibling is refused.
ensure<"context">({
  name: CTX_SIBLING,
  target: "context",
  expand: (ctx) => [ctx.sibling!(enumDecl("Stray", ["A"]))],
});

const tagsOf = (a: Aggregate): string[] =>
  (a as { [CAPABILITIES_TAG]?: string[] })[CAPABILITIES_TAG] ?? [];

function contextOf(model: Model, name: string): BoundedContext {
  for (const n of AstUtils.streamAllContents(model)) {
    if (isBoundedContext(n) && n.name === name) return n;
  }
  throw new Error(`no context ${name}`);
}

const SOURCE = `
context C {
  aggregate Doc has ${NOTE} { title: string }
}`;

describe("macro sibling emission", () => {
  it("splices siblings into the host's context and tags a marker host", async () => {
    const { model, errors } = await parseString(
      // `DocNote` is the aggregate the macro writes beside its host.
      withPlurals(SOURCE, "aggregate DocNote"),
    );
    expect(errors).toEqual([]);
    const ctx = contextOf(model, "C");
    const names = ctx.members.map((m) => (m as { name?: string }).name);
    expect(names).toEqual(["Doc", "Docs", "DocKind", "DocNote", "DocNotes"]);
    expect(isEnumDecl(ctx.members[2])).toBe(true);
    const doc = ctx.members[0] as Aggregate;
    expect(tagsOf(doc)).toContain(NOTE);
  });

  it("expands an emitted aggregate's own `with` clause exactly once", async () => {
    const { model } = await parseString(withPlurals(SOURCE));
    const note = contextOf(model, "C").members.find(
      (m) => isAggregate(m) && m.name === "DocNote",
    ) as Aggregate;
    // each once, not twice: the first sweep's live stream reaches the
    // spliced sibling after `spliceSiblings` already expanded it.
    expect(tagsOf(note).filter((t) => t !== "versioned")).toEqual(["timestamped", "attributed"]);
    expect(note.members.map((m) => (m as { name?: string }).name)).toContain("createdAt");
  });

  it("keeps an authored declaration over a sibling of the same name", async () => {
    const { model, errors } = await parseString(
      withPlurals(`
context C {
  aggregate Doc has ${NOTE} { title: string }
  enum DocKind { Z }
}`),
    );
    expect(errors).toEqual([]);
    const kinds = contextOf(model, "C").members.filter(
      (m) => isEnumDecl(m) && m.name === "DocKind",
    );
    expect(kinds).toHaveLength(1);
    expect((kinds[0] as { values: { name: string }[] }).values.map((v) => v.name)).toEqual(["Z"]);
  });

  it("hands the macro the workspace facts", async () => {
    const { model } = await parseString(
      withPlurals(`
system S {
  user { id: string  tenantId: string }
  subdomain M {
    tenancy using Org
    context C {
      aggregate Org is optimisticallyConcurrent { name: string }
      aggregate Doc is optimisticallyConcurrent, has ${NOTE} { title: string }
    }
  }
}`),
    );
    const names = contextOf(model, "C").members.map((m) => (m as { name?: string }).name);
    expect(names).toContain("DocOrgKind");
  });

  it("refuses a sibling from a host with no context around it", async () => {
    const { model, diagnostics } = await parseString(
      withPlurals(`
context C has ${CTX_SIBLING} {
  aggregate Doc { title: string }
}`),
    );
    expect(diagnostics.map((d) => d.code)).toContain("loom.macro-escapes-host");
    expect([...AstUtils.streamAllContents(model)].some(isEnumDecl)).toBe(false);
  });
});

// --- unfold ---------------------------------------------------------------

function positionOf(source: string, marker: string): Position {
  const offset = source.indexOf(marker);
  if (offset < 0) throw new Error(`marker "${marker}" not found`);
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

function offsetOf(text: string, pos: Position): number {
  const lines = text.split("\n");
  let off = 0;
  for (let i = 0; i < pos.line; i++) off += lines[i]!.length + 1;
  return off + pos.character;
}

function applyEdits(text: string, edits: TextEdit[]): string {
  const sorted = [...edits].sort(
    (a, b) => offsetOf(text, b.range.start) - offsetOf(text, a.range.start),
  );
  let out = text;
  for (const e of sorted) {
    out =
      out.slice(0, offsetOf(text, e.range.start)) +
      e.newText +
      out.slice(offsetOf(text, e.range.end));
  }
  return out;
}

describe("unfold of a sibling-emitting marker macro", () => {
  const services = createDddServices(NodeFileSystem);
  const validate = validationHelper(services.Ddd);

  async function unfoldActions(source: string): Promise<{ actions: CodeAction[]; uri: string }> {
    const { document } = await validate(source);
    const pos = positionOf(source, NOTE);
    const actions = (await services.Ddd.lsp.CodeActionProvider!.getCodeActions(document, {
      textDocument: { uri: document.textDocument.uri },
      range: { start: pos, end: pos },
      context: { diagnostics: [] },
    })) as CodeAction[];
    return {
      actions: actions.filter((a) => a.title.startsWith("Unfold macro")),
      uri: document.textDocument.uri,
    };
  }

  it("prints the siblings into the context, keeps the `with`, and round-trips", async () => {
    const source = `context C {
  aggregate Doc has ${NOTE} {
    title: string
  }
}
`;
    const { actions, uri } = await unfoldActions(source);
    expect(actions).toHaveLength(1);
    const out = applyEdits(source, actions[0]!.edit?.changes?.[uri] ?? []);
    expect(out).toContain(`aggregate Doc has ${NOTE} {`);
    expect(out).toContain("enum DocKind");
    expect(out).toContain("aggregate DocNote is timestamped, attributed");
    // The ejected source is ordinary Loom, and a second unfold finds nothing
    // left to eject (the authored siblings win by name).
    const again = await validate(out);
    expect(again.diagnostics.filter((d) => d.severity === 1).map((d) => d.message)).toEqual([]);
    expect((await unfoldActions(out)).actions).toEqual([]);
  });
});
