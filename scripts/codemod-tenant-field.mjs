#!/usr/bin/env node
// Rewrites a model for the typed tenant field: the prelude's row field
// `tenantId` becomes `tenant`, and a text tenant ("acme") becomes a fixed
// registry id.
//
// Every `tenantId` identifier in a file is classified from the parsed, macro
// expanded model — never from the text around it:
//
//   rename  it names the field `is tenantOwned` provides (the field has no
//           source of its own, and the aggregate carries the capability);
//   keep    it names something the author declared (a `user { }` claim, an
//           own field, a parameter);
//   open    the model does not say.  Printed, never edited.
//
// A claim the tenancy reads keeps its name; its type moves from `string` to
// `<Registry> id` and its VALUE to a registry id.  Values come
// from `TENANT_IDS` alone: a text tenant missing from the table is reported,
// so two tenants can never collapse into one id.
//
// A registry row is added only where the model needs one (`rowsNeeded`): no
// foreign key ties a tenant id to a row, and a row nothing needs changes what
// the registry's own reads answer.
//
// Usage:  node scripts/codemod-tenant-field.mjs [options] <file>…
//   .ddd / .ddd.txt       the full rewrite (needs `npm run build`)
//   .ts / .tsx            the full rewrite of each model written as a plain
//                         template literal, then as .mjs
//   .json / .mjs          the value of `tenantId:` / `orgId:` keys; every
//                         other mention of a tenant is listed
//   .md, wire goldens     listed only
// Options:
//   --dry-run             write nothing
//   --verbose             print the verdict on every `tenantId`
//   --seed=always         a row for every tenant a tenancy model names
//   --no-retype-claim     leave the `user { }` claim's type as written
//
// Exit code 2 when something is left open.  Comments are never edited: their
// lines are listed.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { AstUtils, CstUtils } from "langium";
import ts from "typescript";
import { parseView } from "./rewrite/spellings.mjs";

const OUT = (p) => import(new URL(`../out/${p}`, import.meta.url).href);
const { loadDocuments } = await OUT("cli/project.js");
const { suffixType, typeOf } = await OUT("language/type-system.js");
const { typingFor } = await OUT("language/typing/shared.js");
const { CAPABILITIES_TAG } = await OUT("util/capability-tag.js");
const ast = await OUT("language/generated/ast.js");

const OLD = "tenantId";
const NEW = "tenant";

/** Text tenant → registry id.  Distinct keys have distinct ids. */
export const TENANT_IDS = {
  acme: "00000000-0000-4000-8000-0000000000a1",
  globex: "00000000-0000-4000-8000-0000000000b2",
  initech: "00000000-0000-4000-8000-0000000000c3",
  umbrella: "00000000-0000-4000-8000-0000000000d4",
  oscorp: "00000000-0000-4000-8000-0000000000e5",
  pym: "00000000-0000-4000-8000-0000000000f6",
  beta: "00000000-0000-4000-8000-000000000107",
  other: "00000000-0000-4000-8000-000000000118",
  root: "00000000-0000-4000-8000-000000000129",
  support: "00000000-0000-4000-8000-00000000013a",
  none: "00000000-0000-4000-8000-00000000014b",
  "org-a": "00000000-0000-4000-8000-00000000015c",
  "org-b": "00000000-0000-4000-8000-00000000016d",
  shared: "00000000-0000-4000-8000-00000000017e",
  "stranger-tenant": "00000000-0000-4000-8000-00000000018f",
  "t-1": "00000000-0000-4000-8000-000000000190",
  nobody: "00000000-0000-4000-8000-0000000001a1",
};

/** Tenants a test names precisely because no registry row is theirs. */
const NO_ROW = new Set(["none", "root", "support", "other", "nobody", "stranger-tenant"]);

const uuidLike = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------
// Which declaration does a name reach?
// ---------------------------------------------------------------------------

const isTenantOwned = (agg) => !!agg?.[CAPABILITIES_TAG]?.includes("tenantOwned");

/** "prelude" | "own" | undefined — what `tenantId` is on this aggregate. */
function fieldOn(agg) {
  if (!agg) return undefined;
  const p = agg.members.find((m) => ast.isProperty(m) && m.name === OLD);
  if (p?.$cstNode) return "own";
  return isTenantOwned(agg) ? "prelude" : p ? "own" : undefined;
}

const verdictFor = (agg, what) => {
  const f = fieldOn(agg);
  if (f === "prelude") return { v: "rename", why: `field of tenantOwned ${agg.name}` };
  if (f === "own") return { v: "keep", why: `own field of ${agg.name}` };
  return { v: "open", why: `${what}: ${agg ? `${agg.name} has no tenantId` : "no aggregate"}` };
};

const record = (ty) => {
  const t = ty?.kind === "optional" ? ty.inner : ty?.kind === "array" ? ty.element : ty;
  return t?.kind === "record" ? t.shape : undefined;
};

/** The aggregate a node stands in, or the one its criterion / retrieval /
 *  repository read ranges over. */
function hostAggregate(node) {
  const own = AstUtils.getContainerOfType(node, ast.isAggregate);
  if (own) return own;
  const of = AstUtils.getContainerOfType(node, (n) => ast.isCriterion(n) || ast.isRetrieval(n));
  const name = of?.target?.base?.target?.ref?.name ?? of?.target?.base?.target?.$refText;
  return name ? aggregateNamed(node, name) : undefined;
}

function aggregateNamed(node, name) {
  const root = AstUtils.findRootNode(node);
  const local = AstUtils.getContainerOfType(node, ast.isBoundedContext);
  const find = (n) =>
    n && [...AstUtils.streamAst(n)].find((a) => ast.isAggregate(a) && a.name === name);
  return find(local) ?? find(root);
}

function receiverTypeOf(suffix) {
  const chain = suffix.$container;
  const i = chain.suffixes.indexOf(suffix);
  return i === 0 ? typeOf(chain.head, undefined) : suffixType(chain.suffixes[i - 1]);
}

/** `Account.create(…)`, `Api.createAccount(…)`: the aggregate an argument list
 *  writes, read from the call's own words. */
function calledAggregate(arg) {
  const chain = AstUtils.getContainerOfType(arg, ast.isPostfixChain);
  const call = arg.$container;
  const verb = call?.member ?? "";
  const named = /^(?:create|update)([A-Z]\w*)$/.exec(verb)?.[1] ?? chain?.head?.name;
  return named ? aggregateNamed(arg, named) : undefined;
}

function classify(leaf) {
  const node = leaf.astNode;
  if (ast.isProperty(node)) {
    // `user { tenantId }`, a record's or an aggregate's own declaration.
    return { v: "keep", why: `declaration in ${node.$container.$type}` };
  }
  if (node.$type === "TestPrincipalClaim") return { v: "keep", why: "claim of `as { }`" };
  if (node.$type === "TenantSource" || node.$type === "UserField") {
    return { v: "keep", why: "the claim itself" };
  }
  if (ast.isMemberSuffix(node)) {
    const shape = record(receiverTypeOf(node));
    if (shape?.of === "principal") return { v: "keep", why: "claim of the principal" };
    if (shape?.of === "aggregate") return verdictFor(shape.ref, "member");
    if (shape) return { v: "keep", why: `field of a ${shape.of}` };
    const chain = node.$container;
    if (chain.head?.name === "currentUser" && chain.suffixes[0] === node) {
      return { v: "keep", why: "claim of the principal" };
    }
    return { v: "open", why: "member of an untyped receiver" };
  }
  if (ast.isNameRef(node)) {
    const b = typingFor(node).bindingAt(node, OLD);
    const origin = b?.origin;
    if (origin && ast.isProperty(origin)) {
      const agg = origin.$container;
      if (ast.isAggregate(agg)) return verdictFor(agg, "bare name");
      return { v: "keep", why: `field of ${agg.$type}` };
    }
    if (origin) return { v: "keep", why: `local ${origin.$type}` };
    return verdictFor(hostAggregate(node), "bare name");
  }
  if (node.$type === "Unique") return verdictFor(hostAggregate(node), "unique");
  if (node.$type === "IndexSpec") {
    return verdictFor(aggregateNamed(node, node.entity), "index");
  }
  if (node.$type === "SortItem" || node.$type === "LooseSortPath") {
    return verdictFor(hostAggregate(node), "sort");
  }
  if (node.$type === "ObjectFieldInit") {
    const lit = node.$container;
    if (lit.$container?.$type === "SeedRow") {
      return verdictFor(lit.$container.aggregate?.ref, "seed row");
    }
    const shape = record(typeOf(lit.$container?.$type === "PostfixChain" ? lit.$container : lit));
    if (shape?.of === "aggregate") return verdictFor(shape.ref, "record literal");
    if (shape) return { v: "keep", why: `field of a ${shape.of}` };
    return { v: "open", why: `record literal in ${lit.$container?.$type}` };
  }
  if (node.$type === "ClaimEntry") {
    return { v: "keep", why: "auth claims map" };
  }
  if (ast.isCallArg(node) || node.$type === "MemberCallArg") {
    const agg = calledAggregate(node);
    return agg ? verdictFor(agg, "argument") : { v: "open", why: "argument of an unnamed call" };
  }
  return { v: "open", why: node.$type };
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

/** Is this expression a tenant: the claim, `currentTenant`, or either field? */
function readsTenant(e, claims) {
  if (!e?.$cstNode) return false;
  const text = e.$cstNode.text.trim();
  if (text === "currentTenant") return true;
  const names = [OLD, ...claims];
  return names.some((n) => text === n || text.endsWith(`.${n}`));
}

/** The two sides of every `==` / `!=` the author wrote.  A chain is flat, so
 *  only the neighbours of the operator are compared. */
function comparisons(root) {
  const out = [];
  for (const n of AstUtils.streamAst(root)) {
    if (!n.$cstNode || !ast.isBinaryChain(n)) continue;
    const parts = [n.head, ...n.rest];
    n.ops.forEach((op, i) => {
      if (op === "==" || op === "!=") out.push([parts[i], parts[i + 1]]);
    });
  }
  return out;
}

/** The string literals of the document that stand for a tenant. */
function tenantLiterals(root, claims) {
  const hits = new Set();
  const lit = (e) => {
    if (e?.$type === "StringLit") hits.add(e);
    else if (e?.$type === "PostfixChain" && e.suffixes.length === 0) lit(e.head);
  };
  const keys = new Set([OLD, ...claims]);
  // A field the model compares with a tenant (a share's `grantee`) holds one.
  for (const [l, r] of comparisons(root)) {
    for (const [side, other] of [
      [l, r],
      [r, l],
    ]) {
      const last = side.$type === "PostfixChain" ? side.suffixes.at(-1)?.member : undefined;
      if (last && readsTenant(other, claims)) keys.add(last);
    }
  }
  for (const [l, r] of comparisons(root)) {
    if (readsTenant(l, claims) || readsTenant(r, claims)) {
      lit(l);
      lit(r);
    }
  }
  const named = (e) => {
    const last = e?.$type === "PostfixChain" ? e.suffixes.at(-1)?.member : undefined;
    return !!last && keys.has(last);
  };
  for (const n of AstUtils.streamAst(root)) {
    if (!n.$cstNode) continue;
    if (n.$type === "TestPrincipalClaim" && keys.has(n.name)) lit(n.value);
    else if (n.$type === "ObjectFieldInit" && keys.has(n.name)) lit(n.value);
    else if (n.$type === "CallArg" && keys.has(n.name)) lit(n.value);
    else if (n.$type === "MemberCallArg" && keys.has(n.name)) lit(n.value);
    else if (ast.isExpectStmt(n) && ast.isPostfixChain(n.expr)) {
      // `expect(<tenant>).toBe("acme")`
      const actual = n.expr.head?.$type === "ParenExpr" ? n.expr.head.inner : undefined;
      const matcher = n.expr.suffixes.at(-1);
      if (actual && (readsTenant(actual, claims) || named(actual))) {
        for (const a of matcher?.args ?? []) lit(a.value ?? a);
      }
    }
  }
  return hits;
}

// ---------------------------------------------------------------------------
// Seeded registry rows
// ---------------------------------------------------------------------------

const capital = (s) => s[0].toUpperCase() + s.slice(1);

/** A literal for a required registry field, or undefined when only an author
 *  can pick one. */
function filler(prop, tenant) {
  const t = prop.type;
  if (t.array) return "[]";
  switch (t.base?.$type === "PrimitiveType" ? t.base.name : undefined) {
    case "string":
      return JSON.stringify(capital(tenant));
    case "int":
    case "long":
      return "0";
    case "bool":
      return "false";
    default:
      return undefined;
  }
}

const registryOf = (root) =>
  [...AstUtils.streamAst(root)].find((n) => n.$type === "TenancyBlock")?.registry?.ref;

/** Does running this model depend on a tenant having a registry row?  A
 *  `with currentTenant = …` block refuses a tenant with none, and a registry
 *  tree (`organizationContext`) walks the rows.  A test that reads the
 *  registry and expects a row seeds it already: no text tenant ever matched a
 *  row's id. */
function rowsNeeded(nodes) {
  return nodes.some(
    (n) =>
      (n.$cstNode && n.$type === "WithStmt" && n.provider === "currentTenant") ||
      (ast.isNameRef(n) && n.name === "organizationContext"),
  );
}

/** The edit that seeds one registry row per used tenant the model has none for. */
function seedEdit(root, text, tenants, notes) {
  const registry = registryOf(root);
  if (!registry) return [];
  const ctx = AstUtils.getContainerOfType(registry, ast.isBoundedContext);
  const rows = [...AstUtils.streamAst(root)].filter(
    (n) => n.$type === "SeedRow" && n.aggregate?.ref === registry,
  );
  const seededIds = rows.map((r) => r.value.$cstNode?.text ?? "").join("\n");
  const missing = tenants.filter((t) => !NO_ROW.has(t) && !seededIds.includes(TENANT_IDS[t]));
  if (missing.length === 0) return [];
  const required = registry.members.filter(
    (m) => ast.isProperty(m) && m.$cstNode && !m.type.optional && !m.default,
  );
  const lines = missing.map((t) => {
    const fields = [`id: ${JSON.stringify(TENANT_IDS[t])}`];
    for (const p of required) {
      const v = filler(p, t);
      if (v === undefined) notes.push(`seed: no literal for ${registry.name}.${p.name}`);
      else fields.push(`${p.name}: ${v}`);
    }
    const label = rows.some((r) => r.label === t) ? "" : ` ${t}`;
    return `${registry.name}${label} { ${fields.join(", ")} }`;
  });
  // Append to the context's existing raw `seed default`, else open one right
  // after the registry aggregate.
  const block = ctx.members.find(
    (m) => m.$type === "Seed" && m.raw && m.dataset === "default" && m.$cstNode,
  );
  const indentAt = (offset) => /[ \t]*$/.exec(text.slice(0, offset))[0];
  if (block) {
    const close = block.$cstNode.end - 1;
    const pad = `${indentAt(block.$cstNode.offset)}  `;
    const at = close - indentAt(close).length;
    return [{ start: at, end: at, text: lines.map((l) => `${pad}${l}\n`).join("") }];
  }
  const pad = indentAt(registry.$cstNode.offset);
  const at = registry.$cstNode.end;
  const body = lines.map((l) => `${pad}  ${l}\n`).join("");
  return [{ start: at, end: at, text: `\n\n${pad}seed default raw {\n${body}${pad}}` }];
}

/** The claim the tenancy reads moves from `string` to `<Registry> id`, and a
 *  comparison of it with `""` goes with it. */
function retypeClaim(all, doc, claims, at, notes) {
  const nodes = all.flatMap((d) => [...AstUtils.streamAst(d.parseResult.value)]);
  const registries = new Set(
    nodes.filter((n) => n.$type === "TenancyBlock").map((n) => n.registry?.$refText),
  );
  const fields = nodes.filter((n) => n.$type === "UserField" && claims.has(n.name));
  if (registries.size === 0 || fields.length === 0) return [];
  if (registries.size > 1) {
    notes.push(`claim: ${[...registries].join(" and ")} share one claim, so its type is by hand`);
    return [];
  }
  const [registry] = registries;
  const root = doc.parseResult.value;
  const edits = [];
  for (const f of fields) {
    const t = f.type.$cstNode;
    if (AstUtils.findRootNode(f) !== root) continue;
    const written = t.text.replace(/\s/g, "");
    const to = `${registry} id${written.endsWith("?") ? "?" : ""}`;
    if (written === "string" || written === "string?") {
      edits.push({ start: t.offset, end: t.end, text: to });
    } else if (t.text !== to) {
      notes.push(`claim: \`${f.name}: ${t.text}\` is not a string; its type is by hand`);
    }
  }
  const optional = new Map(fields.map((f) => [f.name, f.type.optional]));
  const claimOf = (e) => {
    if (e.$type !== "PostfixChain" || e.head?.name !== "currentUser") return undefined;
    const m = e.suffixes.length === 1 ? e.suffixes[0].member : undefined;
    return claims.has(m) ? m : undefined;
  };
  for (const [l, r] of comparisons(root)) {
    for (const [side, other] of [
      [l, r],
      [r, l],
    ]) {
      const claim = claimOf(side);
      if (!claim && side.$cstNode?.text.trim() !== "currentTenant") continue;
      const line = at((other.$cstNode ?? side.$cstNode).offset);
      const literal = other.$type === "PostfixChain" && !other.suffixes.length ? other.head : other;
      if (literal.$type === "StringLit") {
        if (literal.value !== "") continue;
        if (claim && optional.get(claim)) {
          const c = literal.$cstNode;
          edits.push({ start: c.offset, end: c.end, text: "null" });
        } else notes.push(`${line}: claim: a required tenant compared with "" (drop by hand)`);
      } else if (!claimOf(other)) {
        const ty = typeOf(other, undefined);
        const inner = ty?.kind === "optional" ? ty.inner : ty;
        if (inner?.kind === "primitive" && inner.name === "string") {
          notes.push(`${line}: claim: compared with the string \`${other.$cstNode.text.trim()}\``);
        }
      }
    }
  }
  return edits;
}

// ---------------------------------------------------------------------------
// One .ddd file
// ---------------------------------------------------------------------------

async function rewriteModel(file) {
  const text = fs.readFileSync(file, "utf8");
  // A corpus fixture is a template: parse it with a platform of the same
  // length.  Another step's rename is mapped back through `back`.
  const { view, back } = parseView(text);
  const parsed = view.replaceAll("__PLATFORM__", "node        ");
  const { all } = await loadDocuments(file, { file, text: parsed });
  const doc = all.find((d) => path.resolve(d.uri.fsPath) === path.resolve(file));
  const root = doc.parseResult.value;
  const notes = [];
  const edits = [];
  const verdicts = [];
  if (doc.parseResult.parserErrors.length) notes.push("parse errors: review by hand");

  const claims = new Set();
  for (const d of all) {
    for (const n of AstUtils.streamAst(d.parseResult.value)) {
      if (n.$type === "TenantSource" && n.claim) claims.add(n.claim.$refText);
    }
  }
  // With a header or path source no claim carries the tenant.
  const sourced = claims.size > 0;
  if (!sourced) claims.add(OLD);

  const at = (offset) => doc.textDocument.positionAt(offset).line + 1;
  const literals = tenantLiterals(root, claims);
  const used = new Set();
  const anyPrelude = all.some((d) =>
    [...AstUtils.streamAst(d.parseResult.value)].some(
      (n) => ast.isAggregate(n) && fieldOn(n) === "prelude",
    ),
  );
  for (const leaf of CstUtils.flattenCst(root.$cstNode)) {
    if (leaf.hidden) continue;
    if (leaf.text === OLD) {
      // A model where nothing is tenantOwned has no prelude field to rename.
      const r = anyPrelude ? classify(leaf) : { v: "keep", why: "no tenantOwned aggregate" };
      verdicts.push({ line: at(leaf.offset), ...r });
      if (r.v === "rename") edits.push({ start: leaf.offset, end: leaf.end, text: NEW });
      if (r.v === "open") notes.push(`${at(leaf.offset)}: open — ${r.why}`);
    }
  }
  for (const node of literals) {
    const value = node.value;
    if (value === "" || uuidLike.test(value)) continue;
    const id = TENANT_IDS[value];
    if (!id) {
      notes.push(`${at(node.$cstNode.offset)}: text tenant ${JSON.stringify(value)} has no id`);
      continue;
    }
    used.add(value);
    edits.push({ start: node.$cstNode.offset, end: node.$cstNode.end, text: JSON.stringify(id) });
  }
  // The same text elsewhere is printed: it may be a tenant reached a way this
  // script does not follow, or an unrelated word.
  for (const n of AstUtils.streamAst(root)) {
    if (n.$type === "StringLit" && n.$cstNode && TENANT_IDS[n.value] && !literals.has(n)) {
      notes.push(
        `${at(n.$cstNode.offset)}: ${JSON.stringify(n.value)} kept — not a tenant position`,
      );
    }
  }
  const nodes = [...AstUtils.streamAst(root)];
  const registry = registryOf(root);
  if (registry && (options.seed === "always" || rowsNeeded(nodes))) {
    const seedsTenants = nodes.some((n) => n.$type === "SeedRow" && n.aggregate?.ref === registry);
    // A test with no `as { }` clause runs on the shared runner's claims.
    const runsAsRunner =
      nodes.some((n) => n.$type === "TestE2E") && !nodes.some((n) => n.$type === "TestPrincipal");
    if (runsAsRunner && !seedsTenants) used.add("acme");
    for (const t of used) {
      if (NO_ROW.has(t))
        notes.push(`seed: needs rows and names ${JSON.stringify(t)}, which gets none`);
    }
    const rows = seedEdit(root, parsed, [...used].sort(), notes);
    if (rows.length) notes.push("row added to the registry's seed");
    edits.push(...rows);
  }
  if (options.retypeClaim && sourced) {
    edits.push(...retypeClaim(all, doc, claims, at, notes));
  }

  // A `tenant` the author already declares on a tenant-owned aggregate would
  // collide with the renamed field.
  for (const n of AstUtils.streamAst(root)) {
    if (ast.isAggregate(n) && isTenantOwned(n)) {
      if (n.members.some((m) => m.$cstNode && m.name === NEW)) {
        notes.push(`collision: ${n.name} already declares \`${NEW}\``);
      }
    }
  }
  // Comments are prose: list them for a person.
  for (const leaf of CstUtils.flattenCst(root.$cstNode)) {
    if (leaf.hidden && leaf.text.includes(OLD)) notes.push(`${at(leaf.offset)}: comment (hand)`);
  }
  const broken = doc.parseResult.parserErrors.length > 0;
  const own = edits.map((e) => ({ ...e, start: back(e.start), end: back(e.end) }));
  return { text, out: apply(text, own), notes, verdicts, broken };
}

const apply = (text, edits) =>
  [...edits]
    .sort((a, b) => b.start - a.start || b.end - a.end)
    .reduce((s, e) => s.slice(0, e.start) + e.text + s.slice(e.end), text);

// ---------------------------------------------------------------------------
// Runner claims and seed bodies (.json / .mjs / .ts), and lists (.md, goldens)
// ---------------------------------------------------------------------------

/** Words that mean a tenant wherever they stand, and words that do only beside
 *  one of the tenant spellings. */
const PROPER = /\b(acme|globex|initech|umbrella|oscorp|pym)\b/g;
const COMMON = /(["'`])(beta|other|root|support|none)\1/g;

const listOnly = (file) => file.endsWith(".md") || /wire-golden|system\/frozen-output/.test(file);

/** Every line a person has to look at: a tenant name, or the old spelling. */
function handList(text) {
  const notes = [];
  text.split("\n").forEach((line, i) => {
    const names = [...line.matchAll(PROPER)].map((m) => m[1]);
    if (/tenant|orgId/i.test(line)) names.push(...[...line.matchAll(COMMON)].map((m) => m[2]));
    const old = /\btenantId\b/.test(line);
    if (names.length === 0 && !old) return;
    const what = [...new Set(names)].concat(old ? [OLD] : []);
    notes.push(`${i + 1}: hand ${what.join(" ")}`);
  });
  return notes;
}

/** A test writes a model as a template literal.  Each is rewritten as a file
 *  of its own, with every `${…}` held aside as a name; one with escapes, or that
 *  does not parse that way, is listed. */
async function rewriteInline(file, notes) {
  const text = fs.readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found = [];
  const listNested = (n) => {
    if (
      (ts.isStringLiteralLike(n) || ts.isTemplateExpression(n)) &&
      TENANT_MODEL.test(n.getText())
    ) {
      const line = source.getLineAndCharacterOfPosition(n.getStart()).line + 1;
      notes.push(`${line}: hand model text inside \${…}`);
      return;
    }
    ts.forEachChild(n, listNested);
  };
  const visit = (n) => {
    if (ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n)) {
      const body = text.slice(n.getStart() + 1, n.end - 1);
      if (/\b(system|context)\s+\w/.test(body) && TENANT_MODEL.test(body)) found.push({ n, body });
      // A literal inside `${…}` overlaps the edit of the one around it.
      for (const span of n.templateSpans ?? []) listNested(span.expression);
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(source);
  const edits = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tenant-codemod-"));
  for (const [i, { n, body }] of found.entries()) {
    const start = n.getStart() + 1;
    const line = source.getLineAndCharacterOfPosition(start).line;
    const held = [];
    let plain = body;
    if (ts.isTemplateExpression(n)) {
      for (const span of [...n.templateSpans].reverse()) {
        // `${` sits two characters before the expression, `}` opens the tail.
        const from = text.lastIndexOf("${", span.expression.getStart()) - start;
        const to = span.literal.getStart() + 1 - start;
        // Every stand-in carries its own comment, so it restores only itself.
        // A whole line of members, or a tail glued to a name, is the comment
        // alone; a port is a number, a platform `node`, anything else a name.
        const i = held.length;
        const before = plain.slice(0, from);
        const alone = /(^|\n)[ \t]*$/.test(before) && /^[ \t]*(\n|$)/.test(plain.slice(to));
        const glued = /\w$/.test(before);
        const word = /\bport:\s*$/.test(before)
          ? `${64000 + i}`
          : /\bplatform:\s*$/.test(before)
            ? "node"
            : `__S${i}__`;
        const name = `${alone || glued ? "" : word}/*__S${i}__*/`;
        held.push([name, body.slice(from, to)]);
        plain = plain.slice(0, from) + name + plain.slice(to);
      }
    }
    if (plain.includes("\\")) {
      notes.push(`${line + 1}: hand model with escapes`);
      continue;
    }
    const model = path.join(dir, `${i}.ddd`);
    fs.writeFileSync(model, plain);
    const r = await rewriteModel(model);
    if (r.broken) {
      notes.push(`${line + 1}: hand model that does not parse alone`);
      continue;
    }
    for (const note of r.notes) {
      notes.push(note.replace(/^(\d+):/, (_, at) => `${line + Number(at)}:`));
    }
    if (r.out === plain) continue;
    // An edit that lands on a stand-in would drop its `${…}`.
    if (!held.every(([name]) => r.out.split(name).length === 2)) {
      notes.push(`${line + 1}: hand model whose \${…} an edit would drop`);
      continue;
    }
    const out = held.reduce((s, [name, was]) => s.replace(name, () => was), r.out);
    edits.push({ start, end: n.end - 1, text: out });
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return apply(text, edits);
}

const TENANT_MODEL = /tenantId|tenancy|tenantOwned|orgId/;

/** A model committed as `.ddd.txt` is parsed from a `.ddd` copy. */
async function rewriteCopy(file) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tenant-codemod-"));
  const copy = path.join(dir, "model.ddd");
  fs.copyFileSync(file, copy);
  try {
    return await rewriteModel(copy);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function rewriteClaimValues(file) {
  const original = fs.readFileSync(file, "utf8");
  const notes = [];
  const inline = /\.tsx?$/.test(file) && !listOnly(file);
  const text = inline ? await rewriteInline(file, notes) : original;
  const out = listOnly(file)
    ? text
    : text.replace(
        /((?:"(?:tenantId|orgId)"|\b(?:tenantId|orgId))\s*:\s*)(["'])([^"'\n]*)\2/g,
        (all, key, quote, value) => {
          if (value === "" || uuidLike.test(value)) return all;
          const id = TENANT_IDS[value];
          if (!id) {
            notes.push(`text tenant ${JSON.stringify(value)} has no id`);
            return all;
          }
          return `${key}${quote}${id}${quote}`;
        },
      );
  notes.push(...handList(out));
  return { text: original, out, notes, verdicts: [] };
}

// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const verbose = args.includes("--verbose");
const options = {
  seed: args.includes("--seed=always") ? "always" : "needed",
  retypeClaim: !args.includes("--no-retype-claim"),
};
let open = false;
for (const file of args.filter((a) => !a.startsWith("--"))) {
  const r = file.endsWith(".ddd")
    ? await rewriteModel(file)
    : file.endsWith(".ddd.txt")
      ? await rewriteCopy(file)
      : await rewriteClaimValues(file);
  const changed = r.out !== r.text;
  console.log(`${changed ? "write" : "same "} ${file}`);
  if (verbose) for (const v of r.verdicts) console.log(`    ${v.line}: ${v.v} — ${v.why}`);
  for (const n of r.notes) console.log(`    ${n}`);
  if (r.notes.some((n) => !/comment|kept|: hand |^row added/.test(n))) open = true;
  if (changed && !dryRun) fs.writeFileSync(file, r.out);
}
process.exitCode = open ? 2 : 0;
