// Rewrites the aggregate-shaped reads and awaited calls of a ui model (`ShopApi.Customer.all`,
// `ShopApi.Product.byId(id)`) into the api
// reads the reference pair (React on the shadcn pack) renders (`ShopApi.listCustomer()`,
// `ShopApi.getProductById(id: id)`).  A model shared across frontends keeps its
// aggregate-shaped reads for every other target; this is applied only to the reference pair's.

import { BUILTIN_MULTI_WORD_OPERATIONS } from "../../src/macros/stdlib/builtin-operation-names.js";
import { bindUiApis } from "./bind-ui-apis.js";
import { livePages } from "./live-pages.js";

const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** An operation's call: a multi-word one goes by itself, as `has handlers` names it
 *  (`operationBaseName`; no model here has two of one name). */
const operationCall = (op: string, agg: string): string =>
  /[a-z0-9][A-Z]|_/.test(op) && !BUILTIN_MULTI_WORD_OPERATIONS.has(op) ? op : `${op}${agg}`;

/** The list operation's paging arguments, in the order `.all(…)` takes them. */
const PAGE_ARGS = ["page", "pageSize", "sortKey", "sortDir"];

/** A form names the api's write instead of the aggregate; `apiOf` is the api that routes it. */
function apiForms(src: string, apiOf: (declaration: string) => string): string {
  return src
    .replace(
      /\b(CreateForm|DestroyForm)(\s*[({]\s*)of:\s*(\w+)/g,
      (_m, form: string, open: string, agg: string) =>
        `${form}${open}${apiOf(agg)}.${form === "CreateForm" ? "create" : "destroy"}${agg}`,
    )
    .replace(
      /\b(WorkflowForm)(\s*[({]\s*)runs:\s*(\w+)/g,
      (_m, form: string, open: string, wf: string) =>
        `${form}${open}${apiOf(wf)}.start${upper(wf)}`,
    )
    .replace(
      /\b(OperationForm)(\s*[({]\s*)of:\s*(\w+),\s*op:\s*(\w+)/g,
      (_m, form: string, open: string, agg: string, op: string) =>
        `${form}${open}${apiOf(agg)}.${operationCall(op, agg)}`,
    );
}

export function apiReads(src: string, whole: string = src): string {
  const declared = [...whole.matchAll(/\bapi\s+(\w+)\s+(?:has\b|\{)/g)].map((m) => m[1]!);
  // A fragment whose model is elsewhere names its api at the root of a read.
  const roots = [...src.matchAll(/(?<![\w.])([A-Z]\w*)(?=\.[A-Z]\w*\.[a-z])/g)].map((m) => m[1]!);
  const apis = [...new Set(declared.length > 0 ? declared : roots)];
  const named = apis.filter((a) => new RegExp(`(?<![\\w.])${a}\\.`).test(src));
  const first = named[0] ?? declared[0];
  if (first === undefined) return src;
  // The api over the subdomain that declares a form's aggregate or workflow.
  const apiOf = (declaration: string): string => {
    for (const m of whole.matchAll(/\bapi\s+(\w+)\s+has\s+routes\(of:\s*(\w+)\)/g)) {
      const at = new RegExp(`\\b(?:subdomain|context)\\s+${m[2]}\\b[^{]*\\{`).exec(whole);
      if (!at) continue;
      const open = at.index + at[0].length - 1;
      const body = whole.slice(open, blockEnd(whole, open));
      if (new RegExp(`\\b(?:aggregate|workflow)\\s+${declaration}\\b`).test(body)) return m[1]!;
    }
    return first;
  };
  let out = apiForms(src, apiOf);
  const projections = [...whole.matchAll(/^\s*projection\s+(\w+)\s*\{/gm)].map((m) => m[1]);
  for (const api of named) {
    out = out
      // A projection read, which has no operation of its own.
      .replace(
        new RegExp(`(?<![\\w.])${api}\\.(${projections.join("|") || "(?!)"})\\b`, "g"),
        (_m, name: string) => {
          // A grouped projection answers rows and is routed as `list<Name>`.
          const head = new RegExp(`\\bprojection\\s+${name}\\s*\\{[^}]*\\}`).exec(whole)?.[0] ?? "";
          return `${api}.${/\bgroup\s+by\b/.test(head) ? "list" : "get"}${name}()`;
        },
      )
      // An awaited operation with no arguments of its own, on the page's record.
      .replace(
        new RegExp(`\\bmatch\\s+await\\s+${api}\\.(\\w+)\\.(\\w+)\\(\\)`, "g"),
        (_m, agg: string, op: string) =>
          `match await ${api}.${operationCall(op, upper(agg))}(id: id)`,
      )
      .replace(
        new RegExp(`(?<![\\w.])${api}\\.(\\w+)\\.byId\\((\\w+)\\)`, "g"),
        (_m, agg: string, id: string) => `${api}.get${upper(agg)}ById(id: ${id})`,
      )
      .replace(
        new RegExp(`(?<![\\w.])${api}\\.(\\w+)\\.all\\b(?:\\(([^()]*)\\))?`, "g"),
        (_m, agg: string, args?: string) => {
          const name = upper(agg);
          // The list read takes the declared plural, or the name as written.
          const many = new RegExp(`\\bterm\\s+${name}\\s*\\{[^}]*?\\bplural:\\s*(\\w+)`).exec(
            whole,
          )?.[1];
          // The page a paged table passes, by name.
          const paging = (args ?? "")
            .split(",")
            .map((a) => a.trim())
            .filter(Boolean)
            .map((v, i) => `${PAGE_ARGS[i]}: ${v}`);
          return `${api}.list${many ?? name}(${paging.join(", ")})`;
        },
      )
      .replace(
        new RegExp(`(?<![\\w.])${api}\\.(\\w+)\\.findAllBy(\\w+)\\(([^)]*)\\)`, "g"),
        (_m, agg: string, crit: string, args: string) => {
          // The criterion's parameters name the positional arguments.
          const params = new RegExp(`criterion\\s+${crit}\\(([^)]*)\\)`)
            .exec(whole)?.[1]
            ?.split(",")
            .map((p) => p.split(":")[0]?.trim())
            .filter(Boolean);
          const values = args
            .split(",")
            .map((a) => a.trim())
            .filter(Boolean);
          const named = values.map((v, i) => `${params?.[i] ?? "arg"}: ${v}`).join(", ");
          // The aggregate-shaped read takes no page, and a table over the api's has to:
          // it asks for one page, long enough for an example's rows.
          const page = "page: 1, pageSize: 100";
          return `${api}.list${upper(agg)}By${crit}(${named ? `${named}, ` : ""}${page})`;
        },
      )
      .replace(
        /\b(\w+)\.history\((\w+)\)/g,
        (_m, agg: string, id: string) => `${api}.get${agg}History(id: ${id})`,
      );
  }
  return out;
}

/** A detail link written as a path to a scaffolded page (`"/employees/" + e.id`) names the page
 *  there: only the reference pair's scaffold declares the page's `id` for a link to pass. */
function typedDetailLinks(block: string): string {
  return block.replace(
    /\bto:\s*"\/(\w+)\/"\s*\+\s*([\w.]+)(?=\s*[,}])/g,
    (_m, area: string, id: string) => `to: ${upper(area)}.Detail(${id})`,
  );
}

function blockEnd(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return i;
  }
  return src.length - 1;
}

/** The names of the uis a `platform: web` deployable on the shadcn pack hosts. */
function referencePairUis(src: string): string[] {
  const out: string[] = [];
  for (const head of src.matchAll(/\bdeployable\s+\w+\s*\{/g)) {
    const open = head.index + head[0].length - 1;
    const block = src.slice(open, blockEnd(src, open) + 1);
    if (!/\bplatform:\s*web\b/.test(block)) continue;
    if (!/\bdesign:\s*"?shadcn(?:@v\d+)?"?(?![A-Za-z])/.test(block)) continue;
    const ui = /\bui:\s*(\w+)/.exec(block)?.[1];
    if (ui) out.push(ui);
  }
  return out;
}

/** `src` with the reads of every ui the reference pair hosts written as api reads; the uis other
 *  targets host keep their aggregate-shaped reads.  Unchanged when no ui is on the reference pair. */
export function forReferencePair(src: string): string {
  let out = src;
  let any = false;
  for (const name of new Set(referencePairUis(src))) {
    const head = new RegExp(`\\bui\\s+${name}\\b[^{]*\\{`).exec(out);
    if (!head) continue;
    const open = head.index + head[0].length - 1;
    const close = blockEnd(out, open);
    const block = out.slice(head.index, close + 1);
    const rewritten = typedDetailLinks(apiReads(block, src));
    if (rewritten !== block) any = true;
    out = out.slice(0, head.index) + rewritten + out.slice(close + 1);
  }
  if (!any) return livePages(out);
  // A form that named the aggregate names an api now, which the host binds.
  return livePages(bindUiApis(out.replace(/\bcontext\s+(\w+)\s*\{/g, "context $1 has handlers {")));
}
