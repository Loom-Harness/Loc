// Shared leaf helpers for the JS-family `WalkerTarget` implementations
// (tsx / svelte / vue).  These targets speak the same surface JS — the
// TanStack Query hook-name family, the decimal.js money convention,
// JSX-style `{}`-significant text — so one helper tail serves all three rather
// than three copies of it.  HEEx stays apart (Elixir spellings throughout).
//
// Behaviour contract: every function here emits identically for all three
// targets — the per-frontend byte-identity gates pin this.

import type { TypeIR } from "../../ir/types/loom-ir.js";
import { plural } from "../../util/naming.js";
import { FRONTEND_DECIMAL } from "../_expr/js-decimal.js";
import type { TranslateSpec, VariantMatchSpec, WalkerTarget } from "./target.js";

/** The JS frontends' call into the generated runtime for a rich-text sentence:
 *  `tRich(key, default, { hole: expr })`, which returns the sentence as HTML. */
export function jsRichTranslateCall(spec: TranslateSpec): string {
  const args = [JSON.stringify(spec.key), JSON.stringify(spec.message)];
  if (spec.values && spec.values.length > 0) {
    args.push(`{ ${spec.values.map((v) => `${v.name}: ${v.expr}`).join(", ")} }`);
  }
  return `${spec.fn ?? "tRich"}(${args.join(", ")})`;
}

/** Hook local-variable name: `customerList`, `orderCreate`. */
function hookVarName(aggregate: string, op: string): string {
  return `${lowerFirstName(aggregate)}${op === "all" ? "List" : upperFirstName(op)}`;
}

/** What a criterion read returns, as a noun: `findAllByOrdersByTotal` →
 *  `ordersByTotal`, `findAllByEmail` → `customersByEmail`. */
function matchedLocal(aggregate: string, criterion: string): string {
  const collection = plural(upperFirstName(aggregate));
  if (criterion.includes(collection)) return lowerFirstName(criterion);
  const link = /^(?:By|For|From|In|Of|With|Without)[A-Z]/.test(criterion) ? "" : "By";
  return `${lowerFirstName(collection)}${link}${criterion}`;
}

/** The local a page hoists a query or mutation hook into: `orders`, `order`,
 *  `createOrder`, `ordersByTotal`, `orderHistory`.  Reserved spelling, settled
 *  by `spellLocals` / `spellComponent`: a page's own state may already be called `order`. */
export function queryLocal(aggregate: string, op: string): string {
  const word = (): string => {
    if (op === "all") return lowerFirstName(plural(upperFirstName(aggregate)));
    if (op === "byId") return lowerFirstName(aggregate);
    if (op === "history" || /^by[A-Z]/.test(op)) return hookVarName(aggregate, op);
    const criterion = /^findAllBy([A-Z]\w*)$/.exec(op)?.[1];
    if (criterion) return matchedLocal(aggregate, criterion);
    // `placeOrder` on Order already names it.
    return (
      lowerFirstName(op) + (op.endsWith(upperFirstName(aggregate)) ? "" : upperFirstName(aggregate))
    );
  };
  return `__${word()}__0`;
}

/** The function that writes the state cell `name` on `target`, for a pack's input. */
export const stateSetter = (target: WalkerTarget, name: string): string =>
  target.stateSetter?.(name) ?? `set${upperFirstName(name)}`;

/** The local that holds every row of an aggregate's list (`allOrders`), beside
 *  the `orders` a page-by-page read hoists into. */
export function wholeListLocal(aggregate: string): string {
  return `__all${plural(upperFirstName(aggregate))}__0`;
}

/** TanStack-Query hook fn name — the `use<Op><Single>` family shared
 *  by react-query / svelte-query / vue-query (mirrors
 *  `walker/api-hooks.ts`). */
export function hookFnName(aggregate: string, op: string): string {
  const single = upperFirstName(aggregate);
  if (op === "all") return `use${single}List`;
  if (op === "byId") return `use${single}ById`;
  if (op === "create") return `useCreate${single}`;
  if (op === "update") return `useUpdate${single}`;
  if (op === "delete") return `useDelete${single}`;
  return `use${upperFirstName(op)}${single}`;
}

/** The query schema of a read, in the aggregate's api module: `OrderListQuery`
 *  for the list `useOrderList` reads (`ListQuery` would be a find named
 *  `list`), else the find's own name. */
export function querySchemaName(aggregate: string, op: string): string {
  return op === "all" ? `${upperFirstName(aggregate)}ListQuery` : `${upperFirstName(op)}Query`;
}

/** Zero value per type — JS literals; same table for every JS-family
 *  frontend (shared wire shape + decimal.js money convention). */
export function defaultInitForJs(type: TypeIR, decimal: string = FRONTEND_DECIMAL): string {
  if (type.kind === "primitive") {
    switch (type.name) {
      case "int":
      case "decimal":
        return "0";
      case "long":
        return "0n";
      case "money":
        return `new ${decimal}("0")`;
      case "bool":
        return "false";
      case "string":
      case "date":
      case "datetime":
      case "guid":
        return '""';
    }
  }
  if (type.kind === "id" || type.kind === "enum") return '""';
  if (type.kind === "optional") return "undefined";
  // An array-typed field's zero value is the EMPTY ARRAY, not `undefined` —
  // otherwise a `state { selectedIds: string[] }` mounts as `undefined` and the
  // first `.map`/`.length` in the page body throws.  The store emitters already
  // special-cased this (`storeFieldInit`); page state fell through to
  // `undefined`, so the two paths disagreed for the same declared type.
  if (type.kind === "array") return "[]";
  return "undefined";
}

/** Chained parenthesised ternary — the `match { … }` lowering every
 *  JS-family target shares (depth-aware brace wrapping is the
 *  caller's job). */
export function renderJsMatch(
  arms: ReadonlyArray<{ predicate: string; value: string }>,
  elseArm: string | undefined,
): string {
  const terminal = elseArm ?? "null";
  let out = terminal;
  for (let i = arms.length - 1; i >= 0; i--) {
    const a = arms[i]!;
    out = `(${a.predicate}) ? (${a.value}) : ${out}`;
  }
  return out;
}

/** `navigate(route, { state })` call — shared by tsx (react-router)
 *  and svelte (the goto-aliased import); vue's router.push shape
 *  stays per-target. */
export function renderJsNavigate(
  routeTemplate: string,
  args: ReadonlyArray<{ name: string; value: string }>,
  stateExpr?: string,
  /** How the file spells the function (`WalkerTarget.navigator`). */
  navigate = "navigate",
): string {
  // Escape hatch: a non-object-literal second arg (the source's
  // `navigate(Page, someExpr)` shape) flows through pre-rendered.
  // Takes precedence over `args` — caller picks one path.
  if (stateExpr !== undefined) {
    return `${navigate}(${JSON.stringify(routeTemplate)}, { state: ${stateExpr} })`;
  }
  if (args.length === 0) {
    return `${navigate}(${JSON.stringify(routeTemplate)})`;
  }
  const state = args.map((a) => `${a.name}: ${a.value}`).join(", ");
  return `${navigate}(${JSON.stringify(routeTemplate)}, { state: { ${state} } })`;
}

/** Text escaping for the `{}`-significant JSX-family text position —
 *  identical for tsx / svelte / vue markup. */
export function escapeJsFamilyText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/\{/g, "&#123;")
    .replace(/\}/g, "&#125;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// Local naming helpers — verbatim behaviour with `util/naming.ts` for
// the inputs the walker produces; kept here so the helper module's
// output can never drift behind a naming-rule change without the
// byte-identity gates noticing.
export function lowerFirstName(s: string): string {
  return s.length === 0 ? s : s[0]!.toLowerCase() + s.slice(1);
}

export function upperFirstName(s: string): string {
  return s.length === 0 ? s : s[0]!.toUpperCase() + s.slice(1);
}

/** The exported store-hook name for a `store <Name>` (Stage 5).  Shared by
 *  the JS-family targets' store seam + the React store-module emitter so
 *  the use-site selector (`useCart((s) => s.lines)`) and the module's
 *  `export const useCart` agree.  `Cart` → `useCart`. */
export function storeHookName(storeName: string): string {
  return `use${upperFirstName(storeName)}`;
}

/** The hook a store module exports for an action that awaits (`useCartCheckout`). */
export function storeActionHookName(storeName: string, action: string): string {
  return `use${upperFirstName(storeName)}${upperFirstName(action)}`;
}

/** The `usedStores` entry of an action that awaits, which its host binds with
 *  that hook and not with a selector. */
export const storeAwaitingMember = (action: string): string => `${action}()`;

/** The action of such an entry; undefined for a member read off the store. */
export const storeAwaitingAction = (member: string): string | undefined =>
  member.endsWith("()") ? member.slice(0, -2) : undefined;

/** The local-variable name a JS-family page/component shell binds for a used
 *  store member (Stage 5).  Normally the bare member name (`lines`), so the
 *  body reads it directly and the output matches the approved shape — but when
 *  that name collides with a page-level binding (a `state` field, route param,
 *  or `derived`) the shell would emit a DUPLICATE declaration (`const lines =
 *  useState(...)` AND `const lines = useCart(...)`), invalid TS where the store
 *  read also shadows the page value.  In that case the store local is qualified
 *  with the store name (`cartLines`) to disambiguate.  The body use-site
 *  (walker-core) and the shell binding compute this with the SAME `reserved`
 *  set, so they always agree.  (Angular is exempt — its store reads are
 *  `this.cart.x()`-qualified and never bind a bare local.) */
export function storeMemberLocal(
  storeName: string,
  member: string,
  reserved: ReadonlySet<string>,
): string {
  return reserved.has(member) ? `${lowerFirstName(storeName)}${upperFirstName(member)}` : member;
}

/** True when `ident` appears as a whole-word token in `code`.  Used by
 *  the list-comprehension targets to decide whether to emit the
 *  synthesised index binding — an unused loop index trips
 *  `noUnusedFunctionParameters` (TSX) / framework lints.  `ident` is a
 *  generated identifier (`<item>Idx`), so the word-boundary test is
 *  safe without escaping. */
export function referencesIdent(code: string, ident: string): boolean {
  return new RegExp(`\\b${ident}\\b`).test(code);
}

/** Render a `match await` variant-match body — the shared JS-family shape the
 *  four JSX/markup targets (React / Vue / Svelte / Angular) all emit.  Only the
 *  awaited `mutate` expression differs per framework (e.g. Angular's `this.`
 *  prefix), so the caller passes it in; everything else — the error reification
 *  envelope and the discriminant `switch` — is identical.
 *
 *  Error reification: a returning op's error variant reaches the client as a
 *  thrown `ApiError` whose RFC-7807 ProblemDetails `type` is the error URI (the
 *  variant tag is clobbered), but its fields survive.  With ONE error variant we
 *  re-stamp its known tag; with N, we map the caught `type` URI back to the
 *  matching variant tag (a `uri === … ? tag : …` chain, falling back to the last
 *  tag) so every named error arm routes correctly. */
export function renderJsVariantMatch(spec: VariantMatchSpec, mutate: string): string {
  const resultType = spec.resultType ?? "{ type: string }";
  const errs = spec.errorVariants ?? [];
  const { apiError = "ApiError" } = spec;
  const lines: string[] = [];
  if (spec.okBody) {
    // Nothing is answered, so the outcome is whether the write was refused.
    if (!spec.elseBody) {
      return ["{", `  await ${mutate};`, ...spec.okBody.map((s) => `  ${s}`), "}"].join("\n");
    }
    return [
      "{",
      "  let refused = false;",
      "  try {",
      `    await ${mutate};`,
      "  } catch (e) {",
      `    if (!(e instanceof ${apiError})) throw e;`,
      "    refused = true;",
      "  }",
      "  if (refused) {",
      ...spec.elseBody.map((s) => `    ${s}`),
      "  } else {",
      ...spec.okBody.map((s) => `    ${s}`),
      "  }",
      "}",
    ].join("\n");
  }
  lines.push("{");
  if (errs.length > 0) {
    lines.push(`  let result: ${resultType};`);
    lines.push(`  try {`);
    lines.push(`    result = await ${mutate};`);
    lines.push(`  } catch (e) {`);
    lines.push(`    if (e instanceof ${apiError}) {`);
    if (errs.length === 1) {
      lines.push(
        `      result = { ...(e.body as Record<string, unknown>), type: ${JSON.stringify(errs[0]!.tag)} } as ${resultType};`,
      );
    } else {
      // Map the ProblemDetails `type` URI back to the matching variant tag.
      const chain =
        errs
          .slice(0, -1)
          .map((v) => `__t === ${JSON.stringify(v.uri)} ? ${JSON.stringify(v.tag)}`)
          .join(" : ") + ` : ${JSON.stringify(errs[errs.length - 1]!.tag)}`;
      lines.push(`      const __t = (e.body as Record<string, unknown>)?.type;`);
      lines.push(`      const __tag = ${chain};`);
      lines.push(
        `      result = { ...(e.body as Record<string, unknown>), type: __tag } as ${resultType};`,
      );
    }
    lines.push(`    } else {`);
    lines.push(`      throw e;`);
    lines.push(`    }`);
    lines.push(`  }`);
  } else {
    lines.push(`  const result = await ${mutate};`);
  }
  lines.push(`  switch (result.type) {`);
  for (const arm of spec.arms) {
    lines.push(`    case ${JSON.stringify(arm.tag)}: {`);
    if (arm.binding) lines.push(`      const ${arm.binding} = result;`);
    for (const s of arm.body) lines.push(`      ${s}`);
    lines.push(`      break;`);
    lines.push(`    }`);
  }
  if (spec.elseBody) {
    lines.push(`    default: {`);
    for (const s of spec.elseBody) lines.push(`      ${s}`);
    lines.push(`      break;`);
    lines.push(`    }`);
  }
  lines.push(`  }`);
  lines.push("}");
  return lines.join("\n");
}

/** The same statement on the live frontend, where an arm runs only for the
 *  failure it names.  `else` runs for every failure no arm names: a 500, a 401,
 *  a version conflict, a request that never reached the server.  Without `else`
 *  such a failure shows the message a refused button shows, and no arm runs. */
export function renderLiveVariantMatch(spec: VariantMatchSpec, mutate: string): string {
  const errs = spec.errorVariants ?? [];
  const {
    apiError = "ApiError",
    refusalToast = "showRefusalToast",
    earlierSave = "EarlierSave",
  } = spec;
  const unnamed = spec.elseBody ? [] : [`    ${refusalToast}(e);`];
  // An earlier press was saved, or may have been: that is no refusal of this one,
  // so no arm runs.  What follows the match runs, as after any unnamed failure.
  const noteEarlier = [
    `    earlier = e instanceof ${earlierSave};`,
    `    if (earlier) ${refusalToast}(e);`,
  ];
  const earlierFlag = spec.elseBody ? ["  let earlier = false;"] : [];
  if (spec.okBody) {
    return [
      "{",
      "  let done = false;",
      ...earlierFlag,
      "  try {",
      `    await ${mutate};`,
      "    done = true;",
      "  } catch (e) {",
      ...(spec.elseBody ? noteEarlier : unnamed),
      "  }",
      "  if (done) {",
      ...spec.okBody.map((s) => `    ${s}`),
      ...(spec.elseBody
        ? ["  } else if (!earlier) {", ...spec.elseBody.map((s) => `    ${s}`)]
        : []),
      "  }",
      "}",
    ].join("\n");
  }
  const resultType = spec.resultType ?? "{ type: string }";
  if (spec.answer)
    return renderPlainAnswer(
      spec,
      spec.answer,
      resultType,
      mutate,
      spec.elseBody ? noteEarlier : unnamed,
      earlierFlag,
    );
  const lines = [
    "{",
    `  let result: ${resultType} | undefined;`,
    ...earlierFlag,
    "  try {",
    `    result = await ${mutate};`,
  ];
  if (errs.length > 0) {
    lines.push(
      "  } catch (e) {",
      ...(spec.elseBody ? noteEarlier : []),
      `    const problem = (e instanceof ${apiError} ? e.body : undefined) as Record<string, unknown> | undefined;`,
    );
    errs.forEach((v, i) => {
      lines.push(
        `    ${i === 0 ? "" : "} else "}if (problem?.type === ${JSON.stringify(v.uri)}) {`,
        // `params` holds every field of the error, also one the problem's own
        // member of that name covers.
        `      result = { ...problem, ${v.hidesField ? "...(problem.params as object), " : ""}type: ${JSON.stringify(v.tag)} } as ${resultType};`,
      );
    });
    if (!spec.elseBody) lines.push("    } else {", `      ${refusalToast}(e);`);
    lines.push("    }");
  } else if (spec.elseBody) {
    lines.push("  } catch (e) {", ...noteEarlier);
  } else {
    lines.push("  } catch (e) {", ...unnamed);
  }
  lines.push("  }", "  switch (result?.type) {");
  for (const arm of spec.arms) {
    lines.push(`    case ${JSON.stringify(arm.tag)}: {`);
    if (arm.binding)
      lines.push(`      const ${arm.binding} = result${arm.carried ? ".value" : ""};`);
    lines.push(...arm.body.map((s) => `      ${s}`), "      break;", "    }");
  }
  if (spec.elseBody) {
    lines.push(
      "    default: {",
      "      if (!earlier) {",
      ...spec.elseBody.map((s) => `        ${s}`),
      "      }",
      "    }",
    );
  }
  lines.push("  }", "}");
  return lines.join("\n");
}

/** A write that answers one plain value: its arm runs with the value when the
 *  write succeeds. */
function renderPlainAnswer(
  spec: VariantMatchSpec,
  answer: { path: string; absent: boolean },
  resultType: string,
  mutate: string,
  unnamed: readonly string[],
  earlierFlag: readonly string[],
): string {
  const indent = (body: readonly string[], by: string): string[] => body.map((s) => `${by}${s}`);
  const value = spec.arms[0];
  const run = (by: string): string[] => [
    ...(value?.binding ? [`${by}const ${value.binding} = answer.value${answer.path};`] : []),
    ...indent(value?.body ?? spec.elseBody ?? [], by),
  ];
  return [
    "{",
    `  let answer: { value: ${resultType} } | undefined;`,
    ...earlierFlag,
    "  try {",
    `    answer = { value: await ${mutate} };`,
    "  } catch (e) {",
    ...unnamed,
    "  }",
    "  if (answer) {",
    ...(answer.absent
      ? [
          "    if (answer.value != null) {",
          ...run("      "),
          "    } else {",
          ...indent(spec.elseBody ?? [], "      "),
          "    }",
        ]
      : run("    ")),
    ...(spec.elseBody ? ["  } else if (!earlier) {", ...indent(spec.elseBody, "    ")] : []),
    "  }",
    "}",
  ].join("\n");
}

/** A `style: { … }` key as a CSS PROPERTY name, for the targets whose style
 *  attribute is a CSS string (Vue's static `style="…"`, Svelte's `style="…"` /
 *  `style={`…`}`) rather than an object literal.
 *
 *  The DSL accepts either spelling — `background-color` or `backgroundColor` —
 *  because the object-form targets camelCase on the way out and a camelCase key
 *  passes through unchanged there.  The string-form targets need the inverse,
 *  and did not do it: an authored `style: { letterSpacing: "-2px" }` emitted
 *  `style="letterSpacing: -2px"`, which is not a CSS property and is dropped by
 *  the browser (the Vue target's own comment claimed "kebab keys" while the code
 *  passed the key through raw).  A already-kebab key is returned unchanged, and
 *  a leading capital keeps its dash (`WebkitBackgroundClip` → `-webkit-...`),
 *  matching how the DOM's CSSOM maps the vendor-prefixed properties. */
export function cssPropName(key: string): string {
  if (!/[A-Z]/.test(key)) return key;
  return key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}
