// Traceability artifact validators — `requirement` declarations.
// Validates allowed property keys / required props / enum values,
// and detects parent-chain cycles.

import { AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import type { DddServices } from "../ddd-module.js";
import {
  isExpectStmt,
  isTestBlock,
  isTestE2E,
  type LanguageDecl,
  type ListLit,
  type Model,
  type Requirement,
  type Solution,
  Targetable,
  type TestCase,
} from "../generated/ast.js";
import { composedRoots } from "./composition.js";
import { modelContents } from "./model-contents.js";

/** Validate `requirement` traceability artifacts: the allowed keys,
 *  the value shape of each, that each declared `type`/`status` is one of
 *  the known enum values, and that the parent chain is acyclic. */
export function checkTraceability(
  model: Model,
  accept: ValidationAcceptor,
  services?: DddServices,
): void {
  checkLanguage(model, accept);
  const ALLOWED_KEYS = new Set([
    "type",
    "title",
    "status",
    "priority",
    "description",
    "rationale",
    "source",
    "owner",
    "tags",
  ]);
  const TYPES = new Set([
    "UserStory",
    "UseCase",
    "AcceptanceCriteria",
    "BusinessReq",
    "Quality",
    "Constraint",
  ]);
  const STATUSES = new Set(["Draft", "Approved", "InProgress", "Done"]);

  const requirements = model.members.filter((m): m is Requirement => m.$type === "Requirement");

  for (const req of requirements) {
    const seen = new Set<string>();
    let hasType = false;
    let hasTitle = false;
    for (const p of req.props) {
      if (!ALLOWED_KEYS.has(p.name)) {
        accept(
          "error",
          diagMessage("loom.requirement-property-unknown", {
            name: p.name,
            known: [...ALLOWED_KEYS].join(", "),
          }),
          { node: p, property: "name", code: "loom.requirement-property-unknown" },
        );
        continue;
      }
      if (seen.has(p.name)) {
        accept("error", diagMessage("loom.requirement-property-duplicate", { name: p.name }), {
          node: p,
          property: "name",
          code: "loom.requirement-property-duplicate",
        });
      }
      seen.add(p.name);

      const v = p.value;
      if (p.name === "type") {
        hasType = true;
        const name = v?.$type === "NameRef" ? (v as { name: string }).name : undefined;
        if (!name || !TYPES.has(name)) {
          accept(
            "error",
            diagMessage("loom.requirement-type-invalid", { known: [...TYPES].join(", ") }),
            { node: p, property: "value", code: "loom.requirement-type-invalid" },
          );
        }
      } else if (p.name === "status") {
        const name = v?.$type === "NameRef" ? (v as { name: string }).name : undefined;
        if (!name || !STATUSES.has(name)) {
          accept(
            "error",
            diagMessage("loom.requirement-status-invalid", { known: [...STATUSES].join(", ") }),
            { node: p, property: "value", code: "loom.requirement-status-invalid" },
          );
        }
      } else if (p.name === "title") {
        hasTitle = true;
        if (v?.$type !== "StringLit") {
          accept("error", diagMessage("loom.requirement-title-not-string"), {
            node: p,
            property: "value",
            code: "loom.requirement-title-not-string",
          });
        }
      } else if (p.name === "priority") {
        if (v?.$type !== "IntLit") {
          accept("error", diagMessage("loom.requirement-priority-not-int"), {
            node: p,
            property: "value",
            code: "loom.requirement-priority-not-int",
          });
        }
      } else if (p.name === "description" || p.name === "rationale" || p.name === "owner") {
        if (v?.$type !== "StringLit") {
          accept("error", diagMessage("loom.requirement-value-invalid#text", { name: p.name }), {
            node: p,
            property: "value",
            code: "loom.requirement-value-invalid",
          });
        }
      } else if (p.name === "source") {
        const items = v?.$type === "ListLit" ? (v as ListLit).elements : [v];
        if (items.length === 0 || items.some((i) => i?.$type !== "StringLit")) {
          accept("error", diagMessage("loom.requirement-value-invalid#source"), {
            node: p,
            property: "value",
            code: "loom.requirement-value-invalid",
          });
        }
      } else if (p.name === "tags") {
        const items = v?.$type === "ListLit" ? (v as ListLit).elements : undefined;
        if (
          !items ||
          items.length === 0 ||
          items.some((i) => i.$type !== "StringLit" && i.$type !== "NameRef")
        ) {
          accept("error", diagMessage("loom.requirement-value-invalid#tags"), {
            node: p,
            property: "value",
            code: "loom.requirement-value-invalid",
          });
        }
      }
    }
    if (!hasType) {
      accept("error", diagMessage("loom.requirement-property-missing#type", { name: req.name }), {
        node: req,
        property: "name",
        code: "loom.requirement-property-missing",
      });
    }
    if (!hasTitle) {
      accept("error", diagMessage("loom.requirement-property-missing#title", { name: req.name }), {
        node: req,
        property: "name",
        code: "loom.requirement-property-missing",
      });
    }
  }

  // Parent acyclicity — walk the parent chain from each requirement
  // and flag the first node that re-enters a requirement already on
  // its own path.
  for (const req of requirements) {
    const path = new Set<string>([req.name]);
    let cur = req.parent?.ref;
    while (cur) {
      if (path.has(cur.name)) {
        accept("error", diagMessage("loom.requirement-parent-cycle", { name: req.name }), {
          node: req,
          property: "parent",
          code: "loom.requirement-parent-cycle",
        });
        break;
      }
      path.add(cur.name);
      cur = cur.parent?.ref;
    }
  }

  checkAmbiguousTargets(model, accept, services);
  checkVerifyingTestsAssert(model, accept);
}

/** A `covers`/`entitles` name that two declarations export resolves to
 *  whichever the index lists first, so the link would silently point at
 *  one of them.  Refused: each code reference names one declaration. */
function checkAmbiguousTargets(
  model: Model,
  accept: ValidationAcceptor,
  services?: DddServices,
): void {
  const index = services?.shared.workspace.IndexManager;
  if (!index) return;
  const links = model.members.filter(
    (m): m is Solution | TestCase => m.$type === "Solution" || m.$type === "TestCase",
  );
  if (links.length === 0) return;
  // Only declarations of this project count: an unrelated project loaded
  // into the same LSP workspace may reuse every name.
  const project = new Set(
    [model, ...composedRoots(model, services)].map((m) => AstUtils.getDocument(m).uri.toString()),
  );
  const byName = new Map<string, Set<string>>();
  for (const d of index.allElements(Targetable.$type, project)) {
    const nodes = byName.get(d.name) ?? new Set<string>();
    nodes.add(`${d.documentUri.toString()}#${d.path}`);
    byName.set(d.name, nodes);
  }
  const report = (refText: string): string | undefined => {
    const nodes = byName.get(refText);
    if (!nodes || nodes.size < 2) return undefined;
    return diagMessage("loom.requirement-target-ambiguous", {
      name: refText,
      count: nodes.size,
    });
  };
  const code = "loom.requirement-target-ambiguous";
  for (const link of links) {
    if (link.$type === "Solution") {
      link.entitles.forEach((ref, index) => {
        const msg = report(ref.$refText);
        if (msg) accept("error", msg, { node: link, property: "entitles", index, code });
      });
    } else {
      link.covers.forEach((ref, index) => {
        const msg = report(ref.$refText);
        if (msg) accept("error", msg, { node: link, property: "covers", index, code });
      });
    }
  }
}

/** A `test` / `test e2e` that `verifies` a test case is that test case's
 *  evidence, so it must assert something: with no `expect` it would pass
 *  by doing nothing and roll its requirement up to VERIFIED. */
function checkVerifyingTestsAssert(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isTestBlock(node) && !isTestE2E(node)) continue;
    if (!node.verifies || node.body.some(isExpectStmt)) continue;
    accept(
      "error",
      diagMessage("loom.test-verifies-without-expect", {
        name: JSON.stringify(node.name),
        testCase: node.verifies.$refText,
      }),
      { node, property: "verifies", code: "loom.test-verifies-without-expect" },
    );
  }
}

/** Validate `language` dictionaries: the term property keys (`plural`,
 *  `description`), their value shapes and duplicate terms. */
function checkLanguage(model: Model, accept: ValidationAcceptor): void {
  const KEYS = ["plural", "description"];
  const seen = new Set<string>();
  for (const decl of model.members) {
    if (decl.$type !== "LanguageDecl") continue;
    for (const term of (decl as LanguageDecl).terms) {
      if (seen.has(term.name)) {
        accept("error", diagMessage("loom.language-term-duplicate", { name: term.name }), {
          node: term,
          property: "name",
          code: "loom.language-term-duplicate",
        });
      }
      seen.add(term.name);
      for (const p of term.props) {
        if (!KEYS.includes(p.name)) {
          accept(
            "error",
            diagMessage("loom.language-term-property-unknown", {
              name: p.name,
              known: KEYS.join(", "),
            }),
            { node: p, property: "name", code: "loom.language-term-property-unknown" },
          );
          continue;
        }
        const want = p.name === "plural" ? "NameRef" : "StringLit";
        if (p.value.$type !== want) {
          accept("error", diagMessage("loom.language-term-value-invalid", { name: p.name }), {
            node: p,
            property: "value",
            code: "loom.language-term-value-invalid",
          });
        }
      }
    }
  }
}
