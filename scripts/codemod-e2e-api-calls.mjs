// Rewrites `test e2e` bodies to call an api by its own name (#7739):
//
//   let o = api.orders.create({ code: "A-1", qty: 1 })
//   api.orders.ship(o, { carrier: "DHL" })
//   expect(api.orders.getById(o).status).toBe("Shipped")
// becomes
//   let o = SalesApi.createOrder(code: "A-1", qty: 1)
//   SalesApi.shipOrder(id: o.id, carrier: "DHL")
//   expect(SalesApi.getOrderById(id: o.id).status).toBe(Shipped)
//
// Each old call names a request (method and path).  The rewrite finds the route
// of an api the tested deployable serves that answers the same request, and names
// it by its operation.  A call no route answers is left as it stands and listed.
// A second pass reads the rows of a list the api answers a page at a time:
// `running.length` → `running.items.length`.  A third writes each enum value by its
// name, where a call sends one and where an assertion or a comparison reads one.
//
//   npx tsc -b && node scripts/codemod-e2e-api-calls.mjs            every tracked model
//   … <file>...   these files     … --check   list, change nothing, exit 1 on any
//
// A file that holds models inside other text (tests, docs) is handled by the
// caller: `rewriteModel(source)` takes one model and returns the new text.
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AstUtils, URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { enrichLoomModel } from "../out/ir/enrich/enrichments.js";
import { lowerModel } from "../out/ir/lower/lower.js";
import { e2eOperations } from "../out/ir/plan/e2e-calls.js";
import { routedParamBindings } from "../out/ir/util/routed-handler.js";
import { commandCreateResult, workflowRunPath } from "../out/ir/util/workflow-command-route.js";
import { createDddServices } from "../out/language/ddd-module.js";
import { envForNode, typeOf } from "../out/language/type-system.js";
import { lowerFirst, plural, snake } from "../out/util/naming.js";
import { routeSegmentFor } from "../out/util/storage-names.js";

const services = createDddServices(NodeFileSystem);
let serial = 0;

const same = (name, slug) => name === slug || lowerFirst(name) === slug || snake(name) === slug;
const slot = (method, path) => `${method} ${path.replace(/\{\w+\}/g, "{}")}`;

/** The request an old call named, as `[method, path]` candidates, with its
 *  arguments by role. */
function legacyRequest(slug, verb, contexts, args) {
  const isAll = verb === "all" && args.length === 0;
  const proj = contexts.flatMap((c) => c.projections).find((p) => same(p.name, slug));
  if (proj && (verb === "byKey" || verb === "list")) {
    const base = `/projections/${snake(proj.name)}`;
    return verb === "byKey"
      ? { request: ["GET", `${base}/{key}`], roles: ["path"] }
      : { request: ["GET", base], roles: proj.params.map((p) => ({ name: p.name, type: p.type })) };
  }
  const agg = contexts
    .flatMap((c) => c.aggregates)
    .find(
      (a) =>
        lowerFirst(a.name) === slug ||
        routeSegmentFor(a.name) === slug ||
        lowerFirst(plural(a.name)) === slug,
    );
  if (agg) {
    const base = `/${routeSegmentFor(agg.name)}`;
    const op = agg.operations.find((o) => o.visibility === "public" && o.name === verb);
    if (verb === "create") return { request: ["POST", base], roles: ["body"], agg };
    if (verb === "getById") return { request: ["GET", `${base}/{id}`], roles: ["path"], agg };
    if (verb === "destroy")
      return { request: ["DELETE", `${base}/{id}`], roles: ["path", "options"] };
    if (verb === "history" && !op)
      return { request: ["GET", `${base}/{id}/history`], roles: ["path", "body"] };
    if (op && !isAll)
      return {
        request: ["POST", `${base}/{id}/${snake(verb)}`],
        roles: ["path", "body", "options"],
      };
    if (verb === "all") return { request: ["GET", base], roles: ["body"] };
    const find = contexts
      .flatMap((c) => c.repositories)
      .find((r) => r.aggregateName === agg.name)
      ?.finds.find((f) => f.name === verb);
    if (find) return { request: ["GET", `${base}/${snake(verb)}`], roles: ["body"] };
  }
  const wf = !agg && contexts.flatMap((c) => c.workflows).find((w) => same(w.name, slug));
  if (wf) {
    const base = `/workflows/${snake(wf.name)}/instances`;
    if (verb === "run")
      return { request: ["POST", workflowRunPath(wf)], roles: ["body", "options"], wf };
    if (verb === "instances") return { request: ["GET", base], roles: ["body"] };
    if (verb === "instance") return { request: ["GET", `${base}/{key}`], roles: ["path"] };
  }
  return undefined;
}

/** The operations `server` answers, each with its slot, the handler it reaches
 *  and the arguments the old positional call bound. */
function operationsOf(server, sys, contexts) {
  return e2eOperations(server, sys.apis, contexts).map((o) => ({
    api: o.api,
    id: o.id,
    context: o.context.name,
    handler: o.routed?.handler.name,
    slot: slot(o.method, o.path.replace(/^\/api/, "")),
    params: o.params,
    bindings: o.routed
      ? routedParamBindings(o.routed.route, o.routed.handler, o.context)
      : o.params.map((param) => ({ param })),
  }));
}

async function load(source) {
  const uri = URI.parse(`file:///codemod-${serial++}.ddd`);
  const doc = services.shared.workspace.LangiumDocumentFactory.fromString(source, uri);
  services.shared.workspace.LangiumDocuments.addDocument(doc);
  await services.shared.workspace.DocumentBuilder.build([doc], { validation: false });
  return { doc, drop: () => services.shared.workspace.DocumentBuilder.update([], [uri]) };
}

/** `{ text, missed }`: the rewritten model, and the old calls no route answers. */
export async function rewriteModel(source) {
  const { text, missed } = await rewriteCalls(source);
  return { text: await nameEnumValues(await readPageItems(text)), missed };
}

async function rewriteCalls(source) {
  const missed = [];
  if (!/\bapi\.\w+\.\w+/.test(source) || !/\btest\s+e2e\b/.test(source))
    return { text: source, missed };
  const platformed = source.replaceAll("__PLATFORM__", "node        ");
  const { doc, drop } = await load(platformed);
  try {
    if (doc.parseResult.parserErrors.length > 0)
      return {
        text: source,
        missed: [{ call: "(does not parse)", why: doc.parseResult.parserErrors[0].message }],
      };
    const loom = enrichLoomModel(lowerModel(doc.parseResult.value));
    const edits = [];
    for (const block of AstUtils.streamAllContents(doc.parseResult.value).filter(
      (n) => n.$type === "TestE2E",
    ))
      rewriteBlock(block, loom, edits, missed);
    edits.sort((a, b) => b.at - a.at || b.end - a.end);
    let text = source;
    for (const e of edits) text = text.slice(0, e.at) + e.text + text.slice(e.end);
    return { text, missed };
  } finally {
    await drop();
  }
}

const PAGE_FIELDS = new Set(["items", "page", "pageSize", "total", "totalPages"]);

/** Every read of a page's rows as if the page were the list, through `.items`. */
async function readPageItems(source) {
  if (!/\btest\s+e2e\b/.test(source)) return source;
  const { doc, drop } = await load(source.replaceAll("__PLATFORM__", "node        "));
  try {
    if (doc.parseResult.parserErrors.length > 0) return source;
    const paging = pagedOperations(doc.parseResult.value);
    const at = [];
    for (const block of AstUtils.streamAllContents(doc.parseResult.value)) {
      if (block.$type !== "TestE2E") continue;
      const paged = new Set();
      for (const s of block.body) {
        for (const n of AstUtils.streamAllContents(s)) {
          if (n.$type !== "PostfixChain" || n.head?.$type !== "NameRef") continue;
          const held = paged.has(n.head.name);
          const read = n.suffixes[held ? 0 : 1];
          if (!read || PAGE_FIELDS.has(read.member) || read.member === undefined) continue;
          // `<Api>.<operation>(…)`, read on the spot.
          if (!held && !paging.has(`${n.head.name}.${n.suffixes[0].member}`)) continue;
          at.push(held ? n.head.$cstNode.end : n.suffixes[0].$cstNode.end);
        }
        if (s.$type === "LetStmt") {
          const t = typeOf(s.expr, envForNode(s.expr));
          if (t.kind === "generic" && t.ctor === "paged") paged.add(s.name);
        }
      }
    }
    let text = source;
    for (const i of at.sort((a, b) => b - a)) text = `${text.slice(0, i)}.items${text.slice(i)}`;
    return text;
  } finally {
    await drop();
  }
}

/** The operations of the model that answer a page, as `<Api>.<operation>`. */
function pagedOperations(root) {
  const loom = enrichLoomModel(lowerModel(root));
  return new Set(
    loom.systems.flatMap((sys) => {
      const contexts = sys.subdomains.flatMap((m) => m.contexts);
      return sys.deployables
        .flatMap((d) => e2eOperations(d, sys.apis, contexts))
        .filter((o) => o.answer.type?.kind === "genericInstance" && o.answer.type.ctor === "paged")
        .map((o) => `${o.api}.${o.id}`);
    }),
  );
}

/** Every string of a `test e2e` block over an api that stands for an enum value,
 *  written as the value's name. */
async function nameEnumValues(source) {
  if (!/\btest\s+e2e\b/.test(source)) return source;
  const { doc, drop } = await load(source.replaceAll("__PLATFORM__", "node        "));
  try {
    if (doc.parseResult.parserErrors.length > 0) return source;
    const root = doc.parseResult.value;
    const loom = enrichLoomModel(lowerModel(root));
    const edits = [];
    for (const block of AstUtils.streamAllContents(root).filter((n) => n.$type === "TestE2E"))
      nameBlockValues(block, loom, edits);
    let text = source;
    for (const e of edits.sort((a, b) => b.at - a.at))
      text = text.slice(0, e.at) + e.text + text.slice(e.end);
    return text;
  } finally {
    await drop();
  }
}

function nameBlockValues(block, loom, edits) {
  // A block against a ui reads rendered text.
  if (/\bui\s*\./.test(block.$cstNode.text)) return;
  const name = block.deployable.$refText;
  const sys = loom.systems.find((s) => s.deployables.some((d) => d.name === name));
  const server = sys?.deployables.find((d) => d.name === name);
  if (!server) return;
  const contexts = sys.subdomains
    .flatMap((m) => m.contexts)
    .filter((c) => (server.contextNames ?? []).includes(c.name));
  const operations = e2eOperations(server, sys.apis, contexts);
  const lets = new Set(block.body.filter((s) => s.$type === "LetStmt").map((s) => s.name));
  const seen = new Set();

  const put = (e, members) => {
    if (e?.$type !== "StringLit" || seen.has(e) || !members?.includes(e.value)) return;
    if (lets.has(e.value)) {
      console.log(`a 'let' hides the enum value '${e.value}' in "${block.name}": rename the 'let'`);
      return;
    }
    seen.add(e);
    edits.push({ at: e.$cstNode.offset, end: e.$cstNode.end, text: e.value });
  };
  const send = (e, type) => {
    if (type?.kind === "optional") send(e, type.inner);
    else if (type?.kind === "array" && e.$type === "ListLit")
      for (const x of e.elements) send(x, type.element);
    else if (type?.kind === "valueobject" && e.$type === "ObjectLit") {
      const vo = contexts.flatMap((c) => c.valueObjects).find((v) => v.name === type.name);
      for (const f of e.fields) send(f.value, vo?.fields.find((x) => x.name === f.name)?.type);
    } else if (type?.kind === "enum")
      put(e, contexts.flatMap((c) => c.enums).find((x) => x.name === type.name)?.values);
  };
  const members = (e, element) => {
    let t = typeOf(e, envForNode(e));
    if (t.kind === "optional") t = t.inner;
    if (element && t.kind === "array") t = t.element;
    if (t.kind === "optional") t = t.inner;
    return t.kind === "enum" ? t.ref.values.map((v) => v.name) : undefined;
  };
  const call = (api, id, args) => {
    const op = operations.find((o) => o.api === api && o.id === id);
    for (const a of args) send(a.value, op?.params.find((p) => p.name === a.name)?.type);
  };

  for (const n of AstUtils.streamAllContents(block)) {
    if (n.$type === "LValue" && n.call && n.tail.length === 1) call(n.head, n.tail[0], n.args);
    if (n.$type === "PostfixChain" && n.head?.$type === "NameRef" && n.suffixes[0]?.call)
      call(n.head.name, n.suffixes[0].member, n.suffixes[0].args);
    if (n.$type === "BinaryChain" && (n.ops[0] === "==" || n.ops[0] === "!=")) {
      const [left, right] = [n.head, n.rest[0]];
      if (right.$type === "StringLit") put(right, members(left));
      if (left.$type === "StringLit") put(left, members(right));
    }
    if (n.$type !== "ExpectStmt" || n.expr.$type !== "PostfixChain") continue;
    const matcher = n.expr.suffixes.at(-1);
    if (matcher?.member !== "toBe" && matcher?.member !== "toContain") continue;
    const arg = matcher.args[0]?.value;
    if (arg?.$type === "StringLit") put(arg, members(n.expr.head, matcher.member === "toContain"));
  }
}

/** The old calls of one `test e2e` block, each rewritten through `edits`. */
function rewriteBlock(block, loom, edits, missed) {
  const name = block.deployable.$refText;
  const sys = loom.systems.find((s) => s.deployables.some((d) => d.name === name));
  const target = sys?.deployables.find((d) => d.name === name);
  if (!target) {
    if (/\bapi\.\w+\.\w+/.test(block.$cstNode.text))
      missed.push({ call: `against ${name}`, why: "no such deployable" });
    return;
  }
  // A block against a frontend calls the backend it targets.
  const server = sys.deployables.find((d) => d.name === target.targetName) ?? target;
  const contexts = sys.subdomains
    .flatMap((m) => m.contexts)
    .filter((c) => (server.contextNames ?? []).includes(c.name));
  const operations = operationsOf(server, sys, contexts);
  // What the old client did with a `let` passed where an id belongs: any but a
  // workflow's bare result gave its `.id`; inside a body only a record did.
  const lets = { all: new Set(), bare: new Set(), record: new Set() };
  const valueObjects = new Map(contexts.flatMap((c) => c.valueObjects).map((v) => [v.name, v]));
  const local = (e) => (e.$type === "NameRef" ? e.name : undefined);

  const idIfLocal = (e) => {
    const n = local(e);
    if (n && lets.all.has(n) && !lets.bare.has(n))
      edits.push({ at: e.$cstNode.end, end: e.$cstNode.end, text: ".id" });
  };
  const idsInBody = (e, type) => {
    if (!type) return;
    if (type.kind === "optional") idsInBody(e, type.inner);
    else if (type.kind === "id") {
      if (lets.record.has(local(e)))
        edits.push({ at: e.$cstNode.end, end: e.$cstNode.end, text: ".id" });
    } else if (type.kind === "array" && e.$type === "ListLit") {
      for (const x of e.elements) idsInBody(x, type.element);
    } else if (type.kind === "valueobject" && e.$type === "ObjectLit") {
      const fields = valueObjects.get(type.name)?.fields ?? [];
      for (const f of e.fields) idsInBody(f.value, fields.find((x) => x.name === f.name)?.type);
    }
  };

  const rewrite = (call) => {
    const { slug, verb, args } = call;
    const spelled = `api.${slug}.${verb}`;
    const miss = (why) => void missed.push({ call: spelled, why });
    const legacy = legacyRequest(slug, verb, contexts, args);
    let roles = legacy?.roles;
    let op = legacy && operations.find((o) => o.slot === slot(...legacy.request));
    if (!op) {
      op = operations.find((o) => o.handler && same(o.context, slug) && same(o.handler, verb));
      roles = op?.bindings.map((b) =>
        b.record ? "body" : { name: b.param.name, type: b.param.type },
      );
    }
    if (!op)
      return miss(legacy ? `no served api routes ${legacy.request.join(" ")}` : "names nothing");
    const slots = op.params;
    const mine = [];
    for (const [i, a] of args.entries()) {
      const role = roles[i];
      if (role === undefined) return miss(`argument ${i + 1} has no slot`);
      if (role === "path" && !slots.some((s) => s.source === "path")) return miss("no path slot");
      if (typeof role === "string" && role !== "path" && a.value.$type !== "ObjectLit")
        return miss(`argument ${i + 1} is no object literal`);
      mine.push([a, role]);
    }
    edits.push({ at: call.head, end: call.open, text: `${op.api}.${op.id}` });
    for (const [i, [a, role]] of mine.entries()) {
      const at = a.$cstNode.offset;
      if (role === "path" || typeof role === "object") {
        const named = role === "path" ? slots.find((s) => s.source === "path") : role;
        edits.push({ at, end: at, text: `${named.name}: ` });
        if (role === "path" || named.type.kind === "id") idIfLocal(a.value);
        continue;
      }
      // The object's braces go; its fields become the call's arguments.
      const { fields, $cstNode: cst } = a.value;
      if (fields.length === 0) {
        const before = i > 0 ? mine[i - 1][0].$cstNode.end : at;
        edits.push({ at: before, end: cst.end, text: "" });
        continue;
      }
      edits.push({ at, end: fields[0].$cstNode.offset, text: "" });
      const last = fields.at(-1).$cstNode.end;
      edits.push({ at: last, end: cst.end, text: "" });
      for (const f of fields) {
        const s = slots.find((x) => x.name === f.name);
        if (!s && PAGING[f.name]) {
          const k = f.$cstNode.offset;
          edits.push({ at: k, end: k + f.name.length, text: PAGING[f.name] });
        }
        idsInBody(f.value, s?.type);
      }
    }
    return op;
  };

  for (const s of block.body) {
    for (const n of [s, ...AstUtils.streamAllContents(s)]) {
      const c = oldCall(n);
      if (c) rewrite(c);
    }
    if (s.$type !== "LetStmt") continue;
    lets.all.add(s.name);
    const c = oldCall(s.expr);
    if (!c?.whole) continue;
    const { agg, wf } = legacyRequest(c.slug, c.verb, contexts, c.args) ?? {};
    if (agg && (c.verb === "create" || c.verb === "getById")) lets.record.add(s.name);
    if (wf && c.verb === "run" && commandCreateResult(wf)) lets.bare.add(s.name);
  }
}

const PAGING = { sort: "sortKey", dir: "sortDir" };

/** `node` as an old `api.<slug>.<verb>(…)` call; `whole`: nothing reads its answer. */
function oldCall(node) {
  if (node.$type === "PostfixChain" && node.head?.$type === "NameRef" && node.head.name === "api") {
    const [slug, verb] = node.suffixes;
    if (slug?.$type !== "MemberSuffix" || slug.call) return undefined;
    if (verb?.$type !== "MemberSuffix" || !verb.call) return undefined;
    return {
      slug: slug.member,
      verb: verb.member,
      args: verb.args,
      head: node.$cstNode.offset,
      open: verb.$cstNode.offset + verb.$cstNode.text.indexOf("("),
      whole: node.suffixes.length === 2,
    };
  }
  if (node.$type === "LValue" && node.head === "api" && node.call && node.tail.length === 2)
    return {
      slug: node.tail[0],
      verb: node.tail[1],
      args: node.args,
      head: node.$cstNode.offset,
      open: node.$cstNode.offset + node.$cstNode.text.indexOf("("),
    };
  return undefined;
}

/** The files to read: the arguments, else every tracked model. */
function targets(args) {
  if (args.length > 0) return args.map((f) => resolve(f));
  return execFileSync("git", ["ls-files", "*.ddd", "*.ddd.txt"], {
    encoding: "utf8",
    maxBuffer: 1 << 26,
  })
    .split("\n")
    .filter((f) => f && !f.includes("/diagnostic-firing-fixtures/"));
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const check = args.includes("--check");
  let changed = 0;
  let left = 0;
  for (const file of targets(args.filter((a) => !a.startsWith("--")))) {
    const before = readFileSync(file, "utf8");
    const { text, missed } = await rewriteModel(before);
    for (const m of missed) console.log(`${file}: ${m.call}: ${m.why}`);
    left += missed.length;
    if (text === before) continue;
    changed++;
    if (!check) writeFileSync(file, text);
  }
  console.log(`${changed} file(s) ${check ? "would change" : "changed"}, ${left} call(s) left`);
  if (check && changed > 0) process.exit(1);
}
