// Layout contract for what `unfold` writes back into a user's file.
//
// The other unfold suites assert the *structure* of the ejected source (which
// pages, which `with` clause, does it re-parse).  This one asserts it reads
// like hand-written `.ddd`: no trailing whitespace, blank-line-separated
// declarations, and no line past the 100-column budget once the insertion
// indent is accounted for (2026-07 unfold review, defects 5-7 —
// `https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/unfold-printer-layout-review-2026-07.md`).

import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import type { CodeAction, Position, TextEdit } from "vscode-languageserver";
import { createDddServices } from "../../src/language/ddd-module.js";
import { validationHelper } from "../_helpers/versioned.js";

const services = createDddServices(NodeFileSystem);
const validate = validationHelper(services.Ddd);

function positionOf(source: string, marker: string): Position {
  const offset = source.indexOf(marker);
  if (offset < 0) throw new Error(`marker "${marker}" not found`);
  const before = source.slice(0, offset);
  const lines = before.split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

function offsetOf(text: string, pos: Position): number {
  let offset = 0;
  let line = 0;
  for (let i = 0; i < text.length && line < pos.line; i++) {
    if (text[i] === "\n") line++;
    offset = i + 1;
  }
  return offset + pos.character;
}

function applyEdits(text: string, edits: TextEdit[]): string {
  const sorted = [...edits].sort((a, b) =>
    a.range.start.line !== b.range.start.line
      ? b.range.start.line - a.range.start.line
      : b.range.start.character - a.range.start.character,
  );
  let out = text;
  for (const e of sorted) {
    const start = offsetOf(text, e.range.start);
    const end = offsetOf(text, e.range.end);
    out = out.slice(0, start) + e.newText + out.slice(end);
    text = out;
  }
  return out;
}

// An EMPTY `ui` body (`{ }`) — the inline-brace insert path, which used to
// leave the `{`'s space stranded as trailing whitespace.
const SOURCE = `system Demo {
  subdomain Selling { context Sales has handlers {
    aggregate Order is optimisticallyConcurrent {
      subject: string
      total: money
      status: OrderStatus
      operation ship(carrier: string) { }
      create(subject: string) { }
    }
    enum OrderStatus { draft, shipped }
    workflow Fulfil {
      create start(orderId: Order id) { }
    }
  } }
  api SalesApi has routes(of: Selling)
  ui Admin has pages(of: [SalesApi]) { }
}
`;

async function allUnfolds(source: string, marker: string): Promise<Map<string, string>> {
  const result = await validate(source);
  const document = result.document;
  const pos = positionOf(source, marker);
  const actions = (await services.Ddd.lsp.CodeActionProvider!.getCodeActions(document, {
    textDocument: { uri: document.textDocument.uri },
    range: { start: pos, end: pos },
    context: { diagnostics: [] },
  })) as CodeAction[];
  const out = new Map<string, string>();
  for (const a of actions) {
    const edits = a.edit?.changes?.[document.textDocument.uri] ?? [];
    out.set(a.title, applyEdits(source, edits));
  }
  return out;
}

describe("unfold output layout", () => {
  // The field's own `internal` would read as the inserted operation's.
  it("ends a hidden last field with a comma before an inserted operation", async () => {
    for (const close of ["\n    }", " }"]) {
      const source = `system Demo {
  subdomain Selling { context Sales {
    aggregate Order is optimisticallyConcurrent has softDelete {
      subject: string
      cost: money internal${close}
  } }
}
`;
      const unfolded = [...(await allUnfolds(source, "softDelete"))].filter(([, t]) =>
        /operation softDelete/.test(t),
      );
      expect(unfolded.length).toBeGreaterThan(0);
      for (const [title, text] of unfolded) {
        const codes = (await validate(text)).diagnostics.map((d) => String(d.code));
        expect(codes, `${title}\n${text}`).not.toContain("loom.operation-internal-comma");
        expect(codes, `${title}\n${text}`).not.toContain("loom.parse-error");
      }
    }
  });

  it("leaves no trailing whitespace on any line", async () => {
    for (const [title, text] of await allUnfolds(SOURCE, "pages(")) {
      const offenders = text
        .split("\n")
        .map((l, i) => [i + 1, l] as const)
        .filter(([, l]) => /[ \t]+$/.test(l))
        .map(([n, l]) => `${title} line ${n}: ${JSON.stringify(l)}`);
      expect(offenders).toEqual([]);
    }
  });

  it("blank-line-separates the ejected declarations", async () => {
    const text = (await allUnfolds(SOURCE, "pages(")).get("Unfold macro 'pages'")!;
    // A page is ejected beside an area; they must not run together into one wall.
    expect(text).toMatch(/\n\n\s*page FulfilWorkflow \{/);
  });

  it("does not open the block with a blank line", async () => {
    const text = (await allUnfolds(SOURCE, "pages(")).get("Unfold macro 'pages'")!;
    expect(text).not.toMatch(/ui Admin \{\n\n/);
  });

  it("keeps every line inside the 100-column budget", async () => {
    for (const [title, text] of await allUnfolds(SOURCE, "pages(")) {
      const offenders = text
        .split("\n")
        .map((l, i) => [i + 1, l] as const)
        .filter(([, l]) => l.length > 100)
        .map(([n, l]) => `${title} line ${n} (${l.length} cols): ${l.trim().slice(0, 60)}…`);
      expect(offenders).toEqual([]);
    }
  });

  it("re-parses cleanly for every offered unfold", async () => {
    for (const [title, text] of await allUnfolds(SOURCE, "pages(")) {
      const reparse = await validate(text);
      const errors = reparse.diagnostics.filter((d) => d.severity === 1);
      expect(errors.map((e) => `${title}: ${e.message}`)).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------
// Single-line host bodies.
//
// `aggregate Order has crud { subject: string }` opens and closes on ONE
// line.  Splitting only at the `}` stranded the body's existing member up on
// the header line while every inserted member landed indented below it:
//
//     aggregate Order { subject: string
//       createdAt: datetime managed
//     }
//
// The insert now reflows a same-line block — existing content moves down to
// member indent (relocated, never re-wrapped), then the printed members.
// ---------------------------------------------------------------------------

const ONE_LINE_BODY = `system Demo {
  context Sales {
    aggregate Order is optimisticallyConcurrent, has crud { subject: string }
  }
}
`;

describe("unfold into a single-line body", () => {
  it("moves the existing member down instead of stranding it on the header line", async () => {
    const text = (await allUnfolds(ONE_LINE_BODY, "crud")).get("Unfold macro 'crud'")!;
    expect(text).toContain(
      "    aggregate Order is optimisticallyConcurrent {\n      subject: string\n",
    );
    expect(text).not.toMatch(/Concurrent \{ subject: string\n/);
  });

  it("separates the relocated member from a multi-line insertion", async () => {
    const text = (await allUnfolds(ONE_LINE_BODY, "crud")).get("Unfold macro 'crud'")!;
    // `operation update(…) { … }` spans lines, so `joinDecls`' rule applies.
    expect(text).toMatch(/subject: string\n\n {6}operation update\(/);
  });

  it("re-parses cleanly", async () => {
    const text = (await allUnfolds(ONE_LINE_BODY, "crud")).get("Unfold macro 'crud'")!;
    const reparse = await validate(text);
    expect(reparse.diagnostics.filter((d) => d.severity === 1).map((e) => e.message)).toEqual([]);
  });

  it("keeps a single-line insertion tight against the relocated member", async () => {
    // A capability's mixin fields are one-liners — no blank line wanted.
    const src = `system Demo {
  context Sales {
    aggregate Order is tenantOwned, optimisticallyConcurrent { subject: string }
  }
}
`;
    const text = (await allUnfolds(src, "tenantOwned")).get("Unfold capability 'tenantOwned'")!;
    expect(text).toMatch(
      /aggregate Order is optimisticallyConcurrent \{\n {6}subject: string\n {6}\w/,
    );
  });
});
