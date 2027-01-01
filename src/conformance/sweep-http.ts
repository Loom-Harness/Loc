// The attack sweep's host for a server it reaches only over HTTP: `ddd conform`
// (docs/conformance.md → "The attack sweep").
//
// Such a server has no database the gate may touch, so the state the sweep
// compares is what the seeded tenants' own callers can list, together with the
// values the sweep itself sent when it created a row: a field nobody may read
// is still known by what was written into it.  Two things follow.  Nothing is
// put back after a write, so the sweep attacks the refused callers first and
// deletes last.  And a table nobody can list is not watched; it is reported.
//
// Pure: the caller supplies `fetch` and the tokens.

import { snake } from "../util/naming.js";
import type { SweptDocuments } from "./gate.js";
import type { OpenApiDoc } from "./probes.js";
import type { TokenMinter } from "./run.js";
import {
  type Asker,
  INFRASTRUCTURE,
  type Row,
  SEEN_BY,
  type SweepAnswer,
  type SweepCaller,
  type SweepHost,
  type SweepRequest,
} from "./sweep.js";
import { columnIn, type SweepFacts, type TableFacts } from "./sweep-facts.js";

export interface HttpSweepEnv {
  readonly baseUrl: string;
  readonly openapi: OpenApiDoc;
  readonly facts: SweepFacts;
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly tokens: TokenMinter;
  /** Claims by `user` field → claims by token claim path. */
  readonly toClaims: (claims: Readonly<Record<string, unknown>>) => Record<string, unknown>;
}

/** Why the sweep cannot run over HTTP on this model, or `undefined`.  A caller
 *  enters a tenant by his claim alone (harness contract H3); a model where a
 *  membership row or a named tenant admits him needs rows no route creates. */
export function notSweepable(facts: SweepFacts): string | undefined {
  if (!facts.signIn) return "the deployable signs nobody in, so every caller is the same";
  if (facts.membership)
    return "callers are admitted by a membership row, which the sweep does not create";
  if (facts.tenantSource && facts.tenantSource.kind !== "claim") {
    return `the tenant is named by a ${facts.tenantSource.kind}, and the gate cannot enter one`;
  }
  return undefined;
}

type Json = Record<string, unknown>;

function uploadForm(text: string): FormData {
  const form = new FormData();
  form.append("file", new Blob([text], { type: "text/plain" }), "sweep.txt");
  return form;
}

/** The routes of the reference document and of the server's own, as one
 *  document to attack from.  Where both describe a route the reference's
 *  description is used; the server's own alone tells of a route the compiler's
 *  plan forgot. */
export function mergedDocument(
  reference: OpenApiDoc,
  served: OpenApiDoc | undefined,
): { readonly openapi: OpenApiDoc; readonly documents: SweptDocuments } {
  const routes = (d: OpenApiDoc) =>
    Object.entries(d.paths).flatMap(([path, ops]) =>
      INFRASTRUCTURE.test(path)
        ? []
        : Object.keys(ops)
            .filter((m) => /^(get|post|put|patch|delete)$/.test(m))
            .map((m) => `${m.toUpperCase()} ${path}`),
    );
  if (!served) {
    return { openapi: reference, documents: { served: false, onlyServed: [], onlyReference: [] } };
  }
  const [ours, theirs] = [routes(reference), routes(served)];
  const paths: Record<string, Record<string, Json>> = { ...served.paths };
  for (const [path, ops] of Object.entries(reference.paths))
    paths[path] = { ...paths[path], ...ops };
  return {
    openapi: {
      paths,
      components: { schemas: { ...served.components?.schemas, ...reference.components?.schemas } },
    },
    documents: {
      served: true,
      onlyServed: theirs.filter((r) => !ours.includes(r)),
      onlyReference: ours.filter((r) => !theirs.includes(r)),
    },
  };
}
/** A route that lists rows of a model table. */
interface Listed {
  readonly table: string;
  readonly path: string;
  /** The declaration an item is a row of; `undefined` where the item names none. */
  readonly of: (item: Json) => TableFacts | undefined;
  /** Several declarations share the table, so a row has to say which is its own. */
  readonly shared: boolean;
}

export function httpSweepHost(env: HttpSweepEnv): SweepHost & {
  /** Model tables no list route shows, so a write to them goes unseen. */
  readonly unwatched: readonly string[];
} {
  const base = env.baseUrl.replace(/\/$/, "");
  const lists = listRoutes(env.openapi, env.facts);
  const tokens = new Map<string, string>();
  /** `<table>#<id>` → the fields the sweep sent when it created the row. */
  const written = new Map<string, Row>();
  /** `<table>#<id>` → the row's `SEEN_BY`, fixed when it is first listed. */
  const seenBy = new Map<string, "A" | "B" | undefined>();
  /** Table → the callers whose lists together show every row and field. */
  let readers: Map<string, SweepCaller[]> | undefined;
  let looks = 0;

  const call = async (caller: SweepCaller, req: SweepRequest, signal?: AbortSignal) => {
    const headers: Record<string, string> = { ...req.headers };
    if (caller.claims) {
      let token = tokens.get(caller.name);
      if (!token) {
        token = await env.tokens.mint(env.toClaims(caller.claims));
        tokens.set(caller.name, token);
      }
      headers.authorization = `Bearer ${token}`;
    }
    return env.fetch(base + req.path, {
      method: req.method,
      headers,
      redirect: "manual",
      ...(req.file !== undefined
        ? { body: uploadForm(req.file) }
        : req.body !== undefined
          ? { body: JSON.stringify(req.body) }
          : {}),
      ...(signal ? { signal } : {}),
    });
  };
  const isStream = (res: Response) =>
    (res.headers.get("content-type") ?? "").includes("text/event-stream");

  async function send(caller: SweepCaller, req: SweepRequest): Promise<SweepAnswer> {
    const res = await call(caller, req);
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      headers[k] = v;
    });
    if (isStream(res)) {
      await res.body?.cancel();
      return { status: res.status, headers, body: "", stream: true };
    }
    const body = await res.text();
    remember(req, res.status, body);
    return { status: res.status, headers, body };
  }

  /** `POST …/<table>` that answered an id wrote its body into that row. */
  function remember(req: SweepRequest, status: number, answer: string): void {
    if (req.method !== "POST" || status < 200 || status >= 300 || !isObject(req.body)) return;
    const listed = lists.find((l) => l.path === req.path);
    const of = listed?.of({});
    const made = parse(answer);
    if (!listed || !of || !isObject(made) || typeof made.id !== "string") return;
    written.set(`${listed.table}#${made.id}`, rowOf(listed, of, req.body));
  }

  /** The rows one caller is listed. */
  async function rowsFor(asker: Asker, caller: SweepCaller, l: Listed): Promise<Map<string, Row>> {
    const a = await asker.ask(caller, { method: "GET", path: l.path + newestPage(env.openapi, l) });
    const body = a.status === 200 ? parse(a.body) : undefined;
    const items = Array.isArray(body) ? body : isObject(body) ? body.items : undefined;
    const out = new Map<string, Row>();
    for (const item of Array.isArray(items) ? items : []) {
      if (!isObject(item)) continue;
      const of = l.of(item);
      if (!of) continue;
      const row = rowOf(l, of, item);
      const key = row.id ?? Object.values(row).find((v) => typeof v === "string" && UUID.test(v));
      if (typeof key === "string") out.set(key, row);
    }
    return out;
  }

  return {
    openapi: env.openapi,
    unwatched: env.facts.tables
      .filter((t) => !t.owner.includes(".") && !lists.some((l) => l.table === t.table))
      .map((t) => t.owner),
    random: Math.random,
    send,
    async listen(caller, req) {
      const stop = new AbortController();
      const res = await call(caller, req, stop.signal);
      if (!isStream(res) || !res.body) {
        const text = await res.text();
        return { text: () => text, close: async () => {} };
      }
      let text = "";
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const done = (async () => {
        for (;;) {
          const { value, done: end } = await reader.read();
          if (end) return;
          text += decoder.decode(value, { stream: true });
        }
      })().catch(() => {});
      return {
        text: () => text,
        close: async () => {
          stop.abort();
          await done;
        },
      };
    },
    async snapshot(asker) {
      // Every caller lists every table until the readers are known, and again
      // now and then while seeding fills tables that were empty before.
      const all = readers === undefined || asker.everyone === true || looks++ % 8 === 0;
      // Whoever lists nothing yet may once his tenant has rows: a caller is
      // kept with the one of the other tenant who has the same claims.
      const twin = (c: SweepCaller) => c.name.slice(1);
      const next = new Map<string, SweepCaller[]>();
      const out = new Map<string, Map<string, Row>>();
      await Promise.all(
        [...new Set(lists.map((l) => l.table))].map(async (table) => {
          const rows = new Map<string, Json>();
          const sides = new Map<string, Set<string | null>>();
          const useful: SweepCaller[] = [];
          const from = lists.filter((l) => l.table === table);
          const askers = all ? asker.callers : (readers?.get(table) ?? []);
          // List by list: the one whose items name their type comes first, and a
          // row keeps the type it is first given.
          for (const [l, caller] of from.flatMap((x) => askers.map((c) => [x, c] as const))) {
            let added = false;
            for (const [key, row] of await rowsFor(asker, caller, l)) {
              const known = rows.get(key);
              const side = sides.get(key) ?? new Set();
              if (!side.has(caller.tenant)) added = true;
              sides.set(key, side.add(caller.tenant));
              if (!known) {
                rows.set(key, { ...row });
                continue;
              }
              for (const [c, v] of Object.entries(row)) {
                if (v === null || (known[c] !== null && known[c] !== undefined)) continue;
                known[c] = v;
                added = true;
              }
            }
            if (added && !useful.includes(caller)) useful.push(caller);
          }
          const kept = new Set(useful.map(twin));
          next.set(
            table,
            useful.length > 0 ? asker.callers.filter((c) => kept.has(twin(c))) : [...asker.callers],
          );
          for (const [key, row] of rows) {
            const ref = `${table}#${key}`;
            if (!seenBy.has(ref)) {
              const side = sides.get(key)!;
              seenBy.set(ref, side.size > 1 ? undefined : side.has("A") ? "A" : "B");
            }
            const by = seenBy.get(ref);
            if (by) row[SEEN_BY] = by;
            const sent = written.get(ref);
            for (const [c, v] of Object.entries(sent ?? {})) row[c] ??= v;
            // The route that created a row knows its type better than a list does.
            if (from[0]!.shared && sent) row.kind = sent.kind;
          }
          out.set(table, rows);
        }),
      );
      if (all) readers = next;
      return out;
    },
  };
}

/** The list routes of each model table: `GET …/<table>`, or a workflow's
 *  `GET …/<workflow>/instances`.  The concretes of one hierarchy may share a
 *  table.  The base's list shows them together, each item naming its `type`, to
 *  a caller who may read every concrete; each concrete's own list shows its rows
 *  to whoever may read that one. */
function listRoutes(doc: OpenApiDoc, facts: SweepFacts): Listed[] {
  const gets = Object.keys(doc.paths).filter((p) => doc.paths[p]!.get && !p.includes("{"));
  return facts.tables.flatMap((t) => {
    if (t.owner.includes(".")) return [];
    const wf = /^workflow (.+)$/.exec(t.owner)?.[1];
    const end = wf ? `/${snake(wf)}/instances` : `/${t.table}`;
    const projection = /^projection (.+)$/.exec(t.owner)?.[1];
    const path =
      gets.find((p) => p.endsWith(end)) ??
      (projection ? gets.find((p) => p.endsWith(`/projections/${snake(projection)}`)) : undefined);
    const sharing = facts.tables.filter((x) => x.table === t.table);
    if (sharing.length === 1) {
      return path ? [{ table: t.table, path, of: () => t, shared: false }] : [];
    }
    const own = gets.find((p) => p.endsWith(`/${t.segment}`));
    return [
      ...(path && t === sharing[0]
        ? [
            {
              table: t.table,
              path,
              of: (item: Json) => sharing.find((x) => x.owner === item.type),
              shared: true,
            },
          ]
        : []),
      ...(own ? [{ table: t.table, path: own, of: () => t, shared: true }] : []),
    ];
  });
}

/** The query asking for the largest page, newest rows first: a server used
 *  before holds rows of earlier runs, and where the tenant filter is missing
 *  they would push the sweep's own rows off the page. */
function newestPage(doc: OpenApiDoc, l: Listed): string {
  const params = (doc.paths[l.path]?.get?.parameters ?? []) as Json[];
  const has = (name: string) => params.some((p) => p.name === name);
  const size = params.find((p) => p.name === "pageSize")?.schema as Json | undefined;
  if (!size) return "";
  return `?pageSize=${Number(size.maximum ?? 100)}${has("dir") ? "&dir=desc" : ""}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
/** An answer's item, or a create's body, as a row of `t`.  In a shared table the
 *  sweep tells the declarations apart by the row's `kind`, as the database does. */
const rowOf = (l: Listed, t: TableFacts, o: Json): Row => ({
  ...Object.fromEntries(Object.entries(o).map(([k, v]) => [columnIn(t, k), v])),
  ...(l.shared ? { kind: t.owner } : {}),
});

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
