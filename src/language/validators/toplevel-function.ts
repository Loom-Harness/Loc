// Top-level (ambient) helper `function` checks (stdlib).
//
// A top-level function — declared at file root or inside a `system { }`,
// visible workspace-wide — INLINES its expression body at every call site
// during lowering (`inlineTopLevelFn`).  The gates:
//
//   loom.duplicate-toplevel-function — a call inlines one body, so a name is
//       declared once in the project.
//   loom.function-toplevel-block — only the expression form (`= <expr>`) is
//       inlinable; a block-form (`{ … }`) top-level function has no emission
//       home yet (deferred), so it is rejected.
//   loom.currentuser-not-in-request-scope — a function is a pure calculation
//       over its parameters, so its body reads no `currentUser`, even though
//       the call sites it would be inlined at may.
//   loom.function-recursive — inlining must terminate, so a top-level
//       function must not call itself directly or through a mutual cycle.
//
// (Recursion is legal for LOCAL aggregate/VO/workflow functions — those emit
// as real methods — so this gate scopes strictly to top-level functions.)

import { AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { composedFor } from "../composed-roots.js";
import {
  type FunctionDecl,
  isFunctionDecl,
  isNameRef,
  isSystem,
  type Model,
} from "../generated/ast.js";
import { envForNode, isAssignable, resolveTypeRef, typeToString } from "../type-system.js";
import { canPromoteLiteralTo } from "./_shared.js";
import { misfit } from "./branch-values.js";

/** Top-level (file-root or system-level) FunctionDecls of one file. */
function topLevelFunctions(model: Model): FunctionDecl[] {
  return model.members
    .flatMap((m) => [m, ...(isSystem(m) ? m.members : [])])
    .filter(isFunctionDecl);
}

export function checkTopLevelFunctions(model: Model, accept: ValidationAcceptor): void {
  const declared = topLevelFunctions(model);
  if (declared.length === 0) return;

  // One name, one body, across every file of the project.  Within a file the
  // later declaration is the duplicate; between files each one is.
  const elsewhere = new Set(
    composedFor(model)
      .flatMap(topLevelFunctions)
      .map((f) => f.name),
  );
  const fns = new Map<string, FunctionDecl>();
  for (const fn of declared) {
    if (fns.has(fn.name) || elsewhere.has(fn.name)) {
      accept("error", diagMessage("loom.duplicate-toplevel-function", { name: fn.name }), {
        node: fn,
        property: "name",
        code: "loom.duplicate-toplevel-function",
      });
    }
    if (!fns.has(fn.name)) fns.set(fn.name, fn);
  }

  // (1) Block-form top-level functions have no emission home — reject.
  //     Expression-form: check the body types to the declared return (the
  //     `checkFunction` member check isn't dispatched at top level, and the
  //     call site trusts the DECLARED type, so a lying body must be caught here).
  for (const fn of fns.values()) {
    if (!fn.body) {
      accept("error", diagMessage("loom.function-toplevel-block", { name: fn.name }), {
        node: fn,
        property: "name",
        code: "loom.function-toplevel-block",
      });
      continue;
    }
    const user = [fn.body, ...AstUtils.streamAllContents(fn.body)].find(
      (n) => isNameRef(n) && n.name === "currentUser",
    );
    if (user) {
      accept(
        "error",
        diagMessage("loom.currentuser-not-in-request-scope#function", { name: fn.name }),
        { node: user, code: "loom.currentuser-not-in-request-scope" },
      );
    }
    const declared = resolveTypeRef(fn.returnType);
    const bad =
      declared.kind !== "unknown" &&
      misfit(
        fn.body,
        envForNode(fn.body),
        (t, e) => isAssignable(t, declared) || canPromoteLiteralTo(e, declared),
      );
    if (bad) {
      accept(
        "error",
        diagMessage("loom.function-return-type-mismatch", {
          name: fn.name,
          actual: typeToString(bad.type, declared),
          declared: typeToString(declared, bad.type),
          branch: bad.branch,
        }),
        { node: fn, property: "body", code: "loom.function-return-type-mismatch" },
      );
    }
  }

  // (2) Recursion (direct or mutual) makes inlining non-terminating — reject.
  // Build the call graph over top-level function names (self-calls included).
  const edges = new Map<string, Set<string>>();
  for (const [name, fn] of fns) {
    const callees = new Set<string>();
    if (fn.body) {
      for (const n of AstUtils.streamAllContents(fn.body)) {
        if (isNameRef(n) && fns.has(n.name)) callees.add(n.name);
      }
    }
    edges.set(name, callees);
  }
  const reaches = (from: string, target: string, seen: Set<string>): boolean => {
    for (const c of edges.get(from) ?? []) {
      if (c === target) return true;
      if (!seen.has(c)) {
        seen.add(c);
        if (reaches(c, target, seen)) return true;
      }
    }
    return false;
  };
  for (const [name, fn] of fns) {
    if (reaches(name, name, new Set())) {
      accept("error", diagMessage("loom.function-recursive", { name }), {
        node: fn,
        property: "name",
        code: "loom.function-recursive",
      });
    }
  }
}
