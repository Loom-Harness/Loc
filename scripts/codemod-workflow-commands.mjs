// Rewrites a workflow body that changes aggregates itself so that it sends the
// command whose handler makes the change:
//
//   let a = Account.get(acct)          →  let r = send Withdraw { id: acct, n: n }
//   let r = a.withdraw(n)
//   let e = Entry.create(n: n)         →  send CreateEntry { n: n }
//
// The command is the one a handler of the context already catches (written by
// `has handlers` or by hand), found by what the handler does; without one, the
// codemod declares the command and its handler in front of the workflow.  A
// body is rewritten whole or left as it is and reported with the reason, so the
// script can be run again after a hand edit, a rename or a merge.
//
//   npx tsc -b && node scripts/codemod-workflow-commands.mjs [--dry] <file.ddd>…
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { AstUtils, URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { enrichLoomModel } from "../out/ir/enrich/enrichments.js";
import { lowerModel, mergeLoomModels } from "../out/ir/lower/lower.js";
import { dispatchedRecord } from "../out/ir/plan/command-bus.js";
import { allContexts } from "../out/ir/types/loom-ir.js";
import { handlerAction } from "../out/ir/util/handler-action.js";
import { createDddServices } from "../out/language/ddd-module.js";
import { loadProject } from "../out/language/project-loader.js";
import { lowerFirst, upperFirst } from "../out/util/naming.js";

const PLATFORM = "__PLATFORM__";

class Unsupported extends Error {}
const refuse = (why) => {
  throw new Unsupported(why);
};

const { shared } = createDddServices(NodeFileSystem);

/** Parse `file` (with its imports), offsets equal to the file's own text. */
async function load(file) {
  const uri = URI.file(resolve(file));
  const text = readFileSync(file, "utf8");
  if (!text.includes(PLATFORM)) {
    const { entry, all } = await loadProject(uri, shared);
    return { text, entry, all };
  }
  const padded = text.replaceAll(PLATFORM, "node".padEnd(PLATFORM.length));
  const doc = shared.workspace.LangiumDocumentFactory.fromString(padded, uri);
  shared.workspace.LangiumDocuments.addDocument(doc);
  await shared.workspace.DocumentBuilder.build([doc], { validation: false });
  return { text, entry: doc, all: [doc] };
}

/** `a.b.c` read off `param`: the field, else undefined. */
const recordField = (e, param) =>
  e?.kind === "member" && e.receiver.kind === "ref" && e.receiver.name === param
    ? e.member
    : undefined;

/** The commands of `ctx` by the change their handler makes: `op:Agg.name`,
 *  `create:Agg`, `destroy:Agg` → the record and the field each input rides in. */
function commandsOf(ctx) {
  const out = new Map();
  for (const h of ctx.commandHandlers ?? []) {
    const action = h.extern ? undefined : handlerAction(h, ctx);
    const record = dispatchedRecord(ctx, h.name)?.record;
    const param = h.params[0]?.name;
    if (!action || !record || h.params.length !== 1) continue;
    const stmts = h.statements.filter((s) => !(s.kind === "requires" && s.readGateOf));
    const agg = action.aggregate.name;
    if (action.kind === "create") {
      const fields = new Map();
      for (const f of stmts[0].fields ?? []) fields.set(f.name, recordField(f.value, param));
      if ([...fields.values()].every(Boolean)) out.set(`create:${agg}`, { record, fields });
      continue;
    }
    const id = recordField(stmts[0]?.args?.[0], param);
    if (!id) continue;
    if (action.kind === "destroy") out.set(`destroy:${agg}`, { record, id });
    if (action.kind === "operation") {
      const args = (stmts[1].args ?? []).map((a) => recordField(a, param));
      if (args.every(Boolean)) out.set(`op:${agg}.${action.operation.name}`, { record, id, args });
    }
  }
  return out;
}

const textOf = (node) => node.$cstNode.text;
const typeText = (t) => textOf(t).replace(/\s+/g, " ");
const membersOf = (node) => node.members ?? [];

/** An aggregate's members, its bases' included. */
function allMembers(agg) {
  const own = membersOf(agg);
  const base = agg.superType?.ref ?? agg.base?.ref ?? agg.extends?.ref;
  return base ? [...own, ...allMembers(base)] : own;
}

class WorkflowRewrite {
  constructor(ctxNode, ctxIr, taken) {
    this.aggs = new Map();
    /** Aggregate by the name a read goes through: its own, or its
     *  repository's (macro expansion spells `Order.get` as `Orders.get`). */
    this.through = new Map();
    for (const n of AstUtils.streamAllContents(ctxNode)) {
      if (n.$type === "Aggregate") {
        this.aggs.set(n.name, n);
        this.through.set(n.name, n.name);
      } else if (n.$type === "Repository") {
        this.through.set(n.name, n.aggregate.$refText);
      }
    }
    this.commands = commandsOf(ctxIr);
    this.taken = taken;
    this.edits = [];
    this.declared = [];
  }

  // -- edits ---------------------------------------------------------------
  replace(node, text) {
    const { offset, end } = node.$cstNode;
    this.edits.push({ from: offset, to: end, text });
  }

  /** `text` before `stmt`, on a line of its own at the statement's indent. */
  before(stmt, text) {
    const at = stmt.$cstNode.offset;
    const src = this.src;
    const line = src.lastIndexOf("\n", at - 1) + 1;
    const indent = src.slice(line, at);
    this.edits.push({
      from: at,
      to: at,
      text: /^\s*$/.test(indent) ? `${text}\n${indent}` : `${text}  `,
    });
  }

  /** Remove `stmt`, and its line when nothing else is on it. */
  drop(stmt) {
    const { offset, end } = stmt.$cstNode;
    const src = this.src;
    const line = src.lastIndexOf("\n", offset - 1) + 1;
    const eol = src.indexOf("\n", end);
    const alone = /^\s*$/.test(src.slice(line, offset)) && /^\s*$/.test(src.slice(end, eol));
    if (alone) this.edits.push({ from: line, to: eol + 1, text: "" });
    else
      this.edits.push({ from: offset, to: end + /^\s*/.exec(src.slice(end))[0].length, text: "" });
  }

  // -- commands ------------------------------------------------------------
  fresh(base) {
    let name = base;
    for (let i = 2; this.taken.has(name); i++) name = `${base}${i}`;
    this.taken.add(name);
    return name;
  }

  declare(record, fields, result, body) {
    const ret = result ? `: ${result}` : "";
    this.declared.push(
      `command ${record} { ${fields.map(([n, t]) => `${n}: ${t}`).join("  ")} }`,
      `commandHandler ${record}(cmd: ${record})${ret} {`,
      ...body.map((l) => `  ${l}`),
      `}`,
    );
  }

  operation(agg, name) {
    const op = allMembers(this.aggs.get(agg)).find(
      (m) => m.$type === "Operation" && m.name === name,
    );
    return op ?? refuse(`${agg}.${name}: no such operation in the source`);
  }

  isError(atom) {
    const ref = atom.base?.target?.ref;
    return ref?.$type === "PayloadDecl" && ref.kind === "error";
  }

  opCommand(agg, name) {
    const key = `op:${agg}.${name}`;
    const known = this.commands.get(key);
    if (known) return known;
    const op = this.operation(agg, name);
    const own = op.params.map((p) => p.name);
    const id = own.includes("id") ? lowerFirst(agg) : "id";
    const record = this.fresh(`${upperFirst(name)}${agg}`);
    const call = `o.${name}(${own.map((n) => `cmd.${n}`).join(", ")})`;
    const body = [`let o = ${agg}.get(cmd.${id})`];
    const ret = op.returnType;
    if (!ret) body.push(call);
    else {
      body.push(`let r = ${call}`);
      const variants = [ret, ...ret.alternatives];
      if (variants.length > 1 && variants.some((v) => this.isError(v))) {
        const arm = (v) => `${textOf(v.base)} v => { ${this.isError(v) ? "fail" : "return"} v }`;
        body.push("match r {", ...variants.map((v) => `  ${arm(v)}`), "}");
      } else body.push("return r");
    }
    this.declare(
      record,
      [[id, `${agg} id`], ...op.params.map((p) => [p.name, typeText(p.type)])],
      ret && typeText(ret),
      body,
    );
    const made = { record, id, args: own };
    this.commands.set(key, made);
    return made;
  }

  createCommand(agg, args) {
    const names = args.map((a) => a.name ?? refuse(`${agg}.create with a positional argument`));
    const key = `create:${agg}`;
    const known = this.commands.get(key);
    if (known && names.every((n) => known.fields.has(n))) return known;
    const own = `${key}(${[...names].sort().join()})`;
    const made = this.commands.get(own);
    if (made) return made;
    const members = allMembers(this.aggs.get(agg));
    const create = members.find((m) => m.$type === "Create" && !m.name);
    const typeOf = (n) => {
      // A synthesized create's params have no source text; the property does.
      const p = [
        create?.params?.find((x) => x.name === n),
        members.find((m) => m.$type === "Property" && m.name === n),
      ].find((x) => x?.type?.$cstNode);
      return p
        ? typeText(p.type)
        : refuse(`${agg}.create(${n}: …): no declared type in the source`);
    };
    const record = this.fresh(`Create${agg}`);
    this.declare(
      record,
      names.map((n) => [n, typeOf(n)]),
      `${agg} id`,
      [`let o = ${agg}.create(${names.map((n) => `${n}: cmd.${n}`).join(", ")})`, "return o.id"],
    );
    const entry = { record, fields: new Map(names.map((n) => [n, n])) };
    this.commands.set(own, entry);
    return entry;
  }

  destroyCommand(agg) {
    const key = `destroy:${agg}`;
    const known = this.commands.get(key);
    if (known) return known;
    const record = this.fresh(`Destroy${agg}`);
    this.declare(record, [["id", `${agg} id`]], undefined, [
      `let o = ${agg}.get(cmd.id)`,
      `${agg}.remove(o)`,
    ]);
    const made = { record, id: "id" };
    this.commands.set(key, made);
    return made;
  }

  // -- bodies --------------------------------------------------------------
  /** The change a call makes: `head.member(args)` over a row in scope, or an
   *  aggregate's own `create` / `remove`. */
  changeOf(head, member, args, scope) {
    const row = scope.get(head);
    if (row) {
      const op = allMembers(this.aggs.get(row.agg)).some(
        (m) => m.$type === "Operation" && m.name === member,
      );
      return op ? { kind: "op", row, name: member, args } : undefined;
    }
    const agg = this.through.get(head);
    if (!agg) return undefined;
    if (member === "remove") return { kind: "destroy", agg, args };
    const named = allMembers(this.aggs.get(agg)).some(
      (m) => m.$type === "Create" && m.name === member,
    );
    if (member === "create" || named) {
      if (named) refuse(`${head}.${member}(…): a named create`);
      return { kind: "create", agg, args };
    }
    return undefined;
  }

  callIn(e) {
    if (e?.$type !== "PostfixChain" || e.head.$type !== "NameRef" || e.suffixes.length !== 1)
      return undefined;
    const [s] = e.suffixes;
    return s.$type === "MemberSuffix" && s.call
      ? { head: e.head.name, member: s.member, args: s.args }
      : undefined;
  }

  /** `e`'s text with every read of a changed row pointing at its current
   *  binding, and `row.id` of a created row at its id. */
  read(e, scope) {
    const at = e.$cstNode.offset;
    let text = textOf(e);
    for (const { from, to, text: t } of this.readEdits(e, scope).sort((a, b) => b.from - a.from))
      text = text.slice(0, from - at) + t + text.slice(to - at);
    return text;
  }

  readEdits(root, scope) {
    const out = [];
    for (const n of [root, ...AstUtils.streamAllContents(root)]) {
      if (n.$type !== "NameRef") continue;
      const row = scope.get(n.name);
      if (!row) continue;
      const chain =
        n.$container?.$type === "PostfixChain" && n.$container.head === n
          ? n.$container
          : undefined;
      const first = chain?.suffixes[0];
      const readsId = first?.$type === "MemberSuffix" && !first.call && first.member === "id";
      if (readsId) {
        out.push({ from: n.$cstNode.offset, to: first.$cstNode.end, text: row.id });
        continue;
      }
      row.reads.push(n);
      if (row.now !== n.name)
        out.push({ from: n.$cstNode.offset, to: n.$cstNode.end, text: row.now });
    }
    return out;
  }

  /** Reload each changed row `exprs` read (more than its id), ahead of `stmt`. */
  refresh(stmt, exprs, scope) {
    for (const e of exprs) {
      for (const n of [e, ...AstUtils.streamAllContents(e)]) {
        if (n.$type !== "NameRef") continue;
        const row = scope.get(n.name);
        if (!row?.stale) continue;
        const chain =
          n.$container?.$type === "PostfixChain" && n.$container.head === n
            ? n.$container
            : undefined;
        const first = chain?.suffixes[0];
        if (first?.$type === "MemberSuffix" && !first.call && first.member === "id") continue;
        row.now = this.freshLocal(`${n.name}Now`);
        row.stale = false;
        this.before(stmt, `let ${row.now} = ${row.agg}.get(${row.id})`);
      }
    }
  }

  freshLocal(base) {
    let name = base;
    for (let i = 2; this.locals.has(name); i++) name = `${base}${i}`;
    this.locals.add(name);
    return name;
  }

  /** The `send` a change becomes. */
  send(stmt, change, scope) {
    this.refresh(
      stmt,
      change.args.map((a) => a.value),
      scope,
    );
    const value = (a) => this.read(a.value, scope);
    const text = (record, fields) =>
      `send ${record} {${fields.length ? ` ${fields.map(([n, v]) => `${n}: ${v}`).join(", ")} ` : ""}}`;
    if (change.kind === "op") {
      const { row, name, args } = change;
      const op = this.operation(row.agg, name);
      const c = this.opCommand(row.agg, name);
      const byName = args.some((a) => a.name);
      const fields = [[c.id, row.id]];
      op.params.forEach((p, i) => {
        const a = byName ? args.find((x) => x.name === p.name) : args[i];
        if (a) fields.push([c.args[i], value(a)]);
      });
      row.root.stale = true;
      return { text: text(c.record, fields), result: op.returnType };
    }
    if (change.kind === "create") {
      const c = this.createCommand(change.agg, change.args);
      return {
        text: text(
          c.record,
          change.args.map((a) => [c.fields.get(a.name), value(a)]),
        ),
        id: true,
      };
    }
    const arg = change.args[0]?.value;
    const row = arg?.$type === "NameRef" ? scope.get(arg.name) : undefined;
    if (!row) refuse(`${change.agg}.remove(…) of a row the body did not load`);
    const c = this.destroyCommand(change.agg);
    return { text: text(c.record, [[c.id, row.id]]) };
  }

  block(stmts, scope) {
    for (const s of stmts) this.statement(s, scope);
  }

  row(agg, id, now) {
    const row = { agg, id, now, stale: false, reads: [] };
    row.root = row;
    return row;
  }

  /** Reads inside `exprs`, rewritten in place. */
  reads(stmt, exprs, scope) {
    this.refresh(stmt, exprs, scope);
    for (const e of exprs) this.edits.push(...this.readEdits(e, scope));
  }

  statement(s, scope) {
    switch (s.$type) {
      case "LetStmt": {
        if (s.send) {
          this.reads(
            s,
            s.send.fields.map((f) => f.value),
            scope,
          );
          return;
        }
        const call = this.callIn(s.expr);
        const change = call && this.changeOf(call.head, call.member, call.args, scope);
        if (change) {
          const sent = this.send(s, change, scope);
          if (sent.id) {
            const used = this.usedAfter(s, s.name);
            const row = this.row(change.agg, s.name, s.name);
            row.stale = true;
            scope.set(s.name, row);
            this.replace(s, used ? `let ${s.name}: ${change.agg} id = ${sent.text}` : sent.text);
          } else {
            const type =
              sent.result && sent.result.alternatives.length === 0
                ? `: ${typeText(sent.result)}`
                : "";
            this.replace(s, `let ${s.name}${type} = ${sent.text}`);
          }
          return;
        }
        this.reads(s, [s.expr], scope);
        const agg = call && this.through.get(call.head);
        if (agg && call.member === "get" && call.args.length === 1) {
          const arg = call.args[0].value;
          const byId = !(arg.$type === "PostfixChain" && arg.suffixes[0]?.$type === "CallSuffix");
          const row = this.row(agg, byId ? this.read(arg, scope) : `${s.name}.id`, s.name);
          if (byId) row.load = s;
          scope.set(s.name, row);
        } else if (agg && ["getBy", "find", "findBy"].includes(call.member)) {
          scope.set(s.name, this.row(agg, `${s.name}.id`, s.name));
        } else if (agg && call.member === "all") {
          this.lists.set(s.name, agg);
        }
        return;
      }
      case "AssignOrCallStmt": {
        const t = s.target;
        if (!s.op && t.call && !t.thisRef && t.tail.length === 1) {
          const change = this.changeOf(t.head, t.tail[0], t.args, scope);
          if (change) {
            this.replace(s, this.send(s, change, scope).text);
            return;
          }
        }
        if (scope.has(t.head)) refuse(`'${textOf(s)}' on a loaded row`);
        this.reads(s, [...(s.value ? [s.value] : []), ...t.args.map((a) => a.value)], scope);
        return;
      }
      case "ForStmt": {
        const read = this.callIn(s.iterable);
        const agg =
          s.iterable.$type === "NameRef"
            ? this.lists.get(s.iterable.name)
            : read?.member === "all"
              ? this.through.get(read.head)
              : undefined;
        this.reads(s, [s.iterable], scope);
        const inner = this.nested(scope);
        if (agg) inner.set(s.var, this.row(agg, `${s.var}.id`, s.var));
        // A later iteration reads what an earlier one changed, so each reloads.
        const changed = this.changedOuter(s.body, scope);
        for (const name of changed) inner.get(name).stale = true;
        this.block(s.body, inner);
        for (const name of changed) scope.get(name).stale = true;
        return;
      }
      case "IfLetStmt": {
        this.reads(s, [s.source], scope);
        const call = this.callIn(s.source);
        const bound = s.source.$type === "NameRef" ? scope.get(s.source.name) : undefined;
        const agg = (call && this.through.get(call.head)) ?? bound?.agg;
        const then = this.nested(scope);
        if (agg) then.set(s.var, this.row(agg, `${s.var}.id`, s.var));
        const other = this.nested(scope);
        this.block(s.thenBody, then);
        this.block(s.elseBody, other);
        this.merge(scope, [then, other]);
        return;
      }
      case "IfStmt": {
        this.reads(s, [s.cond], scope);
        const then = this.nested(scope);
        const other = this.nested(scope);
        this.block(s.thenBody, then);
        if (s.elseIf) this.statement(s.elseIf, other);
        this.block(s.elseBody, other);
        this.merge(scope, [then, other]);
        return;
      }
      case "MatchStmt": {
        this.reads(s, [s.subject], scope);
        const subject = s.subject.$type === "NameRef" ? scope.get(s.subject.name) : undefined;
        const arms = s.varArms.map((a) => {
          const inner = this.nested(scope);
          if (a.binding) inner.delete(a.binding);
          if (a.binding && subject)
            inner.set(a.binding, this.row(subject.agg, `${a.binding}.id`, a.binding));
          this.block(a.body, inner);
          return inner;
        });
        const other = this.nested(scope);
        this.block(s.elseBody, other);
        this.merge(scope, [...arms, other]);
        return;
      }
      case "WithStmt": {
        this.reads(s, [s.value], scope);
        const inner = this.nested(scope);
        this.block(s.body, inner);
        this.merge(scope, [inner]);
        return;
      }
      case "PreconditionStmt":
      case "RequiresStmt":
        this.reads(s, [s.expr], scope);
        return;
      case "ReturnStmt":
        this.reads(s, [s.value], scope);
        return;
      case "EmitStmt":
        this.reads(
          s,
          s.fields.map((f) => f.value),
          scope,
        );
        return;
      case "SendStmt":
        this.reads(
          s,
          s.rhs.fields.map((f) => f.value),
          scope,
        );
        return;
      case "NotFoundStmt":
        return;
      default:
        refuse(`a ${s.$type}`);
    }
  }

  /** A block's own scope: a reload inside it does not leak out. */
  nested(scope) {
    const out = new Map();
    for (const [name, row] of scope) {
      const own = Object.create(row, {});
      Object.assign(own, { now: row.now, stale: row.stale });
      own.root = own;
      out.set(name, own);
    }
    return out;
  }

  merge(scope, branches) {
    for (const [k, r] of scope)
      if (branches.some((b) => b.get(k) && b.get(k).stale !== r.stale && b.get(k).stale))
        r.stale = true;
    // A branch that changed a row and reloaded it leaves the outer binding old.
    for (const [k, r] of scope)
      if (branches.some((b) => b.get(k) && b.get(k).now !== r.now)) r.stale = true;
  }

  /** The names in `scope` whose rows `body` calls an operation on. */
  changedOuter(body, scope) {
    const out = new Set();
    for (const s of body)
      for (const n of [s, ...AstUtils.streamAllContents(s)]) {
        const call = n.$type === "LetStmt" ? this.callIn(n.expr) : undefined;
        const t = n.$type === "AssignOrCallStmt" && !n.op && n.target.call ? n.target : undefined;
        const [head, member] = call ? [call.head, call.member] : t ? [t.head, t.tail[0]] : [];
        if (head !== undefined && scope.has(head) && this.changeOf(head, member, [], scope))
          out.add(head);
      }
    return out;
  }

  usedAfter(stmt, name) {
    for (const n of AstUtils.streamAllContents(this.owner)) {
      if (n.$cstNode === undefined || n.$cstNode.offset < stmt.$cstNode.end) continue;
      if (n.$type === "NameRef" && n.name === name) return true;
      if (n.$type === "LValue" && n.head === name) return true;
    }
    return false;
  }

  /** Rewrite one `create` / `on` body; throws `Unsupported` with its edits
   *  discarded when a statement has no command form. */
  body(owner, src) {
    this.src = src;
    this.owner = owner;
    this.locals = new Set();
    this.lists = new Map();
    for (const n of AstUtils.streamAllContents(owner)) {
      if (n.name && typeof n.name === "string") this.locals.add(n.name);
      if (n.var) this.locals.add(n.var);
    }
    const saved = {
      edits: [...this.edits],
      declared: [...this.declared],
      commands: new Map(this.commands),
      taken: new Set(this.taken),
    };
    const scope = new Map();
    const loads = [];
    const set = scope.set.bind(scope);
    scope.set = (k, r) => {
      if (r.load) loads.push({ row: r, read: this.usedAfter(r.load, k) });
      return set(k, r);
    };
    try {
      this.block(owner.body, scope);
      // A load nothing reads any more: the handler loads the row itself.  One
      // nothing read to begin with stays: it checks that the row exists.
      for (const { row, read } of loads)
        if (read && row.reads.length === 0) this.drop(row.load);
    } catch (e) {
      Object.assign(this, saved);
      if (e instanceof Unsupported) return e.message;
      throw e;
    }
    return undefined;
  }
}

function changesAggregates(ctxIr, wf) {
  const ir = ctxIr.workflows.find((w) => w.name === wf.name);
  const seen = JSON.stringify([ir?.creates, ir?.subscriptions]);
  return /"kind":"(factory-let|op-call|repo-delete|domain-service-call)"/.test(seen);
}

async function rewrite(file, dry) {
  const { text, entry, all } = await load(file);
  const loom = enrichLoomModel(mergeLoomModels(all.map((d) => lowerModel(d.parseResult.value))));
  const contexts = new Map([...allContexts(loom)].map((c) => [c.name, c]));
  const edits = [];
  const notes = [];
  for (const ctxNode of AstUtils.streamAllContents(entry.parseResult.value)) {
    if (ctxNode.$type !== "BoundedContext") continue;
    const ir = contexts.get(ctxNode.name);
    if (!ir) continue;
    const taken = new Set();
    for (const n of AstUtils.streamAllContents(ctxNode))
      if (typeof n.name === "string") taken.add(n.name);
    const rw = new WorkflowRewrite(ctxNode, ir, taken);
    for (const wf of ctxNode.members ?? []) {
      if (wf.$type !== "Workflow" || !wf.$cstNode || !changesAggregates(ir, wf)) continue;
      rw.edits = [];
      rw.declared = [];
      for (const m of wf.members) {
        if (m.$type !== "WorkflowCreateDecl" && m.$type !== "OnDecl") continue;
        const why = rw.body(m, text);
        if (why) notes.push(`${wf.name}: ${why}`);
      }
      edits.push(...rw.edits);
      if (rw.declared.length > 0) {
        const at = wf.$cstNode.offset;
        const line = text.lastIndexOf("\n", at - 1) + 1;
        // Above the workflow's own comment.
        let from = line;
        for (
          let p = text.lastIndexOf("\n", from - 2) + 1;
          from > 0 && /^\s*\/\//.test(text.slice(p, from));
          p = text.lastIndexOf("\n", from - 2) + 1
        )
          from = p;
        const indent = /^\s*/.exec(text.slice(line, at))[0];
        edits.push({
          from,
          to: from,
          text: `${rw.declared.map((l) => `${indent}${l}`).join("\n")}\n\n`,
        });
      }
    }
  }
  if (edits.length > 0 && !dry) {
    let out = text;
    for (const e of edits.sort((a, b) => b.from - a.from || b.to - a.to))
      out = out.slice(0, e.from) + e.text + out.slice(e.to);
    writeFileSync(file, out);
  }
  return { changed: edits.length > 0, notes };
}

const args = process.argv.slice(2);
const dry = args.includes("--dry");
let left = 0;
for (const file of args.filter((a) => !a.startsWith("--"))) {
  try {
    const { changed, notes } = await rewrite(file, dry);
    if (changed) process.stdout.write(`${file}\n`);
    for (const n of notes) process.stderr.write(`${file}: ${n}\n`);
    left += notes.length;
  } catch (e) {
    process.stderr.write(`${file}: ${e?.stack ?? e}\n`);
    left++;
  }
}
if (left > 0) process.stderr.write(`${left} workflow bodies left for a hand rewrite\n`);
