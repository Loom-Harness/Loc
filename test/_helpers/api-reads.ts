// Rewrites the aggregate-shaped reads and awaited calls of a ui model (`Shop.Customer.all`,
// `Shop.Product.byId(id)`, headed by the ui's api param `Shop: ShopApi`) into the api
// reads the reference pair (React on the shadcn pack) renders (`ShopApi.listCustomer()`,
// `ShopApi.getProductById(id: id)`).  A model shared across frontends keeps its
// aggregate-shaped reads for every other target; this is applied only to the reference pair's.

const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The list operation's paging arguments, in the order `.all(…)` takes them. */
const PAGE_ARGS = ["page", "pageSize", "sortKey", "sortDir"];

/** A form names the api's write instead of the aggregate. */
function apiForms(src: string, api: string): string {
  return src
    .replace(
      /\b(CreateForm|DestroyForm)(\s*[({]\s*)of:\s*(\w+)/g,
      (_m, form: string, open: string, agg: string) =>
        `${form}${open}${api}.${form === "CreateForm" ? "create" : "destroy"}${agg}`,
    )
    .replace(
      /\b(WorkflowForm)(\s*[({]\s*)runs:\s*(\w+)/g,
      (_m, form: string, open: string, wf: string) => `${form}${open}${api}.start${wf}`,
    )
    .replace(
      /\b(OperationForm)(\s*[({]\s*)of:\s*(\w+),\s*op:\s*(\w+)/g,
      (_m, form: string, open: string, agg: string, op: string) =>
        `${form}${open}${api}.${op}${agg}`,
    );
}

export function apiReads(src: string, whole: string = src): string {
  const handles = [...src.matchAll(/\bapi\s+(\w+)\s*:\s*(\w+)\b/g)];
  // A ui with no api param still writes its forms through the model's api.
  if (handles.length === 0) {
    const declared = /\bapi\s+(\w+)\s+(?:has\b|from\b|\{)/.exec(whole)?.[1];
    return declared ? apiForms(src, declared) : src;
  }
  let out = apiForms(src, handles[0]![2]!);
  const projections = [...whole.matchAll(/^\s*projection\s+(\w+)\s*\{/gm)].map((m) => m[1]);
  for (const [, param, api] of handles as unknown as [string, string, string][]) {
    out = out
      // A projection read, which has no operation of its own.
      .replace(
        new RegExp(`\\b${param}\\.(${projections.join("|") || "(?!)"})\\b`, "g"),
        (_m, name: string) => {
          // A grouped projection answers rows and is routed as `list<Name>`.
          const head = new RegExp(`\\bprojection\\s+${name}\\s*\\{[^}]*\\}`).exec(whole)?.[0] ?? "";
          return `${api}.${/\bgroup\s+by\b/.test(head) ? "list" : "get"}${name}()`;
        },
      )
      // An awaited operation with no arguments of its own, on the page's record.
      .replace(
        new RegExp(`\\bmatch\\s+await\\s+${param}\\.(\\w+)\\.(\\w+)\\(\\)`, "g"),
        (_m, agg: string, op: string) => `match await ${api}.${op}${upper(agg)}(id: id)`,
      )
      .replace(
        new RegExp(`\\b${param}\\.(\\w+)\\.byId\\((\\w+)\\)`, "g"),
        (_m, agg: string, id: string) => `${api}.get${upper(agg)}ById(id: ${id})`,
      )
      .replace(
        new RegExp(`\\b${param}\\.(\\w+)\\.all\\b(?:\\(([^()]*)\\))?`, "g"),
        (_m, agg: string, args?: string) => {
          const name = upper(agg);
          // The list read takes the declared plural, or the name as written.
          const many = new RegExp(`\\bterm\\s+${name}\\s*\\{[^}]*?\\bplural:\\s*(\\w+)`).exec(
            whole,
          )?.[1];
          // The page a paged table passes, by name.
          const named = (args ?? "")
            .split(",")
            .map((a) => a.trim())
            .filter(Boolean)
            .map((v, i) => `${PAGE_ARGS[i]}: ${v}`);
          return `${api}.list${many ?? name}(${named.join(", ")})`;
        },
      )
      .replace(
        new RegExp(`\\b${param}\\.(\\w+)\\.findAllBy(\\w+)\\(([^)]*)\\)`, "g"),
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
          return `${api}.list${upper(agg)}By${crit}(${named})`;
        },
      )
      .replace(
        /\b(\w+)\.history\((\w+)\)/g,
        (_m, agg: string, id: string) => `${api}.get${agg}History(id: ${id})`,
      );
  }
  return out;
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
    const rewritten = apiReads(block, src);
    if (rewritten !== block) any = true;
    out = out.slice(0, head.index) + rewritten + out.slice(close + 1);
  }
  return any ? out.replace(/\bcontext\s+(\w+)\s*\{/g, "context $1 has handlers {") : out;
}
