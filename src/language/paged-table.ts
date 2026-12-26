// A hand-written `Table` over a paged read, and the paged form it has to take.
//
//   QueryView { of: SalesApi.listOrders(), data: rows => Table { rows: rows, Column { … } } }
//
// The read answers one page of rows.  A table that binds them and declares no
// pager shows that first page and gives no way to the rest, so
// `loom.table-paged-read` refuses it.  The repair is the shape the scaffolded
// list writes: page state, the read fed by it, and a table that shows the
// server's page count.
//
//   state { pageNum: int = 1, sortKey: string = "", sortDir: string = "asc" }
//   body: QueryView {
//     of: SalesApi.listOrders(page: pageNum, pageSize: 20, sortKey: sortKey, sortDir: sortDir),
//     paged: true,
//     data: rows => Table { rows: rows.items, page: pageNum, …, serverPaged: true,
//       totalPages: rows.totalPages, Column { …, sortable: true, field: "name" } } }
//
// `unpagedTable` finds the shape and `pagedFormEdits` writes the repair as text
// edits over the author's source, so everything they wrote stays as written.
//
// A read that already passes arguments, a `paged:` or `single:` view, and a
// table that binds `page:` or `serverPaged:` are the author's own paging, and
// are left alone.

import { type AstNode, AstUtils } from "langium";
import {
  type Aggregate,
  type BuilderCall,
  type BuilderEntry,
  type Component,
  type Expression,
  isBuilderCall,
  isComponent,
  isLambda,
  isMemberSuffix,
  isNameRef,
  isPage,
  isPostfixChain,
  isProperty,
  isStateBlock,
  type Lambda,
  type Page,
  type PostfixChain,
} from "./generated/ast.js";
import { serverSortable } from "./server-sortable.js";
import { implicitAllPaged } from "./typing/elaborate.js";
import { typingFor } from "./typing/shared.js";
import { PAGED_META } from "./typing/ty.js";

/** Rows per page the repaired read asks for: the page size a read without
 *  arguments already gets, so the first page keeps its rows. */
const PAGE_SIZE = 20;

/** Row wrappers whose member names an OPERATION, not a field to sort by. */
const OPERATION_WRAPPERS: ReadonlySet<string> = new Set(["Action", "OperationForm", "DestroyForm"]);

export interface UnpagedTable {
  readonly table: BuilderCall;
  readonly rows: BuilderEntry;
  readonly view: BuilderCall;
  readonly of: BuilderEntry;
  readonly read: PostfixChain;
  readonly data: Lambda;
  /** The aggregate the read lists. */
  readonly aggregate: Aggregate;
}

/** One replacement in the document's text (an insertion when `start === end`). */
export interface PagedFormEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

const entry = (call: BuilderCall, name: string): BuilderEntry | undefined =>
  call.entries.find((e) => e.name === name);

/** The lambda that binds `name` where `node` stands. */
function binderOf(node: AstNode, name: string): Lambda | undefined {
  for (let c = node.$container; c; c = c.$container) {
    if (isLambda(c) && c.param === name) return c;
  }
  return undefined;
}

/** The read of a `QueryView`, when it passes no arguments. */
function argumentlessRead(of: Expression): PostfixChain | undefined {
  if (!isPostfixChain(of) || of.suffixes.length === 0) return undefined;
  const last = of.suffixes.length - 1;
  const bare = of.suffixes.every(
    (s, i) => isMemberSuffix(s) && (!s.call || (i === last && s.args.length === 0)),
  );
  return bare ? of : undefined;
}

/** `table`, when it shows only the first page of a paged read. */
export function unpagedTable(table: BuilderCall): UnpagedTable | undefined {
  if (table.type !== "Table") return undefined;
  if (entry(table, "page") || entry(table, "serverPaged")) return undefined;
  const rows = entry(table, "rows");
  if (!rows || !isNameRef(rows.value)) return undefined;
  const data = binderOf(rows.value, rows.value.name);
  const dataEntry = data?.$container as AstNode | undefined;
  const view = dataEntry?.$container;
  if (!data || !isBuilderCall(view) || view.type !== "QueryView") return undefined;
  if (entry(view, "data") !== dataEntry) return undefined;
  if (entry(view, "paged") || entry(view, "single")) return undefined;
  const of = entry(view, "of");
  const read = of && argumentlessRead(of.value);
  if (!of || !read) return undefined;
  const typing = typingFor(rows.value);
  const type = typing.synthAt(rows.value);
  if (type?.kind !== "array" || !type.pagedMeta) return undefined;
  const element = type.element;
  const aggregate =
    element.kind === "record" && element.shape.of === "aggregate" ? element.shape.ref : undefined;
  // Only the list read takes its page from the caller; a paged handler's own read
  // has no paging arguments a page can pass.
  const last = read.suffixes[read.suffixes.length - 1];
  if (!aggregate || !implicitAllPaged(aggregate) || !isMemberSuffix(last)) return undefined;
  if (last.member !== "all" && last.member !== typing.index.listCall(aggregate.name))
    return undefined;
  return { table, rows, view, of, read, data, aggregate };
}

/** The list read `table` takes its rows from directly, with no page and no
 *  pager (`Table { rows: SalesApi.listOrders(), … }`): it shows the first page
 *  only, as the same read in a `QueryView` does.  No `data:` binding holds the
 *  page count, so there is no paged form to write in place. */
export function unpagedDirectRead(table: BuilderCall): PostfixChain | undefined {
  if (table.type !== "Table") return undefined;
  if (entry(table, "page") || entry(table, "serverPaged")) return undefined;
  const rows = entry(table, "rows");
  const read = rows && argumentlessRead(rows.value);
  if (!read) return undefined;
  const typing = typingFor(read);
  const type = typing.synthAt(read);
  const row =
    type?.kind === "generic" && type.ctor === "paged"
      ? type.arg
      : type?.kind === "array" && type.pagedMeta
        ? type.element
        : undefined;
  if (row?.kind !== "record" || row.shape.of !== "aggregate") return undefined;
  const last = read.suffixes[read.suffixes.length - 1];
  if (!implicitAllPaged(row.shape.ref) || !isMemberSuffix(last)) return undefined;
  const lists = last.member === "all" || last.member === typing.index.listCall(row.shape.ref.name);
  return lists ? read : undefined;
}

/** The page or component whose `state` a paged table writes. */
function stateHost(node: AstNode): Page | Component | undefined {
  return (
    AstUtils.getContainerOfType(node, isPage) ?? AstUtils.getContainerOfType(node, isComponent)
  );
}

function hostMembers(host: Page | Component): AstNode[] {
  return isPage(host) ? host.props : host.decls;
}

/** The three state fields, under names the host does not use yet: a second
 *  paged table of one page pages on its own. */
function stateNames(host: Page | Component, aggregate: Aggregate) {
  const used = new Set<string>();
  for (const n of AstUtils.streamAllContents(host)) {
    if (isNameRef(n)) used.add(n.name);
    const name = (n as { name?: unknown }).name;
    if (typeof name === "string" && !isBuilderCall(n) && n.$type !== "BuilderEntry") used.add(name);
  }
  const own = aggregate.name.charAt(0).toLowerCase() + aggregate.name.slice(1);
  for (let i = 0; ; i++) {
    const prefix = i === 0 ? "" : i === 1 ? own : `${own}${i}`;
    const named = (base: string) =>
      prefix ? prefix + base.charAt(0).toUpperCase() + base.slice(1) : base;
    const names = { page: named("pageNum"), key: named("sortKey"), dir: named("sortDir") };
    if (![names.page, names.key, names.dir].some((n) => used.has(n))) return names;
  }
}

/** The field a column's accessor reads off its row, for the two shapes that
 *  name one: `o => o.name` and `o => Text { o.name }`. */
function columnField(l: Lambda): string | undefined {
  const direct = (e: AstNode | undefined): string | undefined => {
    if (!isPostfixChain(e) || !isNameRef(e.head) || e.head.name !== l.param) return undefined;
    const only = e.suffixes.length === 1 ? e.suffixes[0] : undefined;
    return isMemberSuffix(only) && !only.call ? String(only.member) : undefined;
  };
  const body = l.body as AstNode;
  if (!isBuilderCall(body)) return direct(body);
  if (OPERATION_WRAPPERS.has(body.type)) return undefined;
  const positional = body.entries.filter((c) => !c.name);
  return positional.length === 1 ? direct(positional[0]!.value) : undefined;
}

/** Does the list endpoint order by `field`? */
function sortsBy(aggregate: Aggregate, field: string): boolean {
  if (field === "id") return true;
  const seen = new Set<Aggregate>();
  for (let a: Aggregate | undefined = aggregate; a && !seen.has(a); a = a.superType?.ref) {
    seen.add(a);
    const own = a.members.find((m) => isProperty(m) && m.name === field);
    if (isProperty(own)) return serverSortable(own);
  }
  return false;
}

/** Whitespace before `offset` on its line, when nothing else stands there. */
function ownLineIndent(text: string, offset: number): string | undefined {
  const lead = text.slice(text.lastIndexOf("\n", offset - 1) + 1, offset);
  return /^[ \t]*$/.test(lead) ? lead : undefined;
}

/** The edits that write `site` in its paged form, or undefined when there is no
 *  form to write: the table filters in the browser, which a server-paged table cannot. */
export function pagedFormEdits(site: UnpagedTable): PagedFormEdit[] | undefined {
  const { table, rows, of, read, data, aggregate } = site;
  const host = stateHost(table);
  const root = host && AstUtils.findRootNode(host).$cstNode;
  if (!host || !root || entry(table, "filter")) return undefined;
  const text = root.root.fullText;
  const state = stateNames(host, aggregate);
  const edits: PagedFormEdit[] = [];
  const insert = (at: number, added: string) => edits.push({ start: at, end: at, text: added });

  if (!writeState(host, state, text, insert)) return undefined;

  // The read, fed by the state, so a pager or header click fetches again.
  const last = read.suffixes[read.suffixes.length - 1]!;
  if (!isMemberSuffix(last) || !read.$cstNode || !of.$cstNode) return undefined;
  const written = read.$cstNode.text;
  const args =
    last.member === "all"
      ? `${state.page}, ${PAGE_SIZE}, ${state.key}, ${state.dir}`
      : `page: ${state.page}, pageSize: ${PAGE_SIZE}, sortKey: ${state.key}, sortDir: ${state.dir}`;
  edits.push({
    start: read.$cstNode.offset,
    end: read.$cstNode.end,
    text: `${last.call ? written.slice(0, written.lastIndexOf("(")) : written}(${args})`,
  });
  const ofIndent = ownLineIndent(text, of.$cstNode.offset);
  insert(of.$cstNode.end, ofIndent === undefined ? ", paged: true" : `,\n${ofIndent}paged: true`);

  // `data:` now binds the page, so every reader of its rows reads `.items`.
  for (const node of AstUtils.streamAst(data.body as AstNode)) {
    if (!isNameRef(node) || node.name !== data.param || !node.$cstNode) continue;
    if (binderOf(node, data.param) !== data) continue;
    const chain = node.$container;
    const first =
      isPostfixChain(chain) && node.$containerProperty === "head" ? chain.suffixes[0] : undefined;
    if (isMemberSuffix(first) && (first.member === "items" || PAGED_META.has(String(first.member))))
      continue;
    insert(node.$cstNode.end, ".items");
  }

  const controls =
    `page: ${state.page}, sortKey: ${state.key}, sortDir: ${state.dir}, ` +
    `serverPaged: true, totalPages: ${data.param}.totalPages`;
  if (!rows.$cstNode) return undefined;
  const indent = ownLineIndent(text, rows.$cstNode.offset);
  insert(rows.$cstNode.end, indent === undefined ? `, ${controls}` : `,\n${indent}${controls}`);

  for (const { value: column } of table.entries) {
    if (!isBuilderCall(column) || column.type !== "Column") continue;
    if (entry(column, "sortable") || entry(column, "field")) continue;
    const accessor = column.entries.find((c) => !c.name && isLambda(c.value))?.value;
    const field = isLambda(accessor) ? columnField(accessor) : undefined;
    const end = column.entries[column.entries.length - 1]?.$cstNode?.end;
    if (field && end !== undefined && sortsBy(aggregate, field))
      insert(end, `, sortable: true, field: "${field}"`);
  }
  return edits;
}

/** Declare the state: into the host's `state` block, else a block of its own
 *  before the body.  False when the host has no body to put it before. */
function writeState(
  host: Page | Component,
  names: { page: string; key: string; dir: string },
  text: string,
  insert: (at: number, added: string) => void,
): boolean {
  const fields = [
    `${names.page}: int = 1`,
    `${names.key}: string = ""`,
    `${names.dir}: string = "asc"`,
  ];
  const block = hostMembers(host).find((m) => isStateBlock(m) && m.fields.length > 0);
  if (isStateBlock(block)) {
    const last = block.fields[block.fields.length - 1]?.$cstNode;
    if (!last) return false;
    const indent = ownLineIndent(text, last.offset);
    const comma = /^\s*,/.exec(text.slice(last.end));
    const first = block.fields[0]?.$cstNode;
    const commas = !!comma || (!!first && /^\s*,/.test(text.slice(first.end)));
    const between = `${commas ? "," : ""}${indent === undefined ? " " : `\n${indent}`}`;
    insert(last.end, between + fields.join(between));
    return true;
  }
  const body = isPage(host)
    ? host.props.find((p) => p.$type === "BodyProp")?.$cstNode?.offset
    : host.$cstNode && bodyKeyword(host, text);
  if (body === undefined) return false;
  const indent = ownLineIndent(text, body);
  const commas = /,\s*$/.test(text.slice(0, body)) ? "," : "";
  insert(
    body,
    `state { ${fields.join(", ")} }${commas}${indent === undefined ? " " : `\n${indent}`}`,
  );
  return true;
}

/** Where a component's `body:` clause starts. */
function bodyKeyword(host: Component, text: string): number | undefined {
  const at = host.body?.$cstNode?.offset;
  const key = at === undefined ? null : /body\s*:\s*$/.exec(text.slice(0, at));
  return key?.index;
}

/** `edits` applied to the slice of the document that starts at `from`. */
export function applyPagedForm(
  slice: string,
  from: number,
  edits: readonly PagedFormEdit[],
): string {
  // Edits at one offset keep their order: an inner node's text ends first.
  const ordered = edits.map((e, i) => ({ ...e, i })).sort((a, b) => a.start - b.start || a.i - b.i);
  let out = "";
  let at = 0;
  for (const e of ordered) {
    out += slice.slice(at, e.start - from) + e.text;
    at = e.end - from;
  }
  return out + slice.slice(at);
}
