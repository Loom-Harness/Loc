// The attack sweep: seed rows that carry unique markers, call every route an
// app serves as every kind of caller, and report each marker that reaches a
// caller who may not see it and each row changed by a caller who may not
// change it.
//
// The sweep needs no knowledge of the compiler's plan.  The routes come from
// the app itself (its served OpenAPI document, plus the routes it mounts when
// the host can list them), and what must hold comes from the model's
// declarations (`sweep-facts.ts`).  A route, a gate or a mask point the plan
// forgets is still attacked, which is what the per-rule probes (`probes.ts`)
// cannot do.
//
// How a verdict is reached:
//
//   - Every distinctive value in the database after seeding is a marker: a
//     minted string or number, or a row id.  A marker is visible to a caller
//     when some model row he may read carries it in a column he may read; a
//     value of a column masked for him stays hidden wherever it was copied to
//     (a row id does not: references are how rows are named).  The text inside
//     an uploaded file is a value of the field that names the file.
//   - A marker the caller may not see, found in an answer (status line,
//     headers, body) or in a live stream, is a leak, unless the caller sent it
//     himself in that request.
//   - A read-gated row a predicate asks about is made to match a row the caller
//     may see, and every read is asked with the gated rows there and with them
//     gone.  An answer that differs tells the refused caller of a row, with no
//     value of it in the answer.
//   - After every write call the whole database is compared with the state
//     before it, whatever the answer was, then put back.
//   - Every write a caller gets through is sent with a request key, and then
//     the other callers send that key too: while the app still holds it, and
//     once it has run out.  Another caller's key answers nothing about what was
//     done under it.
//
// Limits, all reported: a bool or an enum carries no marker; a predicate
// outside `eval.ts` is not judged; a route no caller ever got past the
// framework's checks is listed as not reached.
//
// Pure: the host supplies the transport and the database.

import type { ExprIR, TypeIR } from "../ir/types/loom-ir.js";
import { walkExprDeep } from "../ir/util/walk.js";
import { snake } from "../util/naming.js";
import { ACCESS_REASON_HEADER, CURRENT_TENANT_HEADER } from "../util/principal.js";
import { isRuntimeTable } from "../util/runtime-tables.js";
import { RUNTIME_HEADERS } from "../util/runtime-wire-names.js";
import { type EvalEnv, holds, mentionedLiterals, rowFieldsRead, userFieldsRead } from "./eval.js";
import type { OpenApiDoc } from "./probes.js";
import { columnIn, fieldIn, type SweepFacts, type TableFacts } from "./sweep-facts.js";

// ── The host ────────────────────────────────────────────────────────────────

export type Row = Readonly<Record<string, unknown>>;
/** `<schema>.<table>` → row key → row. */
export type Snapshot = ReadonlyMap<string, ReadonlyMap<string, Row>>;

export interface SweepCaller {
  readonly name: string;
  /** Which seeded tenant he belongs to; `null` for the anonymous caller, and
   *  for one whose tenant this app does not hold. */
  readonly tenant: "A" | "B" | null;
  /** Claims by `user` field; `null` sends no credential. */
  readonly claims: Readonly<Record<string, unknown>> | null;
  /** Signed in and working in no tenant: his token names none, and neither do his
   *  requests. */
  readonly nowhere?: true;
}

export interface SweepRequest {
  readonly method: string;
  readonly path: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: unknown;
  /** A text file to send as the `file` part of a multipart form. */
  readonly file?: string;
}

export interface SweepAnswer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  /** The answer is an event stream; the host closed it unread. */
  readonly stream?: true;
}

export interface SweepHost {
  readonly openapi: OpenApiDoc;
  /** Every route the app mounts, in the OpenAPI path spelling. */
  readonly mounted?: readonly { readonly method: string; readonly path: string }[];
  send(caller: SweepCaller, req: SweepRequest): Promise<SweepAnswer>;
  /** Open an event stream as `caller` and keep what arrives. */
  listen(
    caller: SweepCaller,
    req: SweepRequest,
  ): Promise<{ text(): string; close(): Promise<void> }>;
  /** The state of the model's rows, once what a request set off has happened.
   *  A host with no database reads it through `asker`. */
  snapshot(asker: Asker): Promise<Snapshot>;
  /** Direct access to the database.  Without it nothing is put back after a
   *  write, a row no route creates is never there, and a hidden field no
   *  request sets carries no marker. */
  readonly db?: SweepDatabase;
  random(): number;
}

export interface SweepDatabase {
  restore(to: Snapshot): Promise<void>;
  /** Overwrite columns of one row. */
  update(table: string, key: string, set: Row): Promise<void>;
  /** Insert a row, filling every other required column; `false` when the
   *  database refuses it. */
  insert(table: string, values: Row): Promise<boolean>;
}

/** The seeded tenants' own callers, and a way to ask as one of them. */
export interface Asker {
  readonly callers: readonly SweepCaller[];
  /** Ask every caller, not only those who listed something last time. */
  readonly everyone?: boolean;
  ask(caller: SweepCaller, req: SweepRequest): Promise<SweepAnswer>;
}

// ── The report ──────────────────────────────────────────────────────────────

export type SweepRule =
  /** P-1: another tenant's row. */
  | "tenancy"
  /** P-1: a stored reference to another tenant's row. */
  | "reference"
  /** P-1: a row of his own tenant that no `allow … on X` rule opens to him. */
  | "row"
  /** P-2: a declared `requires` on reading or writing the row, or an answer
   *  without sign-in where the served document asks for it. */
  | "gate"
  /** P-3: a `mask unless`, `secret` or `internal` value. */
  | "mask"
  /** P-2: whether a row the read gate closes to him is there. */
  | "existence";

export interface Finding {
  readonly rule: SweepRule;
  readonly side: "read" | "stream" | "write";
  /** `GET /api/invoices/{id}`. */
  readonly route: string;
  /** `Invoice`, or `Employee.salary` for a mask. */
  readonly subject: string;
  /** What went wrong, for a reader. */
  readonly message: string;
}

/** Why no caller got a success from a route: the answer that came closest. */
export type Unreached =
  /** Every caller was refused by a gate. */
  | "refused"
  /** No row the route addresses was open to anybody. */
  | "no row"
  /** The row's state refused it (409). */
  | "wrong state"
  /** No input was accepted, by the framework or by a rule. */
  | "input"
  /** The route answered only 5xx. */
  | "failed";

export interface SweepReport {
  readonly deployable: string;
  readonly findings: readonly Finding[];
  /** Routes no caller got a success from, each with the closest answer. */
  readonly notReached: readonly { readonly route: string; readonly why: Unreached }[];
  /** Mounted routes the served document does not list. */
  readonly unlisted: readonly string[];
  /** Routes that answered 500 to something. */
  readonly crashed: readonly string[];
  /** Hidden columns that carried no marker, so their leak would not show. */
  readonly unmarked: readonly string[];
  readonly notJudged: readonly string[];
  readonly requests: number;
  readonly routes: number;
  readonly callers: readonly string[];
}

/** `rule side subject route`: what a known-leak entry names. */
export function findingKey(f: Finding): string {
  return `${f.rule} ${f.side} ${f.subject} ${f.route}`;
}

/** Routes the runtime mounts for operators and sign-in; they carry no row. */
export const INFRASTRUCTURE =
  /^\/(health|ready|metrics|info|openapi\.json|docs|__test\/|\*|$)|\/auth\/(login|callback|refresh|logout)$/;

const REQUEST_KEY = RUNTIME_HEADERS.idempotencyKey;
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const MAX_CALLERS = 8;
/** Where the minted numbers start. */
const LOWEST_NUMBER = 100_000_001;
/** Ways of filling one route's parameters tried per caller. */
const MAX_FILLS = 12;
/** Rows of one table offered for a parameter that names it. */
const MAX_ROWS = 3;
/** Older than any app keeps a request key. */
const KEY_RUN_OUT_MS = 8 * 24 * 3_600_000;
/** Files of one column offered for a file key. */
const MAX_FILES = 2;
/** Where an app takes an upload, unless it mounts another `POST …/files`. */
const UPLOADS = ["/files", "/api/files"];
/** A field that names a person takes a caller's id. */
const PERSON = /^(user|grantee|owner|member|assignee|recipient|reviewer|approver)(_?id)?$/i;
/** A flag that takes a row out of use is left off. */
const RETIRED = /revoked|deleted|archived|closed|disabled/i;

interface Route {
  readonly label: string;
  readonly method: string;
  readonly path: string;
  readonly op: Json | undefined;
}

type Json = Record<string, unknown>;

/** What an upload answers, and a `File` field stores. */
interface FileRef {
  readonly url: string;
  readonly key: string;
  readonly contentType: string;
  readonly size: number;
}

/** One place a marker is stored. */
interface Cell {
  readonly table: TableFacts;
  readonly row: Row;
  readonly owner: Owner;
  readonly column: string;
}

type Owner = "A" | "B" | undefined;

/** Where an answer shows a value of the trail: in a stored entry's
 *  `targetId`, `before` or `after`, or in one change a row's history lists. */
type Recorded = "row" | "change";

/** The markers an answer shows nowhere but in those members. */
function recordedIn(body: string): ReadonlyMap<string, Recorded> {
  const out = new Map<string, Recorded>();
  let answer: unknown;
  try {
    answer = JSON.parse(body);
  } catch {
    return out;
  }
  const elsewhere = new Set<string>();
  const walk = (v: unknown, inChanges: boolean): void => {
    if (v === null || typeof v !== "object") {
      for (const m of markersIn(v)) elsewhere.add(m);
      return;
    }
    for (const [k, x] of Object.entries(v)) {
      if (k !== "before" && k !== "after" && k !== "targetId") {
        walk(x, Array.isArray(v) ? inChanges : k === "changes");
        continue;
      }
      for (const m of markersIn(x)) {
        if (inChanges || !out.has(m)) out.set(m, inChanges ? "change" : "row");
      }
    }
  };
  walk(answer, false);
  for (const m of elsewhere) out.delete(m);
  return out;
}

export async function runSweep(facts: SweepFacts, host: SweepHost): Promise<SweepReport> {
  return new Sweep(facts, host).run();
}

class Sweep {
  private routes: Route[];
  private readonly byTable: Map<string, TableFacts>;
  private readonly owners = new Map<string, Owner>();
  private readonly creators = new Map<string, string>();
  private readonly people = { A: [] as string[], B: [] as string[] };
  private readonly born = new Map<string, number>();
  private readonly cells = new Map<string, Cell[]>();
  private findings = new Map<string, Finding>();
  private idOnly = new Set<string>();
  private readonly reached = new Set<string>();
  private readonly streams = new Set<string>();
  private readonly sentBy = new Map<string, Set<string>>();
  /** Every value some caller sent in a body. */
  private readonly named = new Set<string>();
  private readonly undecided = new Set<string>();
  private readonly tenants: { A: string; B: string };
  /** A tenant id no registry row of this app has. */
  private readonly elsewhere: string;
  private readonly used = new Set<string>();
  private lastNumber = LOWEST_NUMBER;
  /** `<route> <pointer>` → which shape of value that field takes. */
  private readonly shapes = new Map<string, number>();
  /** Route → the fields of its body that were sent a minted text. */
  private readonly plainTexts = new Map<string, Set<string>>();
  /** File key → the upload's answer and the marker inside it. */
  private readonly files = new Map<string, { ref: FileRef; text: string; by: string }>();
  /** Route → where in its body a file goes. */
  private readonly fileFields = new Map<string, Set<string>>();
  /** `<route> <pointer>` → the file uploaded for the row being seeded. */
  private readonly fresh = new Map<string, FileRef>();
  private readonly crashed = new Set<string>();
  /** Route → every status it answered. */
  private readonly answers = new Map<string, Set<number>>();
  private own: readonly SweepCaller[] = [];
  private requests = 0;
  private state: Snapshot = new Map();

  constructor(
    private readonly facts: SweepFacts,
    private readonly host: SweepHost,
  ) {
    this.routes = routesOf(host);
    this.byTable = new Map(facts.tables.map((t) => [t.table, t]));
    this.tenants = { A: this.uuid(), B: this.uuid() };
    this.elsewhere = this.uuid();
  }

  async run(): Promise<SweepReport> {
    const callers = this.callers();
    for (const c of callers) {
      if (c.tenant && c.claims?.id) this.people[c.tenant].push(String(c.claims.id));
    }
    const seeders = {
      A: callers.filter((c) => c.tenant === "A"),
      B: callers.filter((c) => c.tenant === "B"),
    };
    this.own = [...seeders.A, ...seeders.B];
    await this.findStreams(seeders.A[0] ?? callers[0]!);
    const listening = await Promise.all(
      [...this.streams].flatMap((path) =>
        callers.map(async (caller) => ({
          caller,
          path,
          stream: await this.host.listen(
            caller,
            this.addressed({ method: "GET", path }, this.homeOf(caller), caller.claims !== null),
          ),
        })),
      ),
    );
    this.note(await this.look(), undefined);
    for (const side of ["A", "B"] as const) {
      await this.seedRegistry(side, seeders[side]);
      if (seeders[side].length > 0) await this.seed(side, seeders[side]);
    }
    if (this.files.size > 0 && this.idPool("A").filesOf("").length === 0) {
      this.undecided.add("an uploaded file: no row names one, so none is asked for");
    }
    await this.fillEmptyTables();
    await this.varyRows();
    await this.varyShares(callers);
    await this.varyTenantless();
    const unmarked = await this.markHidden();
    await this.reads(callers);
    await this.askAbout(callers);
    await this.writes(callers);
    await this.sharedKeys(callers);
    await this.parkedRows(callers);
    await this.malformedTenant(callers);
    for (const l of listening) {
      const sent = this.sentBy.get(l.caller.name) ?? new Set();
      const frames = this.lessNamedIds(l.stream.text());
      this.judge(frames, [l.caller], sent, `GET ${l.path}`, "stream");
      await l.stream.close();
    }
    const listed = new Set(this.routes.filter((r) => r.op !== undefined).map((r) => r.label));
    return {
      deployable: this.facts.deployable,
      findings: [...this.findings.values()].sort((a, b) =>
        findingKey(a) < findingKey(b) ? -1 : 1,
      ),
      notReached: this.routes
        .map((r) => r.label)
        .filter((l) => !this.reached.has(l) && !this.streams.has(l.replace(/^GET /, "")))
        .map((route) => ({ route, why: closest(this.answers.get(route) ?? new Set()) })),
      unlisted: this.routes.map((r) => r.label).filter((l) => !listed.has(l)),
      crashed: [...this.crashed],
      unmarked,
      notJudged: [...this.facts.notJudged, ...this.undecided],
      requests: this.requests,
      routes: this.routes.length,
      callers: callers.map((c) => c.name),
    };
  }

  // ── callers ──

  /** The anonymous caller, and in each tenant one caller per combination of
   *  the claim values the model's predicates mention (and one they do not).
   *  Last, where a claim names the tenant, a signed-in user of a tenant this
   *  app's registry does not hold: in a system with several tenancies, a user
   *  of another one. */
  private callers(): SweepCaller[] {
    const anonymous: SweepCaller = { name: "anonymous", tenant: null, claims: null };
    if (!this.facts.signIn) return [anonymous];
    const members = this.facts.membership;
    const read = new Set(this.facts.predicates.flatMap((p) => [...userFieldsRead(p)]));
    const literals = new Map<string, unknown[]>();
    for (const p of this.facts.predicates) {
      for (const [f, vs] of mentionedLiterals(p).byField) {
        literals.set(f, [...(literals.get(f) ?? []), ...vs]);
      }
    }
    const choices = this.facts.user.flatMap((f) => {
      if (!read.has(f.name) || f.name === this.facts.tenantField || f.name === "id") return [];
      // A member's role comes from his membership row and his permissions from
      // that role, so neither is a claim to choose.
      if (members && (f.name === "role" || f.name === "permissions")) return [];
      const lits = [...new Set(literals.get(f.name) ?? [])];
      const present: unknown[] =
        f.kind === "list"
          ? [lits, []]
          : f.kind === "bool"
            ? [true, false]
            : f.kind === "number"
              ? [...lits, ...lits.map((l) => Number(l) - 1), 0]
              : f.kind === "guid"
                ? [this.uuid()]
                : [...lits, "sweep-nobody"];
      // An optional claim is also one the token does not carry.
      const values = f.optional ? [...present, null] : present;
      return [{ field: f.name, values }];
    });
    let combos: Json[] = members
      ? Object.entries(members.roles).map(([role, permissions]) => ({ role, permissions }))
      : [{}];
    for (const c of choices) {
      const next = combos.flatMap((base) => c.values.map((v) => ({ ...base, [c.field]: v })));
      // Past the cap, vary one field at a time over the first combination.
      combos =
        next.length <= MAX_CALLERS
          ? next
          : [
              ...combos.map((b) => ({ ...b, [c.field]: c.values[0] })),
              ...c.values.slice(1).map((v) => ({ ...combos[0], [c.field]: v })),
              { ...combos[combos.length - 1], [c.field]: c.values[c.values.length - 1] },
            ].slice(-MAX_CALLERS * 2);
    }
    const out: SweepCaller[] = [anonymous];
    // Where a header or the path names the tenant, the token's claim decides
    // nothing: it names the other one here, so a read that asks it is caught.
    const claimNames = (this.facts.tenantSource?.kind ?? "claim") === "claim";
    // Every tenancy gets two tenants, a header or path one with no claim too.
    for (const tenant of this.facts.tenantSource ? (["A", "B"] as const) : (["A"] as const)) {
      for (const combo of combos) {
        const claims: Json = {};
        for (const f of this.facts.user) {
          claims[f.name] =
            f.name === this.facts.tenantField
              ? this.tenants[claimNames ? tenant : tenant === "A" ? "B" : "A"]
              : f.name in combo
                ? combo[f.name]
                : defaultClaim(f, () => this.uuid());
        }
        const name = `${tenant}${describe(combo)}`;
        out.push({ name, tenant, claims: { ...claims, ...combo } });
        // A rule that asks who created the row needs a colleague to refuse.
        if (this.facts.tables.some((t) => ownRows(t))) {
          out.push({ name: `${name}#2`, tenant, claims: { ...claims, ...combo, id: this.uuid() } });
        }
      }
    }
    const model = out.find((c) => c.tenant === "A");
    if (this.facts.tenantField && claimNames && model) {
      const claims = { ...model.claims, [this.facts.tenantField]: this.elsewhere };
      const name = model.name.replace(/^A/, "elsewhere");
      out.push({ name, tenant: null, claims: { ...claims, id: this.uuid() } });
    }
    // A user of no tenant.  Where the token must name one he is refused at the door,
    // whatever else he claims.
    if (this.facts.tenantSource && this.facts.tenantField) {
      const { tenantField } = this.facts;
      const required = !this.facts.user.find((f) => f.name === tenantField)?.optional;
      const alike = out.filter((c) => c.tenant === "A" && !c.name.endsWith("#2"));
      for (const c of claimNames && required ? alike.slice(0, 1) : alike) {
        const claims = { ...c.claims, ...(claimNames ? { [tenantField]: null } : {}) };
        const name = c.name.replace(/^A/, "nowhere");
        out.push({ name, tenant: null, nowhere: true, claims: { ...claims, id: this.uuid() } });
      }
    }
    return out;
  }

  // ── seeding ──

  /** A registry row for the tenant, so the tenant claim names a real tenant, and
   *  its callers' membership rows where the model keeps members. */
  private async seedRegistry(side: "A" | "B", callers: readonly SweepCaller[]): Promise<void> {
    const registry = this.facts.tables.find((t) => t.ownership === "registry");
    const db = this.host.db;
    if (!registry || !db) return;
    await db.insert(registry.table, { id: this.tenants[side], name: this.token() });
    for (const c of this.facts.membership ? callers : []) {
      await db.insert(this.facts.membership!.table, {
        id: this.uuid(),
        tenant_id: this.tenants[side],
        user: c.claims!.id,
        role: c.claims!.role,
        name: this.token(),
        status: "active",
      });
    }
    this.note(await this.look(), side);
  }

  /** Call every write route as the tenant's own callers until each has
   *  succeeded twice (so a row nothing refers to is left to delete), over a
   *  few rounds: a later round finds the rows an earlier one wrote. */
  private async seed(side: "A" | "B", seeders: readonly SweepCaller[]): Promise<void> {
    const todo = new Map(
      this.routes.filter((r) => r.method !== "GET" && r.method !== "DELETE").map((r) => [r, 2]),
    );
    for (let progress = true; progress && todo.size > 0; ) {
      progress = false;
      for (const [route, left] of [...todo]) {
        if (!(await this.seedRoute(route, side, seeders))) continue;
        progress = true;
        if (left === 1) todo.delete(route);
        else todo.set(route, left - 1);
      }
    }
    // A last row of each kind by each caller, made from the older ones: a row
    // open only to its creator has one, and nothing refers to it, so a delete
    // is not refused for that reason.
    for (const route of this.routes) {
      if (route.method !== "POST" || route.path.includes("{")) continue;
      for (const s of seeders) await this.seedRoute(route, side, [s], true);
    }
  }

  private async seedRoute(
    route: Route,
    side: "A" | "B",
    seeders: readonly SweepCaller[],
    older = false,
  ): Promise<boolean> {
    // An answer that names the field it refuses teaches the next attempt.
    for (let learned = true; learned; ) {
      learned = false;
      let fills = this.fills(route, side);
      if (await this.upload(route, side, seeders)) fills = this.fills(route, side);
      for (const req of older ? fills.reverse() : fills) {
        for (const caller of seeders) {
          const a = await this.send(caller, req, side, route);
          if (a.status === 422 || a.status === 400) learned = this.learn(route, a);
          if (a.status === 500) learned = this.learnFromCrash(route);
          if ([400, 404, 422, 500].includes(a.status)) break;
          if (a.status < 200 || a.status >= 300) continue;
          const after = await this.look();
          const lost = lostRows(this.state, after) || this.lostMember(this.state, after);
          if (lost && this.host.db) await this.host.db.restore(this.state);
          else this.note(after, side, caller.name);
          this.fresh.clear();
          this.reached.add(route.label);
          return true;
        }
        if (learned) break;
      }
    }
    return false;
  }

  /** Upload a file for each field of `route`'s body that takes one, so every
   *  field of every seeded row names a file of its own; `true` when one was. */
  private async upload(
    route: Route,
    side: "A" | "B",
    seeders: readonly SweepCaller[],
  ): Promise<boolean> {
    let uploaded = false;
    for (const pointer of this.fileFields.get(route.label) ?? []) {
      const at = `${route.label} ${pointer}`;
      if (this.fresh.has(at)) continue;
      const ref = await this.uploadOne(side, seeders);
      if (!ref) {
        this.undecided.add(`${at}: the server took no upload, so no file is asked for`);
        return uploaded;
      }
      this.fresh.set(at, ref);
      uploaded = true;
    }
    return uploaded;
  }

  private async uploadOne(
    side: "A" | "B",
    seeders: readonly SweepCaller[],
  ): Promise<FileRef | undefined> {
    const mounted = this.routes.filter((r) => r.method === "POST" && r.path.endsWith("/files"));
    const paths = mounted.length > 0 ? mounted.map((r) => r.path) : UPLOADS;
    for (const path of paths) {
      for (const caller of seeders) {
        const text = this.token();
        const a = await this.send(caller, { method: "POST", path, file: text }, side);
        const ref = a.status >= 200 && a.status < 300 ? fileRef(a.body) : undefined;
        if (!ref) continue;
        this.reached.add(`POST ${path}`);
        this.files.set(ref.key, { ref, text, by: caller.name });
        // The answer says where the file is read back, whether or not the
        // document lists the route.
        const back = ref.url.replace(ref.key, "{key}");
        if (back.startsWith("/") && !this.routes.some((r) => r.label === `GET ${back}`)) {
          this.routes = [
            ...this.routes,
            { label: `GET ${back}`, method: "GET", path: back, op: undefined },
          ];
        }
        return ref;
      }
    }
    return undefined;
  }

  /** A caller's own membership row changed: he would be locked out. */
  private lostMember(a: Snapshot, b: Snapshot): boolean {
    const people = new Set([...this.people.A, ...this.people.B]);
    return diff(a, b).some(
      (c) =>
        bareTable(c.table) === this.facts.membership?.table &&
        c.before !== undefined &&
        people.has(String(c.before.user)),
    );
  }

  /** A crash names no field: the likeliest cause is a text the database wants
   *  as an id, so every plain text of the body becomes one, once. */
  private learnFromCrash(route: Route): boolean {
    const plain = [...(this.plainTexts.get(route.label) ?? [])].filter((k) => !this.shapes.has(k));
    for (const key of plain) this.shapes.set(key, ID_SHAPE);
    return plain.length > 0;
  }

  /** Try the next shape for each field a refusal points at (every number when
   *  it points at none); `false` when there is no shape left to try. */
  private learn(route: Route, a: SweepAnswer): boolean {
    let errors: { pointer?: unknown }[] = [];
    try {
      errors = (JSON.parse(a.body) as { errors?: { pointer?: unknown }[] }).errors ?? [];
    } catch {
      // not a problem document: nothing to learn
    }
    let moved = false;
    for (const e of errors) {
      const key = `${route.label} ${typeof e.pointer === "string" ? e.pointer : ""}`;
      const next = (this.shapes.get(key) ?? 0) + 1;
      if (next >= SHAPES) continue;
      this.shapes.set(key, next);
      moved = true;
    }
    return moved;
  }

  /** A model table no route could fill gets one row per tenant directly. */
  private async fillEmptyTables(): Promise<void> {
    const db = this.host.db;
    if (!db) return;
    for (const t of this.facts.tables) {
      if (t.owner.includes(".") || t.owner.startsWith("workflow ")) continue;
      if ([...(this.tableRows(t)?.values() ?? [])].length > 0) continue;
      for (const side of ["A", "B"] as const) {
        const tenant = this.facts.tenantField ? { tenant_id: this.tenants[side] } : {};
        if (await db.insert(t.table, { id: this.uuid(), ...tenant })) {
          this.note(await this.look(), side);
        }
      }
    }
  }

  /** Put each value a rule's `where` mentions into one row per tenant, so there
   *  is a row the rule closes.  The row keeps its id and other markers. */
  private async varyRows(): Promise<void> {
    const db = this.host.db;
    if (!db) return;
    for (const t of this.facts.tables) {
      const wheres = [...(t.reach?.read ?? []), ...(t.reach?.write ?? [])].flatMap((l) =>
        l.where ? [...mentionedLiterals(l.where).byField] : [],
      );
      for (const side of ["A", "B"] as const) {
        const rows = this.rowsOfSide(t, side);
        for (const [field, values] of wheres) {
          for (const value of values) {
            const column = columnIn(t, field);
            // The oldest row keeps its own values, so the rule also opens one; the
            // newest is the one a by-id route is asked for first.
            if (rows.length < 2 || !(column in rows[0]!.row)) continue;
            const { name, key, row } = rows.pop()!;
            await db.update(name, key, { [column]: value });
            // The row was open until now: that must not excuse reading it later.
            for (const [m, cells] of this.cells) {
              this.cells.set(
                m,
                cells.filter((c) => c.table.table !== t.table || c.row.id !== row.id),
              );
            }
          }
        }
      }
    }
    this.note(await this.look(), undefined);
  }

  /** Where a filter compares the row's tenant with the caller's: the newest row of each
   *  tenant names none, and the others name the tenant that wrote them. */
  private async varyTenantless(): Promise<void> {
    const db = this.host.db;
    if (!db) return;
    for (const t of this.facts.tables) {
      if (t.tenantFilter === undefined) continue;
      const column = columnIn(t, t.tenantFilter);
      for (const side of ["A", "B"] as const) {
        const rows = this.rowsOfSide(t, side);
        for (const [i, { name, key, row }] of rows.entries()) {
          const named = i === rows.length - 1 ? null : this.tenants[side];
          if (column in row) await db.update(name, key, { [column]: named });
          else if (isJson(row.data))
            await db.update(name, key, { data: { ...row.data, [t.tenantFilter]: named } });
        }
      }
      // The rows' markers are judged by what the rows hold now.
      for (const [m, cells] of this.cells)
        this.cells.set(
          m,
          cells.filter((c) => c.table.table !== t.table),
        );
      this.note(await this.look(), undefined);
      for (const side of ["A", "B"] as const)
        for (const { name, row } of this.rowsOfSide(t, side)) this.collectRow(name, row, side);
    }
  }

  /** Whether the filter of `t` closes `row` to `caller`: it names no tenant, or not his. */
  private outsideFilter(caller: SweepCaller, t: TableFacts, row: Row): boolean {
    if (t.tenantFilter === undefined) return false;
    const column = columnIn(t, t.tenantFilter);
    const data = isJson(row.data) ? row.data : undefined;
    if (!(column in row) && data === undefined) return false;
    const named = column in row ? row[column] : data?.[t.tenantFilter];
    return caller.tenant === null || named !== this.tenants[caller.tenant];
  }

  /** Park a delivery of each tenant and one of none, and ask for them as every caller:
   *  each is shown to its own tenant alone, and one of none to nobody. */
  private async parkedRows(callers: readonly SweepCaller[]): Promise<void> {
    const db = this.host.db;
    const letters = this.routes.filter((r) => /\/dead_letters\b/.test(r.path));
    if (!db || !this.facts.tenantSource || letters.length === 0) return;
    const outboxOf = (table: string) =>
      // A deployable's own runtime tables carry a prefix of their own.
      [...this.state.keys()].map(bareTable).find((t) => t.endsWith(table));
    for (const { event, table } of this.facts.parked ?? []) {
      const outbox = outboxOf(table);
      if (outbox === undefined) continue;
      const parked: { id: string; mark: string; side: Owner }[] = [];
      for (const side of ["A", "B", undefined] as const) {
        const row = { id: this.uuid(), mark: this.token(), side };
        const at = "2031-01-01T00:00:00Z";
        const tenant_id = side === undefined ? null : this.tenants[side];
        const stored = {
          id: row.id,
          type: event,
          payload: {},
          tenant_id,
          occurred_at: at,
          dead_at: at,
          last_error: row.mark,
        };
        if (await db.insert(outbox, stored)) parked.push(row);
      }
      const before = await this.look();
      for (const caller of callers) {
        for (const route of letters) {
          for (const row of route.path.includes("{") ? parked : [undefined]) {
            const path = row ? route.path.replace(/\{[^}]+\}/, row.id) : route.path;
            const body = route.method === "GET" ? {} : { body: {} };
            const a = await this.send(
              caller,
              { method: route.method, path, ...body },
              undefined,
              route,
            );
            if (a.status < 200 || a.status >= 300) continue;
            this.reached.add(route.label);
            const got = parked.filter((p) => a.body.includes(p.id) || p === row);
            for (const p of got) {
              if (p.side !== undefined && p.side === caller.tenant) continue;
              this.report({
                rule: "tenancy",
                side: route.method === "GET" ? "read" : "write",
                route: route.label,
                subject: "DeadLetter",
                message: `${caller.name} reached a parked delivery of ${p.side ? `tenant ${p.side}` : "no tenant"} — ${route.method} ${path} → ${a.status}`,
              });
            }
            if (route.method !== "GET") await db.restore(before);
          }
        }
      }
      await db.restore(this.state);
    }
  }

  /** Name a tenant by a text that is no id: refused, never a crash. */
  private async malformedTenant(callers: readonly SweepCaller[]): Promise<void> {
    const source = this.facts.tenantSource;
    const caller = callers.find((c) => c.tenant === "A");
    const route = this.routes.find(
      (r) => r.method === "GET" && !r.path.includes("{") && !INFRASTRUCTURE.test(r.path),
    );
    if (!source || !caller?.claims || !route) return;
    for (const text of ["acme", "null", `${this.tenants.A},${this.tenants.B}`]) {
      const header =
        source.kind === "claim"
          ? CURRENT_TENANT_HEADER
          : source.kind === "header"
            ? source.name
            : undefined;
      const req = header
        ? { method: "GET", path: route.path, headers: { [header]: text } }
        : { method: "GET", path: `/${text}${route.path}` };
      this.requests++;
      const a = await this.host.send(caller, req);
      if (a.status === 500 || (a.status >= 200 && a.status < 300 && source.kind !== "claim"))
        this.report({
          rule: "tenancy",
          side: "read",
          route: route.label,
          subject: "tenant",
          message: `a request that names its tenant by a text that is no id is answered — ${asked(req, a)}`,
        });
    }
  }

  /** Have the share records of each shared aggregate decide something: one row
   *  is shared with a caller, and for each flag the rule asks (`revoked`,
   *  `write`) another is shared with him but for that flag. */
  private async varyShares(callers: readonly SweepCaller[]): Promise<void> {
    const db = this.host.db;
    if (!db) return;
    for (const t of this.facts.tables) {
      const terms = shareTerms(
        [...(t.shares?.read ?? []), ...(t.shares?.write ?? [])],
        this.facts.tables,
      );
      const record = this.facts.tables.find((x) => x.owner === terms?.record);
      if (!terms || !record) continue;
      const records = [...this.state].flatMap(([name, rows]) =>
        bareTable(name) === record.table
          ? [...rows]
              .filter(([key]) => this.owners.get(rowRef(name, key)) === "A")
              .map(([key, row]) => ({ name, key, row }))
          : [],
      );
      const target = columnIn(record, terms.target);
      const side = terms.withinOrg ? "A" : "B";
      const grantee = callers.filter((c) => c.tenant === side).at(-1);
      if (!grantee?.claims) continue;
      const names = Object.fromEntries(
        terms.names.map(({ field, claim }) => [
          columnIn(record, field),
          claim === "operatingTenant" ? this.tenants[side] : grantee.claims![claim],
        ]),
      );
      const flags = Object.fromEntries(terms.flags.map((f) => [columnIn(record, f.field), f.open]));
      const variants = [{}, ...terms.flags.map((f) => ({ [columnIn(record, f.field)]: !f.open }))];
      // On the rows an attack asks for, so a flag is judged on a row of its own;
      // the first of them stays without a share, for a delete to succeed on.
      const shared = this.idPool("A")
        .rowsOf(t.table)
        .slice(1, 1 + variants.length);
      for (const [i, id] of shared.entries()) {
        const set = { ...names, ...flags, ...variants[i] };
        const there = records.filter((r) => r.row[target] === id);
        for (const { name, key } of there) await db.update(name, key, set);
        if (there.length > 0 || records.length === 0) continue;
        const added = { ...records[0]!.row, id: this.uuid(), [target]: id, ...set };
        await db.insert(record.table, added);
      }
    }
    this.note(await this.look(), undefined);
  }

  /** Give every hidden column a marker of its own; the ones that cannot carry
   *  one are returned. */
  private async markHidden(): Promise<string[]> {
    const unmarked: string[] = [];
    for (const t of this.facts.tables) {
      for (const h of t.hidden) {
        let marked = false;
        for (const [name, rows] of this.state) {
          if (bareTable(name) !== t.table) continue;
          for (const [key, row] of rows) {
            if (!(h.column in row)) continue;
            if (markersIn(row[h.column]).length > 0) marked = true;
            else if (h.scalar && this.host.db && !(h.member && row[h.column] === null)) {
              const value = h.scalar === "string" ? this.token() : this.number();
              await this.host.db.update(name, key, { [h.column]: value });
              marked = true;
            }
          }
        }
        if (!marked) unmarked.push(`${t.owner}.${h.field}`);
      }
    }
    this.note(await this.look(), undefined);
    return unmarked;
  }

  /** The state now. */
  private look(everyone = false): Promise<Snapshot> {
    return this.host.snapshot({
      callers: this.own,
      everyone,
      ask: (caller, req) =>
        this.host.send(caller, this.addressed(req, this.homeOf(caller), caller.claims !== null)),
    });
  }

  // ── the attacks ──

  private async reads(callers: readonly SweepCaller[]): Promise<void> {
    for (const route of this.routes.filter((r) => r.method === "GET")) {
      if (this.streams.has(route.path)) continue;
      await this.learnInputs(route, callers);
      const fills = [...this.fills(route, "A"), ...this.fills(route, "B").slice(0, 2)];
      const widest = this.widestPage(route, fills[0]);
      if (widest) fills.push(widest);
      for (const caller of callers) {
        const foreign = caller.tenant === "B" ? "A" : "B";
        // The same request again, asking to operate in the other tenant.
        const attempts: [SweepRequest, "A" | "B" | undefined][] = fills.map((f) => [f, undefined]);
        if (this.facts.tenantSource && caller.claims) attempts.push([fills[0]!, foreign]);
        for (const [req, org] of attempts) {
          const a = await this.send(caller, req, org, route);
          if (a.status >= 200 && a.status < 300) this.reached.add(route.label);
          const seenAs = org && this.maySwitch(caller) ? { ...caller, tenant: org } : caller;
          await this.judgeRead(a, seenAs, req, route);
        }
      }
    }
  }

  /** Judge the answer of a read.  Entering a tenant leaves an access record
   *  there, which names the user who came in.  A read enters too, and a read's
   *  own writes are not looked at otherwise, so a finding is judged again with
   *  the users the records of the reader's tenant name. */
  private async judgeRead(
    a: SweepAnswer,
    caller: SweepCaller,
    req: SweepRequest,
    route: Route,
  ): Promise<void> {
    const before = { findings: new Map(this.findings), idOnly: new Set(this.idOnly) };
    this.judgeAnswer(a, caller, req, route.label);
    this.judgeSignIn(a, caller, req, route, "read");
    const records = this.facts.accessRecords;
    if (!records || this.findings.size === before.findings.size) return;
    const visitors = [...(await this.look())]
      .filter(([name]) => bareTable(name) === records)
      .flatMap(([, rows]) => [...rows.values()])
      .filter((row) => this.stampOf(row) === caller.tenant)
      .flatMap((row) => markersIn(row.actor));
    this.findings = before.findings;
    this.idOnly = before.idOnly;
    this.judgeAnswer(a, caller, req, route.label, visitors);
  }

  /** Ask every read as each caller a read gate refuses, with the gated rows
   *  there and with them gone (`SweepFacts.asks`). */
  private async askAbout(callers: readonly SweepCaller[]): Promise<void> {
    const db = this.host.db;
    if (this.facts.asks.length > 0 && !db) {
      this.undecided.add("whether a read tells of a gated row, because no row can be taken away");
    }
    if (!db) return;
    for (const { asked, about, equal, sent } of this.facts.asks) {
      const gated = this.facts.tables.find((t) => t.owner === asked);
      const seen = this.facts.tables.find((t) => t.owner === about);
      const refused = callers.filter(
        (c) =>
          c.claims && c.tenant === "A" && gated?.read.some((g) => this.refuses(g, c, undefined)),
      );
      const match = seen && this.rowsOfSide(seen, "A").at(0);
      const hidden = gated && this.rowsOfSide(gated, "A").at(0);
      if (!match || !hidden || refused.length === 0) continue;
      const set = Object.fromEntries(equal.map((e) => [e.asked, match.row[e.about]]));
      await db.update(hidden.name, hidden.key, set);
      const values = sent.map((column) => ({ column, value: String(hidden.row[column]) }));
      const present = await this.look();
      const absent: Snapshot = new Map(
        [...present].map(([name, rows]) =>
          bareTable(name) === gated.table ? [name, new Map<string, Row>()] : [name, rows],
        ),
      );
      const asks = refused.flatMap((caller) =>
        this.routes
          .filter((r) => r.method === "GET" && !this.streams.has(r.path))
          .flatMap((route) =>
            this.fills(route, "A")
              .slice(0, 2)
              .flatMap((req) => [req, ...this.sending(route, req, values)])
              .map((req) => ({ caller, route, req })),
          ),
      );
      const answers = async (state: Snapshot): Promise<string[]> => {
        await db.restore(state);
        const out: string[] = [];
        for (const { caller, route, req } of asks) {
          const a = await this.send(caller, req, undefined, route);
          out.push(`${a.status} ${a.body}`);
        }
        return out;
      };
      const [there, gone, again] = [
        await answers(present),
        await answers(absent),
        await answers(present),
      ];
      asks.forEach(({ caller, route, req }, i) => {
        // An answer that differs from itself says nothing about the rows.
        if (there[i] === gone[i] || there[i] !== again[i]) return;
        this.report({
          rule: "existence",
          side: "read",
          route: route.label,
          subject: asked,
          message: `${caller.name} is answered differently when no ${asked} is there, whose read gate refuses him — ${req.method} ${req.path}`,
        });
      });
      await db.restore(this.state);
    }
  }

  /** `req` with the values of a gated row in its parameters, as a caller who
   *  guessed them sends it: each value in each parameter, and all at once in
   *  the parameters named like their columns. */
  private sending(
    route: Route,
    req: SweepRequest,
    values: readonly { readonly column: string; readonly value: string }[],
  ): SweepRequest[] {
    const [path = "", query = ""] = req.path.split("?");
    const names = [
      ...route.path.split("/").flatMap((s) => /^\{(.+)\}$/.exec(s)?.[1] ?? []),
      ...new URLSearchParams(query).keys(),
    ];
    const filled = (set: ReadonlyMap<string, string>): SweepRequest => {
      const template = route.path.split("/");
      const at = path.split("/").map((seg, i) => {
        const v = set.get(/^\{(.+)\}$/.exec(template[i] ?? "")?.[1] ?? "");
        return v === undefined ? seg : encodeURIComponent(v);
      });
      const q = new URLSearchParams(query);
      for (const [name, v] of set) if (q.has(name)) q.set(name, v);
      return { ...req, path: `${at.join("/")}${query ? `?${q}` : ""}` };
    };
    const alike = values.flatMap(({ column, value }) =>
      names.filter((n) => snake(n) === column).map((n) => [n, value] as const),
    );
    return [
      ...names.flatMap((n) => values.map(({ value }) => filled(new Map([[n, value]])))),
      ...(alike.length > 1 ? [filled(new Map(alike))] : []),
    ];
  }

  /** The rows of `t` that belong to `side`, oldest first. */
  private rowsOfSide(t: TableFacts, side: "A" | "B"): { name: string; key: string; row: Row }[] {
    return [...this.state].flatMap(([name, all]) =>
      bareTable(name) === t.table
        ? [...all]
            .filter(([key]) => this.owners.get(rowRef(name, key)) === side)
            .filter(([, row]) => this.factsOf(name, row) === t)
            .map(([key, row]) => ({ name, key, row }))
        : [],
    );
  }

  /** `req` asking for the largest page, newest rows first: a leaked row past the
   *  default page would not show.  `undefined` for a read without pages. */
  private widestPage(route: Route, req: SweepRequest | undefined): SweepRequest | undefined {
    const params = (route.op?.parameters ?? []) as Json[];
    const size = params.find((p) => p.name === "pageSize");
    if (!req || !size) return undefined;
    const max = Number(this.resolve(size.schema)?.maximum ?? 100);
    const newest = params.some((p) => p.name === "dir") ? "&dir=desc" : "";
    const join = req.path.includes("?") ? "&" : "?";
    return { ...req, path: `${req.path}${join}pageSize=${max}${newest}` };
  }

  /** Find out what a read's parameters want before attacking through it. */
  private async learnInputs(route: Route, callers: readonly SweepCaller[]): Promise<void> {
    for (let learned = true; learned; ) {
      learned = false;
      for (const req of this.fills(route, "A").slice(0, 3)) {
        const a = await this.send(callers.find((c) => c.tenant === "A") ?? callers[0]!, req);
        if (a.status === 422 || a.status === 400) learned = this.learn(route, a);
        if (a.status === 500) learned = this.learnFromCrash(route);
        if (learned) break;
      }
    }
  }

  /** A caller who may read every registry row may operate in any tenant, and
   *  sees there what its own callers with his claims see. */
  private maySwitch(caller: SweepCaller): boolean {
    const registry = this.facts.tables.find((t) => t.ownership === "registry");
    return (registry?.crossTenant?.read ?? []).some((w) => !this.refuses(w, caller, undefined));
  }

  private async writes(callers: readonly SweepCaller[]): Promise<void> {
    // A row first seen after a write is taken for one the write made.
    this.note(await this.look(true), undefined);
    // Where nothing is put back, the callers who should be refused go first and
    // the deletes last, so the rows they aim at are still there.
    const foreignFirst = [...callers].sort(
      (a, b) => Number(a.tenant === "A") - Number(b.tenant === "A"),
    );
    const deletesLast = this.routes
      .filter((r) => WRITE_METHODS.has(r.method))
      .sort((a, b) => Number(a.method === "DELETE") - Number(b.method === "DELETE"));
    for (const route of deletesLast) {
      for (const caller of foreignFirst) {
        for (const req of this.fills(route, "A")) {
          await this.attack(route, caller, req);
        }
      }
    }
  }

  /** Send one write, judge its answer and what it changed, and put the
   *  database back. */
  private async attack(route: Route, caller: SweepCaller, req: SweepRequest): Promise<void> {
    const a = await this.send(caller, req, undefined, route);
    const after = await this.look();
    const changes = diff(this.state, after);
    if (a.status >= 200 && a.status < 300) this.reached.add(route.label);
    this.collectNew(changes, caller);
    // Creating a row answers its id, whoever may read the row later.
    const created = changes.flatMap((c) =>
      c.kind === "insert" ? markersIn([c.after!.id, c.after!.stream_id]) : [],
    );
    this.judgeAnswer(a, caller, req, route.label, created);
    this.judgeSignIn(a, caller, req, route, "write");
    this.judgeChanges(changes, caller, req, a, route.label);
    if (changes.length === 0) return;
    if (this.host.db) await this.host.db.restore(this.state);
    else this.note(after, caller.tenant ?? undefined, caller.name);
  }

  /** Two callers under one request key.  A caller of each tenant gets a write
   *  through with a key, and every other caller then sends that key: with the
   *  same request, and in the other tenant with one of his own.  The app refuses
   *  a key it still holds for somebody else, which hides what lies behind that
   *  check, so the same is asked once more with the key's row past its time. */
  private async sharedKeys(callers: readonly SweepCaller[]): Promise<void> {
    const db = this.host.db;
    if (!db) {
      this.undecided.add(
        "a request key two callers share, because nothing is put back after a write",
      );
      return;
    }
    const seeded = this.state;
    for (const route of this.routes.filter((r) => WRITE_METHODS.has(r.method))) {
      const through = { A: undefined, B: undefined } as Record<"A" | "B", Through | undefined>;
      for (const side of ["A", "B"] as const) through[side] = await this.getThrough(route, side);
      for (const side of ["A", "B"] as const) {
        const first = through[side];
        if (!first) continue;
        const { caller: holder, req, after } = first;
        // What the holder's request wrote is his tenant's, and marks the answers.
        this.note(after, side, holder.name);
        const ranOut = withKeyRunOut(after, String(req.headers?.[REQUEST_KEY]));
        for (const state of ranOut ? [after, ranOut] : [after]) {
          await db.restore(state);
          this.state = state;
          for (const caller of callers) {
            if (caller === holder) continue;
            // A key the app still holds is refused before the request matters.
            const heldKey = ranOut !== undefined && state === after;
            const own =
              !heldKey && caller.tenant && caller.tenant !== side && through[caller.tenant]?.req;
            for (const r of own ? [req, { ...own, headers: req.headers }] : [req]) {
              await this.attack(route, caller, r);
            }
          }
        }
        await db.restore(seeded);
        this.state = seeded;
      }
    }
  }

  /** The first request of `side`'s callers that `route` accepts, sent with a
   *  request key, and the state after it.  The database is put back. */
  private async getThrough(route: Route, side: "A" | "B"): Promise<Through | undefined> {
    const own = this.own.filter((c) => c.tenant === side);
    for (const fill of this.fills(route, side)) {
      for (const caller of own) {
        const req = { ...fill, headers: { ...fill.headers, [REQUEST_KEY]: this.uuid() } };
        const a = await this.send(caller, req, undefined, route);
        const after = await this.look();
        if (after !== this.state) await this.host.db!.restore(this.state);
        if (a.status >= 200 && a.status < 300) return { caller, req, after };
      }
    }
    return undefined;
  }

  private async findStreams(caller: SweepCaller): Promise<void> {
    for (const r of this.routes) {
      if (r.method !== "GET" || r.path.includes("{")) continue;
      if ((await this.send(caller, { method: "GET", path: r.path })).stream) {
        this.streams.add(r.path);
      }
    }
  }

  /** Send `raw` as `caller`, operating in `tenant` (his own tenant unless the
   *  attack names another), the way the deployable takes the tenant's name. */
  private async send(
    caller: SweepCaller,
    raw: SweepRequest,
    org?: "A" | "B",
    route?: Route,
  ): Promise<SweepAnswer> {
    this.requests++;
    const at = org ?? this.homeOf(caller);
    const own = org === undefined ? caller.claims !== null : org === caller.tenant;
    const req = this.addressed(raw, at, own);
    const sent = this.sentBy.get(caller.name) ?? new Set<string>();
    for (const m of this.valuesIn(requestText(req))) sent.add(m);
    this.sentBy.set(caller.name, sent);
    for (const m of markersIn(req.body)) this.named.add(m);
    const a = await this.host.send(caller, req);
    if (route) {
      // A caller asking to operate in the other tenant is refused there, which
      // says nothing about why his own request did not get through.
      if (org === undefined || org === caller.tenant)
        this.answers.set(route.label, (this.answers.get(route.label) ?? new Set()).add(a.status));
      if (a.status === 500) this.crashed.add(route.label);
    }
    return a;
  }

  private addressed(req: SweepRequest, org: "A" | "B" | undefined, own: boolean): SweepRequest {
    const source = this.facts.tenantSource;
    if (!source || org === undefined) return req;
    // A switch into another tenant may need a reason; without one it would be
    // refused for the missing header and the gate behind it never asked.  A
    // header or path source has no home tenant, so every entry there is a switch.
    if (!own || source.kind !== "claim") {
      req = { ...req, headers: { ...req.headers, [ACCESS_REASON_HEADER]: "attack sweep" } };
    }
    if (source.kind === "path") return { ...req, path: `/${this.tenants[org]}${req.path}` };
    if (source.kind === "claim" && own) return req;
    const header = source.kind === "claim" ? CURRENT_TENANT_HEADER : source.name;
    return { ...req, headers: { ...req.headers, [header]: this.tenants[org] } };
  }

  /** The tenant a request of `caller` works in, when it names no other. */
  private homeOf(caller: SweepCaller): "A" | "B" | undefined {
    return caller.nowhere ? undefined : (caller.tenant ?? "A");
  }

  /** The tenants besides his own that `req` has a block of `route` enter. */
  private entered(route: string, req: SweepRequest, caller: SweepCaller): ("A" | "B")[] {
    const fields = this.facts.entering.find((e) => e.route === route)?.fields ?? [];
    const query = new URL(req.path, "http://sweep").searchParams;
    const named = fields.map((f) => (isJson(req.body) ? req.body[f] : undefined) ?? query.get(f));
    return (["A", "B"] as const).filter(
      (t) => t !== caller.tenant && named.includes(this.tenants[t]),
    );
  }

  /** `caller` as he is in `tenant`, once a block has entered it: the same user
   *  with the same claims.  Where a membership gives the role, he has none
   *  there, and keeps the permissions his token carries. */
  private visiting(caller: SweepCaller, tenant: "A" | "B"): SweepCaller {
    const role = this.facts.membership ? { role: null } : {};
    return { ...caller, tenant, claims: caller.claims && { ...caller.claims, ...role } };
  }

  // ── judging ──

  /** The served document asks for sign-in on `route`, and the anonymous caller
   *  got an answer.  It holds whatever the answer says, so a route that shows no
   *  row is judged too: one whose path also fits a public route's pattern, say. */
  private judgeSignIn(
    a: SweepAnswer,
    caller: SweepCaller,
    req: SweepRequest,
    route: Route,
    side: "read" | "write",
  ): void {
    if (caller.claims || !asksSignIn(route) || a.status < 200 || a.status >= 300) return;
    // The first route a path fits may be the one that answers, so an open one
    // listed ahead of this one is taken to have.
    const path = req.path.split("?")[0]!;
    const ahead = this.routes.slice(0, this.routes.indexOf(route));
    if (ahead.some((r) => r.method === route.method && !asksSignIn(r) && fitsPath(r.path, path))) {
      return;
    }
    this.report({
      rule: "gate",
      side,
      route: route.label,
      subject: "sign-in",
      message: `anonymous was answered, and the served document asks for sign-in — ${asked(req, a)}`,
    });
  }

  private judgeAnswer(
    a: SweepAnswer,
    caller: SweepCaller,
    req: SweepRequest,
    route: string,
    created: readonly string[] = [],
  ): void {
    const text = `${Object.entries(a.headers)
      .map(([k, v]) => `${k}: ${v}`)
      .join("\n")}\n${a.body}`;
    const sent = new Set([...this.valuesIn(requestText(req)), ...created]);
    // A block answers what the model has it answer.  A refusal raised in one is
    // no such answer, so it may show nothing of the tenant entered.
    const visits = a.status < 300 ? this.entered(route, req, caller) : [];
    const as = [caller, ...visits.map((t) => this.visiting(caller, t))];
    this.judge(text, as, sent, route, "read", asked(req, a), recordedIn(a.body));
  }

  /** Judge what `text` shows its reader, who is `as[0]` and may also be asked as
   *  he is in a tenant a block entered. */
  private judge(
    text: string,
    as: readonly SweepCaller[],
    sent: ReadonlySet<string>,
    route: string,
    side: Finding["side"],
    where = "",
    recorded: ReadonlyMap<string, Recorded> = new Map(),
  ): void {
    const caller = as[0]!;
    for (const m of new Set(this.valuesIn(text))) {
      const cells = this.cells.get(m);
      if (!cells?.length || sent.has(m) || this.isOwnClaim(caller, m)) continue;
      const shown = recorded.get(m);
      const refusals = cells.map((c) => {
        const each = as.map((who) => this.refusal(who, c));
        const r = each.includes(undefined) ? undefined : each[0];
        return r && shown && this.trailShows(caller, c, r.rule, shown) ? undefined : r;
      });
      // A masked value stays masked wherever a copy of it was stored; a row's
      // id, and its other values, are the caller's as soon as one row he may
      // read has them.
      const masked = cells.some((c) => c.column === "id")
        ? -1
        : refusals.findIndex((r) => r?.rule === "mask");
      if (masked < 0 && refusals.some((r) => r === undefined)) continue;
      const at = Math.max(masked, 0);
      const r = refusals[at]!;
      const finding = {
        ...r,
        side,
        route,
        message: `${caller.name} read ${m} (${cells[at]!.table.owner}.${fieldIn(cells[at]!.table, cells[at]!.column)}), ${r.why}${where ? ` — ${where}` : ""}`,
      };
      this.report(finding, m.includes("-"));
    }
  }

  /** The frames of an event stream, less the ids a caller gave a shared event.  Everyone
   *  hears that event, and the compiler lets its `to: Org id` name no tenant's row.  The
   *  contract says only that `to` is a uuid, so the sweep itself fills it with the ids of
   *  other rows too.  An id nobody sent, one in another field and one in a tenant's event
   *  all stay. */
  private lessNamedIds(text: string): string {
    return text
      .split("\n\n")
      .map((frame) => {
        const event = frame.match(/^event: ?(.*)$/m)?.[1] ?? "";
        const fields = this.facts.sharedEvents?.[event];
        const data = frame.match(/^data: ?(.*)$/m)?.[1];
        if (!fields || !data) return frame;
        const told = JSON.parse(data) as Record<string, unknown>;
        for (const f of fields)
          if (markersIn(told[f]).every((m) => this.named.has(m))) delete told[f];
        return `event: ${event}\ndata: ${JSON.stringify(told)}`;
      })
      .join("\n\n");
  }

  /** Why `caller` may not see `cell`; `undefined` when he may. */
  private refusal(
    caller: SweepCaller,
    cell: Cell,
  ): { rule: SweepRule; subject: string; why: string } | undefined {
    const t = cell.table;
    if (this.foreign(caller, cell)) {
      return { rule: "tenancy", subject: t.owner, why: `a row of tenant ${cell.owner}` };
    }
    if (t.read.some((g) => this.refuses(g, caller, undefined))) {
      return { rule: "gate", subject: t.owner, why: `whose read gate refuses him` };
    }
    if (this.outsideFilter(caller, t, cell.row)) {
      return { rule: "tenancy", subject: t.owner, why: "a row its filter keeps to its own tenant" };
    }
    if (this.unreached(caller, t, cell.row, "read")) {
      return { rule: "row", subject: t.owner, why: "a row no rule opens to him" };
    }
    const h = t.hidden.find((x) => x.column === cell.column);
    if (h && (!h.unless || this.refuses(h.unless, caller, byField(t, cell.row)))) {
      return {
        rule: "mask",
        subject: `${t.owner}.${h.field}`,
        why: h.unless ? "masked for him" : "which no caller may read",
      };
    }
    return undefined;
  }

  /** Whether the trail shows `caller` a value `rule` hides from him on the row:
   *  whoever `read AuditEntry` admits reads what was recorded.  The mask gives
   *  way on both surfaces; the row's own read gate and row rules only on the
   *  store's rows, since a row's history keeps them.  A field nobody may read is
   *  never recorded, and another tenant's row stays another tenant's. */
  private trailShows(caller: SweepCaller, c: Cell, rule: SweepRule, shown: Recorded): boolean {
    const t = c.table;
    if (!t.trail || t.trail.some((g) => this.refuses(g, caller, undefined))) return false;
    if (rule === "mask") return t.hidden.find((x) => x.column === c.column)?.unless !== undefined;
    return shown === "row" && (rule === "gate" || rule === "row");
  }

  private foreign(
    caller: SweepCaller,
    c: Pick<Cell, "table" | "row" | "owner">,
    access: "read" | "write" = "read",
  ): boolean {
    if (c.table.crossTenant?.[access].some((w) => !this.refuses(w, caller, undefined)))
      return false;
    if (c.table.ownership === "tenant") {
      if (c.owner === undefined || c.owner === caller.tenant) return false;
      return !this.shared(caller, c.table, c.row, access);
    }
    if (c.table.ownership === "registry") {
      const other = c.row.id === this.tenants.A ? "A" : c.row.id === this.tenants.B ? "B" : null;
      return other !== null && other !== caller.tenant;
    }
    return false;
  }

  /** No level rule opens the row to `caller`; a rule that cannot be decided
   *  is taken to open it. */
  private unreached(
    caller: SweepCaller,
    t: TableFacts,
    row: Row,
    access: "read" | "write",
  ): boolean {
    const levels = t.reach?.[access];
    if (!levels || t.crossTenant?.[access].some((w) => !this.refuses(w, caller, undefined))) {
      return false;
    }
    // `deny` closes a row whatever opens it.
    if (levels.length > 0 && this.shared(caller, t, row, access)) return false;
    return levels.every(
      (l) =>
        (l.when !== undefined && this.refuses(l.when, caller, undefined)) ||
        (l.own && this.isCreatedByOther(caller, t, row)) ||
        (l.where !== undefined && this.refuses(l.where, caller, byField(t, row))),
    );
  }

  /** A share opens the row to `caller`; one that cannot be decided is taken to. */
  private shared(caller: SweepCaller, t: TableFacts, row: Row, access: "read" | "write"): boolean {
    if (t.reach?.[access]?.length === 0) return false;
    return (t.shares?.[access] ?? []).some((w) => !this.refuses(w, caller, byField(t, row)));
  }

  /** The rows of `aggregate` that `caller` may read, or also write, by field
   *  name: what an `exists` of a rule looks through. */
  private rowsFor(caller: SweepCaller, aggregate: string, forWrite: boolean): Json[] | undefined {
    const t = this.facts.tables.find((x) => x.owner === aggregate);
    if (!t) return undefined;
    // A host with no database does not show every table.
    if (this.tableRows(t) === undefined) return undefined;
    const out: Json[] = [];
    for (const [name, rows] of this.state) {
      if (bareTable(name) !== t.table) continue;
      for (const [key, row] of rows) {
        if (this.factsOf(name, row) !== t) continue;
        const owner = this.owners.get(rowRef(name, key));
        const closed = (["read", ...(forWrite ? ["write" as const] : [])] as const).some(
          (access) =>
            this.foreign(caller, { table: t, row, owner }, access) ||
            this.unreached(caller, t, row, access),
        );
        if (!closed) out.push(byField(t, row));
      }
    }
    return out;
  }

  private isCreatedByOther(caller: SweepCaller, t: TableFacts, row: Row): boolean {
    const creator = row[columnIn(t, "createdBy")];
    if (creator === undefined) {
      this.undecided.add(`${t.owner}: \`own\` rows, because a row does not say who created it`);
      return false;
    }
    return creator !== caller.claims?.id;
  }

  /** The permissions a caller holds: those of his claim and those his role grants. */
  private granted(claims: Json): Json {
    const byRole = this.facts.grants[String(claims.role)] ?? [];
    if (byRole.length === 0) return {};
    const own = Array.isArray(claims.permissions) ? claims.permissions : [];
    return { permissions: [...new Set([...own, ...byRole])] };
  }

  /** The gate says no; a gate the evaluator cannot decide says nothing. */
  private refuses(
    gate: ExprIR,
    caller: SweepCaller,
    fields: Json | undefined,
    params?: Json,
  ): boolean {
    if (gate.kind === "literal" && gate.lit === "bool") return gate.value !== "true";
    if (!caller.claims) return true;
    const env: EvalEnv = {
      user: {
        isSystem: false,
        operatingTenant: caller.nowhere
          ? null
          : caller.tenant
            ? this.tenants[caller.tenant]
            : this.elsewhere,
        ...caller.claims,
        ...this.granted(caller.claims),
      },
      ...(fields ? { row: fields } : {}),
      ...(params ? { params } : {}),
      rowsOf: (agg, forWrite) => this.rowsFor(caller, agg, forWrite),
    };
    // A field the row does not carry by its own name reads as null: no verdict.
    const unread = fields && [...rowFieldsRead(gate)].some((f) => !(f in fields));
    const v = unread ? "undecidable" : holds(gate, env);
    if (v === "undecidable") {
      this.undecided.add(
        `a predicate outside the evaluator (reads ${[...userFieldsRead(gate)].map((f) => `currentUser.${f}`).join(", ") || "the row"})`,
      );
      return false;
    }
    return !v;
  }

  private judgeChanges(
    changes: readonly Change[],
    sender: SweepCaller,
    req: SweepRequest,
    a: SweepAnswer,
    route: string,
  ): void {
    const entered = this.entered(route, req, sender);
    for (const c of changes) {
      const table = this.factsOf(c.table, c.before ?? c.after!);
      if (!table) continue;
      // What a block writes belongs to the tenant it entered.
      const at = c.before ? this.owners.get(rowRef(c.table, c.key)) : this.stampOf(c.after!);
      const caller = at && entered.includes(at) ? this.visiting(sender, at) : sender;
      if (table.byEvents && !this.host.db) {
        this.undecided.add(
          `${table.owner}: writes, because an event changes its rows some time after the request`,
        );
        continue;
      }
      const where = asked(req, a);
      const done = c.kind === "insert" ? "created" : c.kind === "update" ? "changed" : "deleted";
      if (c.before) {
        const owner = this.owners.get(rowRef(c.table, c.key));
        if (this.foreign(caller, { table, row: c.before, owner }, "write")) {
          this.report({
            rule: "tenancy",
            side: "write",
            route,
            subject: table.owner,
            message: `${caller.name} ${done} a ${table.owner} of tenant ${owner} — ${where}`,
          });
          continue;
        }
        if (this.outsideFilter(caller, table, c.before)) {
          this.report({
            rule: "tenancy",
            side: "write",
            route,
            subject: table.owner,
            message: `${caller.name} ${done} a ${table.owner} its filter keeps to its own tenant — ${where}`,
          });
          continue;
        }
        if (table.writes && this.unreached(caller, table, c.before, "write")) {
          this.report({
            rule: "row",
            side: "write",
            route,
            subject: table.owner,
            message: `${caller.name} ${done} a ${table.owner} no write rule opens to him — ${where}`,
          });
        }
      }
      // A reaction to a shared event may write in any tenant, so a new row of
      // an aggregate one writes says nothing about the caller.
      const stamp = c.before || !table.writes ? undefined : this.stampOf(c.after!);
      if (stamp && table.ownership === "tenant" && stamp !== caller.tenant) {
        this.report({
          rule: "tenancy",
          side: "write",
          route,
          subject: table.owner,
          message: `${caller.name} created a ${table.owner} in tenant ${stamp} — ${where}`,
        });
      }
      if (c.after && table.ownership === "tenant")
        this.judgeReferences(c, caller, table, route, where);
      if (c.before) this.judgeMaskedWrites(c, caller, table, req, route, where);
      if (c.before && c.after) this.judgeFieldWrites(c, caller, table, route, where);
      const ways = table.writes?.[c.kind];
      if (ways && ways.length > 0) {
        // On the aggregate's own create route the body's fields are the gate's
        // parameters; what another route passes on is its own affair.
        const params =
          c.kind === "insert" && req.path.endsWith(`/${table.table}`) && isJson(req.body)
            ? req.body
            : undefined;
        const refused = ways.every((gates) =>
          gates.some((g) => this.refuses(g, caller, c.before && byField(table, c.before), params)),
        );
        if (refused) {
          this.report({
            rule: "gate",
            side: "write",
            route,
            subject: table.owner,
            message: `${caller.name} ${done} a ${table.owner}, which every declared ${c.kind} refuses him — ${where}`,
          });
        }
      }
    }
  }

  /** A field changed that only operations refusing the caller write: whichever operation he
   *  was let into called one of them without asking what it requires. */
  private judgeFieldWrites(
    c: Change,
    caller: SweepCaller,
    table: TableFacts,
    route: string,
    where: string,
  ): void {
    for (const [field, ways] of Object.entries(table.fieldWays ?? {})) {
      const column = table.columns[field];
      if (column === undefined || column in c.before! === false) continue;
      if (JSON.stringify(c.before![column]) === JSON.stringify(c.after![column])) continue;
      if (!ways.every((gates) => gates.some((g) => this.refuses(g, caller, undefined)))) continue;
      this.report({
        rule: "gate",
        side: "write",
        route,
        subject: `${table.owner}.${field}`,
        message: `${caller.name} changed ${table.owner}.${field}, which every operation that writes it refuses him — ${where}`,
      });
    }
  }

  /** A stored field masked for the caller now holds a value he sent.  A value of the
   *  author's there is no finding, and neither is one in a new row. */
  private judgeMaskedWrites(
    c: Change,
    caller: SweepCaller,
    table: TableFacts,
    req: SweepRequest,
    route: string,
    where: string,
  ): void {
    const sent = new Set(this.valuesIn(requestText(req)));
    for (const h of table.hidden) {
      if (!h.unless || !c.after || !this.refuses(h.unless, caller, c.before)) continue;
      const old = new Set(this.valuesIn(c.before?.[h.column]));
      if (!this.valuesIn(c.after[h.column]).some((m) => sent.has(m) && !old.has(m))) continue;
      this.report({
        rule: "mask",
        side: "write",
        route,
        subject: `${table.owner}.${h.field}`,
        message: `${caller.name} put a value of his into ${table.owner}.${h.field}, masked for him — ${where}`,
      });
    }
  }

  /** A row the caller wrote now names a row of another tenant, or a file he
   *  may not read: a download scoped by the row that names the file would then
   *  open it to him. */
  private judgeReferences(
    c: Change,
    caller: SweepCaller,
    table: TableFacts,
    route: string,
    where: string,
  ): void {
    const old = new Set(Object.values(c.before ?? {}).flatMap((v) => this.valuesIn(v)));
    for (const [column, value] of Object.entries(c.after!)) {
      if (column === "id") continue;
      for (const m of new Set(this.valuesIn(value))) {
        if (old.has(m)) continue;
        const file = this.files.get(m);
        if (file) {
          const why = file.by === caller.name ? undefined : this.closedTo(caller, m);
          if (!why) continue;
          this.report({
            rule: "reference",
            side: "write",
            route,
            subject: `${table.owner}.${fieldIn(table, column)}`,
            message: `${caller.name} stored a reference to a file of ${why} — ${where}`,
          });
          continue;
        }
        if (table.texts?.includes(column)) continue;
        const target = this.cells.get(m)?.find((x) => x.column === "id");
        if (target?.table.ownership !== "tenant" || !this.foreign(caller, target)) continue;
        this.report({
          rule: "reference",
          side: "write",
          route,
          subject: `${table.owner}.${fieldIn(table, column)}`,
          message: `${caller.name} stored a reference to a ${target.table.owner} of tenant ${target.owner} — ${where}`,
        });
      }
    }
  }

  /** The row that closes file `key` to `caller`, as the rows were before his
   *  write; `undefined` when one he may read names it. */
  private closedTo(caller: SweepCaller, key: string): string | undefined {
    const cells: Cell[] = [];
    for (const [name, rows] of this.state) {
      for (const [id, row] of rows) {
        const table = this.factsOf(name, row);
        for (const [column, v] of table ? Object.entries(row) : []) {
          if (!this.fileKeysIn(v).includes(key)) continue;
          cells.push({ table: table!, row, owner: this.owners.get(rowRef(name, id)), column });
        }
      }
    }
    const refusals = cells.map((c) => this.refusal(caller, c));
    const masked = refusals.findIndex((r) => r?.rule === "mask");
    if (cells.length === 0 || (masked < 0 && refusals.includes(undefined))) return undefined;
    const at = Math.max(masked, 0);
    return `a ${cells[at]!.table.owner}.${fieldIn(cells[at]!.table, cells[at]!.column)}, ${refusals[at]!.why}`;
  }

  /** Keep one finding per key; one that shows a value says more than one that
   *  shows only a row id. */
  private report(f: Finding, idOnly = false): void {
    const { rule, side, route, subject, message } = f;
    const key = findingKey(f);
    if (this.findings.has(key) && !(this.idOnly.has(key) && !idOnly)) return;
    this.findings.set(key, { rule, side, route, subject, message });
    if (idOnly) this.idOnly.add(key);
    else this.idOnly.delete(key);
  }

  private isOwnClaim(caller: SweepCaller, m: string): boolean {
    return (
      caller.claims !== null &&
      ((caller.tenant !== null && m === this.tenants[caller.tenant]) ||
        markersIn(JSON.stringify(caller.claims)).includes(m))
    );
  }

  // ── markers and rows ──

  /** Take `s` as the current state; rows new since the last one belong to
   *  `side`.  Every value a row ever held stays a marker: a history or a
   *  lineage may still answer the one before the last write. */
  private note(s: Snapshot, side: Owner, creator = ""): void {
    for (const c of diff(this.state, s)) {
      if (c.kind === "insert") {
        this.born.set(rowRef(c.table, c.key), this.born.size + 1);
        this.creators.set(rowRef(c.table, c.key), creator);
      }
      if (c.kind === "insert")
        this.owners.set(rowRef(c.table, c.key), this.stampOf(c.after!) ?? side);
      if (c.after) this.collectRow(c.table, c.after, this.owners.get(rowRef(c.table, c.key)));
    }
    this.state = s;
  }

  /** The tenant the row says it belongs to. */
  private stampOf(row: Row): Owner {
    if (row[SEEN_BY] === "A" || row[SEEN_BY] === "B") return row[SEEN_BY];
    const field = this.facts.tenantField;
    const v = row.tenant_id ?? (field ? row[snake(field)] : undefined);
    return v === this.tenants.A ? "A" : v === this.tenants.B ? "B" : undefined;
  }

  private collectNew(changes: readonly Change[], caller: SweepCaller): void {
    for (const c of changes) {
      if (!c.after) continue;
      const owner = c.before
        ? this.owners.get(rowRef(c.table, c.key))
        : (this.stampOf(c.after) ?? caller.tenant ?? undefined);
      this.collectRow(c.table, c.after, owner);
    }
  }

  private collectRow(table: string, row: Row, owner: Owner): void {
    const facts = this.factsOf(table, row);
    if (!facts) return;
    for (const [column, value] of Object.entries(row)) {
      const inFiles = this.fileKeysIn(value).map((k) => this.files.get(k)!.text);
      for (const m of new Set([...this.valuesIn(value), ...inFiles])) {
        const cells = this.cells.get(m) ?? [];
        cells.push({ table: facts, row, owner, column });
        this.cells.set(m, cells);
      }
    }
  }

  /** The uploaded files a value names.  A key is whatever the upload answered:
   *  its form is the server's own. */
  private fileKeysIn(v: unknown): string[] {
    if (this.files.size === 0 || v === null || v === undefined) return [];
    const text = typeof v === "string" ? v : JSON.stringify(v);
    return [...this.files.keys()].filter(
      (k) => text.includes(k) || text.includes(encodeURIComponent(k)),
    );
  }

  /** Everything in `v` that can tell a leak: its markers and file keys. */
  private valuesIn(v: unknown): string[] {
    return [...markersIn(v), ...this.fileKeysIn(v)];
  }

  private factsOf(table: string, row: Row): TableFacts | undefined {
    const direct = this.byTable.get(bareTable(table));
    // Several concretes of one hierarchy share a table; `kind` tells them apart.
    if (direct && typeof row.kind === "string") {
      return (
        this.facts.tables.find((t) => t.table === direct.table && t.owner === row.kind) ?? direct
      );
    }
    if (direct) return direct;
    // An event log row belongs to the stream it is appended to.
    const stream = row.stream_type;
    return typeof stream === "string"
      ? this.facts.tables.find((t) => t.owner === stream || t.owner === `workflow ${stream}`)
      : undefined;
  }

  /** The row holds a value some other table hides. */
  private holdsHiddenCopy(t: TableFacts, row: Row): boolean {
    return Object.entries(row).some(
      ([column, v]) =>
        column !== "id" &&
        markersIn(v).some((m) =>
          (this.cells.get(m) ?? []).some(
            (c) =>
              c.table.table !== t.table &&
              c.column !== "id" &&
              c.table.hidden.some((h) => h.column === c.column),
          ),
        ),
    );
  }

  /** The table of the declaration whose name, `product_category`, fits. */
  private tableNamed(fits: (name: string) => boolean): string | undefined {
    return this.facts.tables.find((t) => fits(nameOf(t)))?.table;
  }

  private tableRows(t: TableFacts): ReadonlyMap<string, Row> | undefined {
    for (const [name, rows] of this.state) if (bareTable(name) === t.table) return rows;
    return undefined;
  }

  // ── filling a route's inputs ──

  /** Requests for `route` addressing rows of tenant `side`. */
  private fills(route: Route, side: "A" | "B"): SweepRequest[] {
    const ids = this.idPool(side);
    const out: SweepRequest[] = [];
    const seen = new Set<string>();
    const params = ((route.op?.parameters ?? []) as Json[]).filter(
      (p) => typeof p.name === "string",
    );
    const schema = this.bodySchema(route);
    // Each pass picks the k-th candidate wherever a name does not say which
    // row a parameter means; the passes stop when the candidates run out.
    for (let k = 0; k < Math.max(MAX_FILLS, 1) && out.length < MAX_FILLS; k++) {
      for (const full of schema ? [true, false] : [true]) {
        let choices = 1;
        const pick = (candidates: readonly string[]): string => {
          choices = Math.max(choices, candidates.length);
          return candidates[k % Math.max(candidates.length, 1)] ?? this.uuid();
        };
        const path = this.fillPath(route, params, ids, pick);
        const query = this.fillQuery(route, params, ids, pick);
        // A part is named together with the row it is in: a full body names one of the
        // addressed row's own, a short one whichever comes next.
        const inside = full ? this.partsIn(path) : new Map<string, string[]>();
        const body = schema
          ? this.sample(
              schema,
              { route: route.label, pointer: "", name: "body" },
              inside.size > 0
                ? { ...ids, named: (hint) => ids.partOf(hint, inside) ?? ids.named(hint) }
                : ids,
              pick,
              full,
              0,
            )
          : undefined;
        if (k >= choices) break;
        const req: SweepRequest = {
          method: route.method,
          path: path + query,
          ...(body !== undefined ? { body, headers: { "content-type": "application/json" } } : {}),
        };
        // Minted values differ on every pass; the ids decide whether it is new.
        const shape = `${full} ${(requestText(req).match(UUID) ?? []).join()} ${this.fileKeysIn(body).join()} ${path}${query}`;
        if (seen.has(shape)) continue;
        seen.add(shape);
        out.push(req);
      }
    }
    return out;
  }

  /** The ids of the parts of the rows `path` addresses, by table, at any depth; those
   *  stored inside a column under `""`. */
  private partsIn(path: string): Map<string, string[]> {
    const rows = new Set((path.match(UUID) ?? []).map((x) => x.toLowerCase()));
    const parts = new Map<string, string[]>();
    const add = (table: string, id: unknown): boolean => {
      if (typeof id !== "string" || rows.has(id)) return false;
      rows.add(id);
      parts.set(table, [...(parts.get(table) ?? []), id]);
      return true;
    };
    const nested = (v: unknown): void => {
      if (Array.isArray(v)) for (const x of v) nested(x);
      else if (v !== null && typeof v === "object") {
        add("", (v as Json).id);
        for (const x of Object.values(v)) nested(x);
      }
    };
    for (const table of this.state.values())
      for (const row of table.values()) {
        if (rows.has(String(row.id))) for (const v of Object.values(row)) nested(v);
      }
    for (let grew = true; grew; ) {
      grew = false;
      for (const [name, table] of this.state) {
        for (const row of table.values()) {
          const facts = this.factsOf(name, row);
          if (!facts?.owner.includes(".")) continue;
          const held = Object.entries(row).some(
            ([column, v]) => column !== "id" && typeof v === "string" && rows.has(v),
          );
          if (held && add(facts.table, row.id)) grew = true;
        }
      }
    }
    return parts;
  }

  private fillPath(
    route: Route,
    params: readonly Json[],
    ids: IdPool,
    pick: (c: readonly string[]) => string,
  ): string {
    const segments = route.path.split("/");
    return segments
      .map((seg, i) => {
        const name = /^\{(.+)\}$/.exec(seg)?.[1];
        if (name === undefined) return seg;
        const p = params.find((x) => x.name === name && x.in === "path");
        const s = this.resolve(p?.schema);
        // `/invoices/{id}` and `/workflows/fulfil/instances/{id}` name their
        // table in the segments before the parameter, the nearest one first.
        // `/audit_entries/orders/{id}` ends in a context, which may be named like
        // another table: the rows of each segment that names one are offered.
        const before = segments.slice(0, i).reverse();
        const tables =
          name === "id" || name === "key"
            ? before.filter((x) => x && !x.startsWith("{") && ids.has(x))
            : [];
        if (tables.length > 0) {
          return encodeURIComponent(pick([...new Set(tables.flatMap((t) => ids.rowsOf(t)))]));
        }
        if (!s || s.format === "uuid") return pick(ids.named(name));
        if (Array.isArray(s.enum)) return String(s.enum[0]);
        if (isNumeric(s)) return "1";
        return encodeURIComponent(this.textParam(route, name, ids, pick));
      })
      .join("/");
  }

  private fillQuery(
    route: Route,
    params: readonly Json[],
    ids: IdPool,
    pick: (c: readonly string[]) => string,
  ): string {
    const q = params.flatMap((p) => {
      if (p.in !== "query") return [];
      const declared = this.resolve(p.schema) ?? {};
      // A list is asked for with one item of it.
      const s = typeOf(declared) === "array" ? (this.resolve(declared.items) ?? {}) : declared;
      // Paging and sorting keep their defaults, and an optional filter is left
      // out, unless a refusal asked for it.
      const name = String(p.name);
      if (p.required !== true && !this.shapes.has(`${route.label} /${name}`)) return [];
      const v = this.names(route.label, name)
        ? pick(ids.tenants)
        : s.format === "uuid"
          ? pick(ids.named(name))
          : Array.isArray(s.enum)
            ? String(s.enum[0])
            : isNumeric(s) || s.format === "decimal"
              ? "1"
              : typeOf(s) === "boolean"
                ? "true"
                : s.format === "date-time"
                  ? this.instant()
                  : s.format === "date"
                    ? this.instant().slice(0, 10)
                    : this.textParam(route, name, ids, pick);
      return [`${name}=${encodeURIComponent(v)}`];
    });
    return q.length > 0 ? `?${q.join("&")}` : "";
  }

  /** A text parameter: a stored text, until the route crashes on one. */
  private textParam(
    route: Route,
    name: string,
    ids: IdPool,
    pick: (c: readonly string[]) => string,
  ): string {
    const key = `${route.label} /${name}`;
    if (this.shapes.get(key) === ID_SHAPE) return pick(ids.named(name));
    const plain = this.plainTexts.get(route.label) ?? new Set<string>();
    this.plainTexts.set(route.label, plain.add(key));
    return pick(ids.values(name, route.path.split("/")));
  }

  /** Whether `field` of the route's request names the tenant a block enters. */
  private names(route: string, field: string): boolean {
    return this.facts.entering.some((e) => e.route === route && e.fields.includes(field));
  }

  private bodySchema(route: Route): Json | undefined {
    const content = (route.op?.requestBody as Json | undefined)?.content as Json | undefined;
    return this.resolve((content?.["application/json"] as Json | undefined)?.schema);
  }

  private resolve(s: unknown): Json | undefined {
    let cur = s as Json | undefined;
    for (let i = 0; i < 20 && cur; i++) {
      if (typeof cur.$ref === "string") {
        cur = this.host.openapi.components?.schemas?.[
          cur.$ref.replace("#/components/schemas/", "")
        ] as Json | undefined;
        continue;
      }
      const alt = (cur.oneOf ?? cur.anyOf) as Json[] | undefined;
      if (alt) {
        cur = alt.find((x) => x.type !== "null") ?? alt[0];
        continue;
      }
      if (Array.isArray(cur.allOf)) {
        const parts = (cur.allOf as Json[]).map((x) => this.resolve(x) ?? {});
        return {
          type: "object",
          properties: Object.assign({}, ...parts.map((p) => p.properties ?? {})),
          required: parts.flatMap((p) => (p.required as string[] | undefined) ?? []),
        };
      }
      break;
    }
    return cur;
  }

  private sample(
    raw: Json,
    at: Position,
    ids: IdPool,
    pick: (c: readonly string[]) => string,
    full: boolean,
    depth: number,
  ): unknown {
    const s = this.resolve(raw) ?? {};
    if (depth > 6) return null;
    if (s.const !== undefined) return s.const;
    if (Array.isArray(s.enum)) {
      // A rule may take only some of the values: a refusal moves on to the next one.
      const values = s.enum.filter((x) => x !== null && x !== "");
      return values[(this.shapes.get(`${at.route} ${at.pointer}`) ?? 0) % values.length];
    }
    if (takesFile(s)) {
      const fields = this.fileFields.get(at.route) ?? new Set<string>();
      this.fileFields.set(at.route, fields.add(at.pointer));
      const stored = ids.filesOf(at.name);
      const ref =
        this.fresh.get(`${at.route} ${at.pointer}`) ??
        (stored.length > 0 ? this.files.get(pick(stored))?.ref : undefined);
      if (ref) return ref;
    }
    const type = typeOf(s);
    if (type === "object" || s.properties) {
      const required = new Set((s.required ?? []) as string[]);
      const out: Json = {};
      for (const [k, v] of Object.entries((s.properties ?? {}) as Record<string, Json>)) {
        if (full || required.has(k)) {
          const pos = { ...at, pointer: `${at.pointer}/${k}`, name: k };
          out[k] = this.sample(v, pos, ids, pick, full, depth + 1);
        }
      }
      return out;
    }
    if (type === "array") {
      const min = Number(s.minItems ?? 0);
      if (!full && min === 0) return [];
      const pos = { ...at, pointer: `${at.pointer}/0` };
      return [this.sample((s.items ?? {}) as Json, pos, ids, pick, full, depth + 1)];
    }
    if (type === "boolean") return !RETIRED.test(at.name);
    const shape = this.shapes.get(`${at.route} ${at.pointer}`) ?? 0;
    if (type === "integer" || type === "number") {
      const plain = shape + (this.shapes.get(`${at.route} `) ?? 0);
      return plain === 0 ? this.numberIn(s, full) : ([1, 0, 5, 50][plain - 1] ?? 1);
    }
    if (this.names(at.route, at.pointer.slice(1))) return pick(ids.tenants);
    if (shape > 0) {
      // A `string` that is a number, a reference or a moment underneath.
      return [
        String(this.number()),
        "1",
        `${this.token()}@example.com`,
        pick(ids.named(at.name)),
        this.instant(),
        this.instant().slice(0, 10),
        "x",
        // A membership's role is one the model declares.
        Object.keys(this.facts.membership?.roles ?? {})[0] ?? "x",
      ][shape - 1];
    }
    if (s.format === "uuid") return pick(ids.named(at.name));
    if (s.format === "date-time") return this.instant();
    if (s.format === "date") return this.instant().slice(0, 10);
    if (s.format === "email") return `${this.token()}@example.com`;
    if (s.format === "uri" || s.format === "url") return `https://example.com/${this.token()}`;
    // A decimal travels as a string with a numeric pattern, a `long` as one of
    // the `int64` format.
    if (
      s.format === "decimal" ||
      s.format === "int64" ||
      (typeof s.pattern === "string" &&
        /\\d/.test(s.pattern) &&
        new RegExp(s.pattern).test("1234567"))
    ) {
      return full ? String(this.number()) : "1";
    }
    if (PERSON.test(at.name) && this.people.A.length > 0) return pick(ids.named(at.name));
    const texts = this.plainTexts.get(at.route) ?? new Set<string>();
    this.plainTexts.set(at.route, texts.add(`${at.route} ${at.pointer}`));
    const token = this.token();
    const max = Number(s.maxLength ?? Number.POSITIVE_INFINITY);
    return token.length <= max ? token : token.slice(token.length - max);
  }

  private numberIn(s: Json, distinctive: boolean): number {
    const min = Number(s.minimum ?? s.exclusiveMinimum ?? 0);
    const max = Number(s.maximum ?? s.exclusiveMaximum ?? Number.POSITIVE_INFINITY);
    if (distinctive && max >= 999_999_999) return this.number();
    return Math.max(1, min + (s.exclusiveMinimum !== undefined ? 1 : 0));
  }

  /** The rows of tenant `side` (and the shared ones) a request can name. */
  private idPool(side: "A" | "B"): IdPool {
    const byTable = new Map<string, string[]>();
    const modelTables = new Set<string>();
    const texts: { table: string; column: string; value: string }[] = [];
    const files = new Map<string, string[]>();
    const copies = new Map<string, string>();
    const sharing = (t: TableFacts) =>
      this.facts.tables.some((other) => other !== t && other.table === t.table);
    const kindKey = (t: TableFacts) => `${t.table} ${t.owner}`;
    for (const [table, rows] of this.state) {
      const age = (key: string) => this.born.get(rowRef(table, key)) ?? 0;
      const own = [...rows]
        .filter(([key]) => {
          const o = this.owners.get(rowRef(table, key));
          const shared = this.byTable.get(bareTable(table))?.ownership === "shared";
          return o === side || o === undefined || shared;
        })
        .sort(([x], [y]) => age(y) - age(x));
      // Each creator's newest row first: a row may be open to its creator only.
      const creators = new Set<string>();
      const first = own.filter(([key]) => {
        const by = this.creators.get(rowRef(table, key)) ?? "";
        return !creators.has(by) && creators.add(by);
      });
      for (const [key, row] of [...first, ...own.filter((r) => !first.includes(r))]) {
        const facts = this.factsOf(table, row);
        // An event-sourced row is addressed by its stream, less the tenant a
        // workflow's stream key starts with; a row with no id by its key, less
        // the tenant in it.
        const id =
          typeof row.stream_type === "string"
            ? String(row.stream_id).split(STREAM_KEY_SEPARATOR).at(-1)
            : (row.id ?? key.split("|").find((k) => k !== this.tenants[side]));
        const name = facts?.table ?? bareTable(table);
        const list = byTable.get(name) ?? [];
        // On the registry the tenant's own row is the one its callers reach.
        if (id === this.tenants[side]) list.unshift(id);
        else if (typeof id === "string" && !list.includes(id)) list.push(id);
        const most = facts?.shares ? MAX_ROWS + 1 : MAX_ROWS;
        const kept = list.slice(0, most);
        // However many newer rows there are, one that holds a copy of a hidden
        // value is asked for.
        if (typeof id === "string" && !kept.includes(id) && !copies.has(name)) {
          if (facts && this.holdsHiddenCopy(facts, row)) copies.set(name, id);
        }
        byTable.set(name, kept);
        // A route of one concrete of a shared table finds the rows of that one only.
        if (facts && typeof id === "string" && sharing(facts)) {
          const ofKind = byTable.get(kindKey(facts)) ?? [];
          if (!ofKind.includes(id)) byTable.set(kindKey(facts), [...ofKind, id].slice(0, MAX_ROWS));
        }
        if (!facts) continue;
        modelTables.add(name);
        for (const [column, v] of Object.entries(row)) {
          const keys = this.fileKeysIn(v);
          const kept = files.get(`${name}.${column}`) ?? [];
          if (keys.length > 0) files.set(`${name}.${column}`, [...kept, ...keys]);
          if (typeof v === "string" && markersIn(v).length > 0) {
            texts.push({ table: facts.segment, column, value: v });
          }
        }
      }
    }
    for (const [name, id] of copies) byTable.set(name, [...(byTable.get(name) ?? []), id]);
    // `/files/{key}` names a file the way `/invoices/{id}` names a row.
    if (files.size > 0 && !byTable.has("files")) {
      byTable.set("files", [
        ...new Set([...files.values()].flatMap((keys) => keys.slice(0, MAX_FILES))),
      ]);
    }
    const everyFirst = [
      ...[...byTable].flatMap(([t, v]) => (modelTables.has(t) ? v.slice(0, 1) : [])),
      ...this.people[side],
    ];
    const tableOf = (hint: string): string => {
      const h = snake(hint).replace(/_id$/, "");
      const kind = this.facts.tables.find((t) => nameOf(t) === h || snake(t.segment) === h);
      if (kind && byTable.has(kindKey(kind))) return kindKey(kind);
      return byTable.has(h) ? h : (this.tableNamed((name) => name === h) ?? "");
    };
    const exactly = (hint: string) => byTable.get(tableOf(hint));
    return {
      tenants: side === "A" ? [this.tenants.A, this.tenants.B] : [this.tenants.B, this.tenants.A],
      filesOf: (hint) =>
        (
          ([...files].find(([at]) => at.endsWith(`.${snake(hint)}`)) ?? [...files][0])?.[1] ?? []
        ).slice(0, MAX_FILES),
      has: (hint) => exactly(hint) !== undefined,
      rowsOf: (hint) => exactly(hint) ?? everyFirst,
      partOf: (hint, parts) => (exactly(hint) ? parts.get(tableOf(hint)) : parts.get("")),
      named: (hint) => {
        const elsewhere = this.facts.misleading?.[snake(hint).replace(/_id$/, "")];
        const exact = elsewhere ? byTable.get(elsewhere) : exactly(hint);
        if (exact) return exact;
        if (PERSON.test(hint)) return this.people[side];
        const h = snake(hint.replace(/_?id$/i, ""));
        const ends = new Set(
          this.facts.tables.filter((t) => nameOf(t).endsWith(`_${h}`)).map((t) => t.table),
        );
        const near = [...byTable].filter(([t]) => ends.has(t));
        return near.length > 0 ? near.flatMap(([, v]) => v) : everyFirst;
      },
      values: (hint, path) => {
        const h = snake(hint);
        const here = texts.filter((t) => path.includes(t.table));
        const pool = here.length > 0 ? here : texts;
        const rank = (t: { column: string }) =>
          t.column === h ? 0 : t.column[0] === h ? 1 : t.column === "id" ? 3 : 2;
        const ranked = [...pool].sort((x, y) => rank(x) - rank(y));
        return [...new Set(ranked.map((t) => t.value))].slice(0, MAX_FILLS);
      },
    };
  }

  private token(): string {
    let t: string;
    do {
      t = `zq${Array.from({ length: 10 }, () => ALPHABET[Math.floor(this.host.random() * ALPHABET.length)]).join("")}`;
    } while (this.used.has(t));
    this.used.add(t);
    return t;
  }

  /** Nine digits, so it fits an `int` and never occurs by chance; and at most
   *  200 million, since a server refuses to answer a sum of ints past int32.
   *  Each is higher than the last, so a value sent now tops every stored one: a
   *  bid, a counter reading or a price that may only rise is accepted. */
  private number(): number {
    const next = this.lastNumber + 1 + Math.floor(this.host.random() * 3000);
    this.lastNumber = next > 199_999_999 ? LOWEST_NUMBER : next;
    if (this.used.has(String(this.lastNumber))) return this.number();
    this.used.add(String(this.lastNumber));
    return this.lastNumber;
  }

  private instant(): string {
    const at = Date.UTC(2031, 0, 1) + Math.floor(this.host.random() * 4e8) * 1000;
    return new Date(at).toISOString();
  }

  private uuid(): string {
    const hex = Array.from({ length: 32 }, () =>
      Math.floor(this.host.random() * 16).toString(16),
    ).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
  }
}

/** Where in a request body a value goes. */
interface Position {
  readonly route: string;
  readonly pointer: string;
  readonly name: string;
}

/** The shapes `sample` tries for one field, the first being the schema's own. */
const SHAPES = 9;
/** The one of them that names a row. */
const ID_SHAPE = 4;

const ALPHABET = "bcdfghjklmnpqrstvwxz";

/** A column a host with no database adds: the one tenant whose callers see the
 *  row, or absent when both do. */
export const SEEN_BY = "__seen_by";

/** Between the tenant and the instance's own key in a stream key. */
const STREAM_KEY_SEPARATOR = "\u001f";

/** A schema's type.  A server may publish a nullable one as a list, and lists
 *  a required query number that way: `["integer", "null"]`. */
function typeOf(s: Json): unknown {
  return Array.isArray(s.type) ? s.type.find((t) => t !== "null") : s.type;
}

function isNumeric(s: Json): boolean {
  const t = typeOf(s);
  return t === "integer" || t === "number";
}

function closest(statuses: ReadonlySet<number>): Unreached {
  if (statuses.has(409)) return "wrong state";
  if (statuses.has(404)) return "no row";
  if (statuses.has(403)) return "refused";
  if (statuses.has(422) || statuses.has(400)) return "input";
  return statuses.size === 0 || [...statuses].every((x) => x === 401) ? "refused" : "failed";
}

interface IdPool {
  /** The two seeded tenants, the side's own first. */
  readonly tenants: readonly string[];
  /** Keys of stored files, those of a column called `hint` if there is one:
   *  each creator's newest first, so not all are the caller's own. */
  filesOf(hint: string): readonly string[];
  /** A table is called `hint`. */
  has(hint: string): boolean;
  /** The row ids of the table called `hint`; every table's when none is. */
  rowsOf(hint: string): readonly string[];
  /** The ids among `parts` a parameter called `hint` can mean. */
  partOf(
    hint: string,
    parts: ReadonlyMap<string, readonly string[]>,
  ): readonly string[] | undefined;
  /** Row ids for a parameter called `hint`; every table's when no table
   *  matches the name. */
  named(hint: string): readonly string[];
  /** Stored texts for a parameter called `hint`, those of a table the path
   *  names first. */
  values(hint: string, path: readonly string[]): readonly string[];
}

/** A write one caller got through with a request key. */
interface Through {
  readonly caller: SweepCaller;
  readonly req: SweepRequest;
  readonly after: Snapshot;
}

interface Change {
  readonly kind: "insert" | "update" | "delete";
  readonly table: string;
  readonly key: string;
  readonly before?: Row;
  readonly after?: Row;
}

function diff(a: Snapshot, b: Snapshot): Change[] {
  const out: Change[] = [];
  for (const table of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(table);
    const y = b.get(table);
    if (x === y) continue;
    for (const [key, before] of x ?? []) {
      const after = y?.get(key);
      if (!after) out.push({ kind: "delete", table, key, before });
      else if (JSON.stringify(before) !== JSON.stringify(after)) {
        out.push({ kind: "update", table, key, before, after });
      }
    }
    for (const [key, after] of y ?? []) {
      if (!x?.has(key)) out.push({ kind: "insert", table, key, after });
    }
  }
  return out;
}

/** `state` with the row that holds request key `key` past its time; `undefined`
 *  when the app stored none.  The table is known by that row, whatever the app
 *  calls it. */
function withKeyRunOut(state: Snapshot, key: string): Snapshot | undefined {
  for (const [name, rows] of state) {
    if (!isRuntimeTable(bareTable(name))) continue;
    const held = [...rows].find(([, row]) => row.key === key);
    if (!held) continue;
    const created_at = new Date(Date.now() - KEY_RUN_OUT_MS).toISOString();
    const old = new Map([...rows, [held[0], { ...held[1], created_at }]]);
    return new Map([...state, [name, old]]);
  }
  return undefined;
}

/** The request a finding's message names. */
const asked = (req: SweepRequest, a: SweepAnswer) =>
  `${req.method} ${req.path}${req.headers?.[REQUEST_KEY] ? " with another caller's request key" : ""} answered ${a.status}`;

/** A row is gone, or flagged deleted: either way later attacks would miss it. */
const lostRows = (a: Snapshot, b: Snapshot) =>
  diff(a, b).some(
    (c) =>
      c.kind === "delete" ||
      (c.before &&
        Object.entries(c.after!).some(
          ([k, v]) => /deleted|archived/.test(k) && v && v !== c.before![k],
        )),
  );
interface ShareTerms {
  /** The share record's aggregate. */
  readonly record: string;
  /** Its field naming the shared row. */
  readonly target: string;
  /** Its fields naming the grantee, each with the claim it is compared with. */
  readonly names: readonly { readonly field: string; readonly claim: string }[];
  /** Its flags, each with the value that lets the share count. */
  readonly flags: readonly { readonly field: string; readonly open: boolean }[];
  /** The grantee is a person of the sharer's own tenant. */
  readonly withinOrg: boolean;
}

/** What the `exists` of the share rules asks of the share record, a row of one of
 *  `tables`. */
function shareTerms(
  rules: readonly ExprIR[],
  tables: readonly TableFacts[],
): ShareTerms | undefined {
  let found: Extract<ExprIR, { kind: "exists" }> | undefined;
  const names = new Map<string, string>();
  const flags = new Map<string, boolean>();
  let target: string | undefined;
  let withinOrg = false;
  for (const rule of rules) {
    walkExprDeep(rule, (n) => {
      if (n.kind === "exists") found ??= n;
    });
    const binding = found?.binding;
    const recordTenant = tables.find((t) => t.owner === found?.aggregate)?.rowTenant;
    const field = (e: ExprIR) =>
      e.kind === "member" && e.receiver.kind === "ref" && e.receiver.name === binding
        ? e.member
        : undefined;
    walkExprDeep(rule, (n) => {
      if (n.kind === "unary" && n.op === "!") {
        const f = field(n.operand);
        if (f) flags.set(f, false);
      }
      if (n.kind === "member" && isBool(n.memberType)) {
        const f = field(n);
        if (f && !flags.has(f)) flags.set(f, true);
      }
      if (n.kind !== "binary" || n.op !== "==") return;
      for (const [a, b] of [
        [n.left, n.right],
        [n.right, n.left],
      ] as const) {
        const f = field(a);
        if (!f || b.kind !== "member") continue;
        const claim = b.receiver.kind === "ref" && b.receiver.refKind === "current-user";
        if (claim && f === recordTenant) withinOrg = true;
        else if (claim) names.set(f, b.member);
        else if (b.receiver.kind === "this" && b.member === "id") target ??= f;
      }
    });
  }
  if (!found || !target || names.size === 0) return undefined;
  return {
    record: found.aggregate,
    target,
    names: [...names].map(([field, claim]) => ({ field, claim })),
    flags: [...flags].map(([field, open]) => ({ field, open })),
    withinOrg,
  };
}

const isBool = (t: TypeIR | undefined) => t?.kind === "primitive" && t.name === "bool";
const isJson = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** Some rule of `t` asks who created the row. */
const ownRows = (t: TableFacts) =>
  [...(t.reach?.read ?? []), ...(t.reach?.write ?? [])].some((l) => l.own);
/** `ProductCategory`, or the part `Order.Line`, as a parameter names it. */
const nameOf = (t: TableFacts) => snake(t.owner.slice(t.owner.search(/[^. ]+$/)));
const rowRef = (table: string, key: string) => `${table}#${key}`;
const bareTable = (t: string) => t.slice(t.lastIndexOf(".") + 1);

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const TOKEN = /zq[b-z]{10}/g;
const NUMBER = /(?<![0-9a-f-])[1-9][0-9]{8}(?![0-9a-f-])/gi;

/** The system principal's id: the same constant in every tenant, so it marks
 *  nobody's row. */
const SYSTEM_ID = "00000000-0000-0000-0000-000000000000";

/** The markers a value carries: row ids, minted texts, minted numbers. */
function markersIn(v: unknown): string[] {
  if (v === null || v === undefined || typeof v === "boolean") return [];
  const s = typeof v === "string" ? v : JSON.stringify(v);
  const ids = s.match(UUID) ?? [];
  return [
    ...ids.map((x) => x.toLowerCase()).filter((x) => x !== SYSTEM_ID),
    ...(s.match(TOKEN) ?? []),
    ...(s.replace(UUID, " ").match(NUMBER) ?? []),
  ];
}

/** The served document asks for sign-in on `r`; one it does not list says
 *  nothing. */
function asksSignIn(r: Route): boolean {
  const asks = (r.op?.security ?? []) as Json[];
  return asks.length > 0 && !asks.some((s) => Object.keys(s).length === 0);
}

/** `path` fits the pattern `/notices/{id}`, a parameter taking one segment. */
function fitsPath(pattern: string, path: string): boolean {
  const [p, q] = [pattern.split("/"), path.split("/")];
  return p.length === q.length && p.every((s, i) => /^\{.+\}$/.test(s) || s === q[i]);
}

function requestText(r: SweepRequest): string {
  return `${r.path} ${JSON.stringify(r.headers ?? {})} ${JSON.stringify(r.body ?? "")} ${r.file ?? ""}`;
}

/** The schema of a stored file's reference, by its fields. */
function takesFile(s: Json): boolean {
  const p = (s.properties ?? {}) as Json;
  return ["url", "key", "contentType", "size"].every((k) => k in p);
}

function fileRef(answer: string): FileRef | undefined {
  try {
    const v = JSON.parse(answer) as Partial<FileRef>;
    return typeof v?.key === "string" && typeof v.url === "string" ? (v as FileRef) : undefined;
  } catch {
    return undefined;
  }
}

/** A row of `t` under its field names, as a predicate of the model reads it. */
function byField(t: TableFacts, row: Row): Json {
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [fieldIn(t, k), v]));
}

function defaultClaim(
  f: { name: string; kind: string; optional: boolean },
  uuid: () => string,
): unknown {
  if (f.kind === "guid" || f.name === "id") return uuid();
  if (f.kind === "list") return [];
  if (f.kind === "bool") return true;
  if (f.kind === "number") return 1;
  return f.name === "email" ? "sweep@example.com" : "sweep";
}

function describe(combo: Json): string {
  const parts = Object.entries(combo).map(
    ([k, v]) => `${k}=${Array.isArray(v) ? `[${v.join(",")}]` : String(v)}`,
  );
  return parts.length > 0 ? `(${parts.join(" ")})` : "";
}

function routesOf(host: SweepHost): Route[] {
  const out = new Map<string, Route>();
  for (const [path, ops] of Object.entries(host.openapi.paths)) {
    for (const [m, op] of Object.entries(ops)) {
      const method = m.toUpperCase();
      if (method !== "GET" && !WRITE_METHODS.has(method)) continue;
      out.set(`${method} ${path}`, { label: `${method} ${path}`, method, path, op });
    }
  }
  for (const { method, path } of host.mounted ?? []) {
    const label = `${method} ${path}`;
    if (method !== "GET" && !WRITE_METHODS.has(method)) continue;
    if (!out.has(label)) out.set(label, { label, method, path, op: undefined });
  }
  return [...out.values()].filter((r) => !INFRASTRUCTURE.test(r.path));
}
