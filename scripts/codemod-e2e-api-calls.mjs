// Rewrites `test e2e` bodies to call an api by its own name (#7739):
//
//   let o = api.orders.create({ code: "A-1", qty: 1 })
//   api.orders.ship(o, { carrier: "DHL" })
//   expect(api.orders.getById(o).status).toBe("Shipped")
// becomes
//   let o = SalesApi.createOrder(code: "A-1", qty: 1)
//   SalesApi.shipOrder(id: o.id, carrier: "DHL")
//   expect(SalesApi.getOrderById(id: o.id).status).toBe("Shipped")
//
// Each old call names a request (method and path).  The rewrite finds the route
// of an api the tested deployable serves that answers the same request, and names
// it by its operation.  A call no route answers is left as it stands and listed.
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
import { createDddServices } from "../out/language/ddd-module.js";
import { enrichLoomModel } from "../out/ir/enrich/enrichments.js";
import { lowerModel } from "../out/ir/lower/lower.js";
import { polymorphicReadOperations } from "../out/ir/plan/repo-polymorphic.js";
import { commandCreateResult, workflowRunPath } from "../out/ir/util/workflow-command-route.js";
import { routedParamBindings } from "../out/ir/util/routed-handler.js";
import { resolveRoute, startedWorkflow } from "../out/ir/plan/route-handler.js";
import { camelId, opHandler } from "../out/util/openapi-ids.js";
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
    if (verb === "destroy") return { request: ["DELETE", `${base}/{id}`], roles: ["path", "options"] };
    if (verb === "history" && !op)
      return { request: ["GET", `${base}/{id}/history`], roles: ["path", "body"] };
    if (op && !isAll)
      return { request: ["POST", `${base}/{id}/${snake(verb)}`], roles: ["path", "body", "options"] };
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
    if (verb === "run") return { request: ["POST", workflowRunPath(wf)], roles: ["body", "options"], wf };
    if (verb === "instances") return { request: ["GET", base], roles: ["body"] };
    if (verb === "instance") return { request: ["GET", `${base}/{key}`], roles: ["path"] };
  }
  return undefined;
}

/** Every operation an api writes a route for: its id, slot and parameters. */
function operationsOf(api, contexts) {
  const out = [];
  for (const route of api.routes) {
    const resolved = resolveRoute(route, contexts);
    if (resolved) {
      const h = resolved.routed.handler;
      out.push({
        api: api.name,
        id: camelId(opHandler(h.name)),
        context: resolved.context.name,
        handler: h.name,
        slot: slot(route.method.toUpperCase(), route.path),
        bindings: routedParamBindings(route, h, resolved.context),
      });
      continue;
    }
    const b = route.binding;
    const ctx = b.kind === "send" && contexts.find((c) => c.name === b.context);
    const wf = ctx && startedWorkflow(route, ctx);
    if (wf)
      out.push({
        api: api.name,
        id: camelId(opHandler(b.record)),
        context: ctx.name,
        handler: b.record,
        workflow: wf,
        slot: slot("POST", route.path),
        bindings: wf.params.map((p) => ({ param: p, slots: [{ ...p, source: "body" }] })),
      });
  }
  return out;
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
  const missed = [];
  if (!/\bapi\.\w+\.\w+/.test(source) || !/\btest\s+e2e\b/.test(source)) return { text: source, missed };
  const platformed = source.replaceAll("__PLATFORM__", "node        ");
  const { doc, drop } = await load(platformed);
  try {
    if (doc.parseResult.parserErrors.length > 0)
      return { text: source, missed: [{ call: "(does not parse)", why: doc.parseResult.parserErrors[0].message }] };
    const loom = enrichLoomModel(lowerModel(doc.parseResult.value));
    const edits = [];
    for (const block of AstUtils.streamAllContents(doc.parseResult.value).filter((n) => n.$type === "TestE2E"))
      rewriteBlock(block, loom, edits, missed);
    edits.sort((a, b) => b.at - a.at || b.end - a.end);
    let text = source;
    for (const e of edits) text = text.slice(0, e.at) + e.text + text.slice(e.end);
    return { text, missed };
  } finally {
    await drop();
  }
}

/** The apis `d` serves. */
const servedBy = (sys, d) => sys.apis.filter((a) => (d.serves ?? []).includes(a.name));

/** An abstract base's polymorphic reads, which its context's api serves. */
function baseReads(api, contexts) {
  const routed = new Set(
    api.routes.flatMap((r) => resolveRoute(r, contexts)?.context.name ?? r.binding.context ?? []),
  );
  return contexts
    .filter((c) => routed.has(c.name))
    .flatMap((c) =>
      c.aggregates
        .filter((a) => a.isAbstract)
        .flatMap((a) => polymorphicReadOperations(a, c))
        .map((o) => ({
          api: api.name,
          id: o.id,
          context: c.name,
          handler: "",
          slot: slot(o.method.toUpperCase(), o.path.replace(/^\/api/, "")),
          bindings: o.params
            .filter((p) => p.location === "path")
            .map((p) => ({ param: p, slots: [{ name: p.name, type: p.type, source: "path" }] })),
        })),
    );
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
  const operations = servedBy(sys, server).flatMap((a) => [
    ...operationsOf(a, contexts),
    ...baseReads(a, contexts),
  ]);
  // What the old client did with a `let` passed where an id belongs: any but a
  // workflow's bare result gave its `.id`; inside a body only a record did.
  const lets = { all: new Set(), bare: new Set(), record: new Set() };
  const valueObjects = new Map(contexts.flatMap((c) => c.valueObjects).map((v) => [v.name, v]));
  const local = (e) => (e.$type === "NameRef" ? e.name : undefined);

  const idIfLocal = (e) => {
    const n = local(e);
    if (n && lets.all.has(n) && !lets.bare.has(n)) edits.push({ at: e.$cstNode.end, end: e.$cstNode.end, text: ".id" });
  };
  const idsInBody = (e, type) => {
    if (!type) return;
    if (type.kind === "optional") idsInBody(e, type.inner);
    else if (type.kind === "id") {
      if (lets.record.has(local(e))) edits.push({ at: e.$cstNode.end, end: e.$cstNode.end, text: ".id" });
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
      op = operations.find((o) => !o.workflow && same(o.context, slug) && same(o.handler, verb));
      roles = op?.bindings.map((b) =>
        b.record ? "body" : { name: b.param.name, type: b.param.type },
      );
    }
    if (!op) return miss(legacy ? `no served api routes ${legacy.request.join(" ")}` : "names nothing");
    const slots = op.bindings.flatMap((b) => b.slots);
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
  return execFileSync("git", ["ls-files", "*.ddd", "*.ddd.txt"], { encoding: "utf8", maxBuffer: 1 << 26 })
    .split("\n")
    .filter(Boolean);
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
