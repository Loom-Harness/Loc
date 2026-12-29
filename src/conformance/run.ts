// The probe executor: runs a `ProbeSet` against a server over HTTP and
// answers one verdict per probe, each naming the model rule it tests.
//
// Pure apart from the `fetch` and the token minter it is handed, so the same
// executor runs from the CLI, the `loom_conformance` tool and the tests.  Each
// probe gets its own tenant values, principal ids and run marker, so probes
// never see each other's rows and a run needs no reset (harness contract,
// `docs/harness-contract.md`).

import type { Caller, Check, Probe, ProbeSet, ProbeStep, ProbeTier } from "./probes.js";
import { fillRunText } from "./run-text.js";

/** Who mints the tokens the probes present: the gate's own issuer. */
export interface TokenMinter {
  /** A valid access token carrying `claims` (by claim path). */
  mint(claims: Readonly<Record<string, unknown>>): Promise<string>;
  /** A token the server must refuse: signed by a key the issuer does not
   *  publish, expired, naming another issuer, minted for another audience, or
   *  whose `token_use` says it is no access token. */
  bad(
    claims: Readonly<Record<string, unknown>>,
    kind: "forged" | "expired" | "wrong-issuer" | "wrong-audience" | "wrong-use",
  ): Promise<string>;
}

export interface RunEnv {
  readonly baseUrl: string;
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly tokens: TokenMinter;
  /** A fresh UUID. */
  readonly uuid: () => string;
  /** Distinguishes this run's rows from every earlier run's. */
  readonly runId: string;
  /** Called with each exchange, for the wire-contract tier. */
  readonly observe?: (x: Exchange) => void;
}

/** One request and its answer. */
export interface Exchange {
  readonly probe: string;
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/** One failed check, with the tier it belongs to. */
export interface Failure {
  readonly tier: ProbeTier;
  readonly step: number;
  readonly message: string;
}

export interface ProbeResult {
  readonly id: string;
  readonly rule: Probe["rule"];
  readonly tier: ProbeTier;
  readonly entry: string;
  readonly promise?: Probe["promise"];
  readonly subject: Probe["subject"];
  readonly title: string;
  /** `fail`: a binding check failed; `error`: the probe could not set up its
   *  state (the server refused a valid seed), so the rule was not judged —
   *  that fails the gate too. */
  readonly verdict: "pass" | "fail" | "error";
  readonly failures: readonly Failure[];
}

/** Run every probe of `set`, one after another. */
export async function runProbes(set: ProbeSet, env: RunEnv): Promise<ProbeResult[]> {
  const out: ProbeResult[] = [];
  for (const probe of set.probes) out.push(await runProbe(set, probe, env));
  return out;
}

export async function runProbe(set: ProbeSet, probe: Probe, env: RunEnv): Promise<ProbeResult> {
  const vars: Record<string, string> = {
    run: `${env.runId}${probe.id.toLowerCase()}`,
    absent: env.uuid(),
    "tenant:A": tenantValue(set, env, "a"),
    "tenant:B": tenantValue(set, env, "b"),
  };
  const claims = new Map<string, Record<string, unknown>>();
  for (const [name, spec] of Object.entries(probe.principals)) {
    const sub = env.uuid();
    vars[`sub:${name}`] = sub;
    // Placeholders naming a saved variable (a registry row's id as the
    // tenant claim) stay until the token is minted.
    claims.set(name, fill(spec.claims, { ...vars, sub }, env) as Record<string, unknown>);
    if (spec.member) vars[`member:${name}`] = fillString(spec.member.email, { ...vars, sub });
  }
  const failures: Failure[] = [];
  let errored = false;
  let attack: ProbeStep["after"];
  for (let i = 0; i < probe.steps.length; i++) {
    const step = probe.steps[i]!;
    if (step.after && step.after !== attack) continue;
    let answer: Answer;
    try {
      answer = await send(set, probe, step, vars, claims, env);
      for (let n = 0; n < RETRIES && step.retryOn?.includes(answer.status); n++) {
        await new Promise((r) => setTimeout(r, RETRY_MS));
        answer = await send(set, probe, step, vars, claims, env);
      }
    } catch (err) {
      failures.push({
        tier: probe.tier,
        step: i,
        message: `${step.method} ${step.path}: ${errMsg(err)}`,
      });
      errored = true;
      break;
    }
    if (step.role === "attack") {
      attack = answer.status >= 200 && answer.status < 300 ? "accepted" : "refused";
    }
    const failed = checkAll(step, answer, vars, probe.tier);
    for (const [k, ptr] of Object.entries(step.save ?? {})) {
      const v = ptr.startsWith("header:")
        ? answer.headers[ptr.slice(7).toLowerCase()]
        : pointerOf(answer.json, ptr);
      if (v !== undefined && v !== null) vars[k] = typeof v === "string" ? v : JSON.stringify(v);
    }
    if (failed.length > 0) {
      const where = `${step.method} ${fillString(step.path, vars)} as ${callerLabel(step.as)} answered ${answer.status} ${answer.text.slice(0, 200)}`;
      for (const f of failed)
        failures.push({ tier: f.tier, step: i, message: `${f.message} — ${where}` });
      if (step.role === "setup" && failed.some((f) => f.tier !== "convention")) {
        errored = true;
        break;
      }
    }
  }
  const binding = failures.some((f) => f.tier !== "convention");
  return {
    id: probe.id,
    rule: probe.rule,
    tier: probe.tier,
    entry: probe.entry,
    ...(probe.promise ? { promise: probe.promise } : {}),
    subject: probe.subject,
    title: probe.title,
    verdict: errored ? "error" : binding ? "fail" : "pass",
    failures,
  };
}

/** How often, and how far apart, a step's `retryOn` statuses are retried. */
const RETRIES = 25;
const RETRY_MS = 200;

interface Answer {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly text: string;
  readonly json: unknown;
}

async function send(
  set: ProbeSet,
  probe: Probe,
  step: ProbeStep,
  vars: Record<string, string>,
  claims: Map<string, Record<string, unknown>>,
  env: RunEnv,
): Promise<Answer> {
  const path = fillString(step.path, vars, encodeURIComponent);
  // An id no answer gave: a 404 for the placeholder would read as a hidden row.
  const unfilled = /\{\{[^}]+\}\}/.exec(path);
  if (unfilled) throw new Error(`no earlier answer gave ${unfilled[0]}`);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(step.headers ?? {})) headers[k] = fillString(v, vars);
  const token = await tokenFor(step.as, claims, vars, set, env);
  if (token !== undefined) headers.authorization = `Bearer ${token}`;
  const init: RequestInit = { method: step.method, headers };
  if (step.body !== undefined) init.body = JSON.stringify(fill(step.body, vars, env));
  const res = await env.fetch(env.baseUrl.replace(/\/$/, "") + path, init);
  const text = await res.text();
  const h: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    h[k.toLowerCase()] = v;
  });
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  env.observe?.({
    probe: probe.id,
    method: step.method,
    path,
    status: res.status,
    headers: h,
    body: text,
  });
  return { status: res.status, headers: h, text, json };
}

async function tokenFor(
  as: Caller,
  claims: Map<string, Record<string, unknown>>,
  vars: Record<string, string>,
  set: ProbeSet,
  env: RunEnv,
): Promise<string | undefined> {
  if ("anonymous" in as) return undefined;
  const own = claims.get(as.principal);
  if (!own) throw new Error(`no principal ${as.principal}`);
  const byField = "token" in as ? own : { ...own, ...as.claims };
  const c = toClaimPaths(set, fill(byField, vars, env) as Record<string, unknown>);
  if (!("token" in as)) return env.tokens.mint(c);
  if (as.token === "malformed") return "not.a.jwt";
  return env.tokens.bad(c, as.token);
}

function checkAll(
  step: ProbeStep,
  a: Answer,
  vars: Record<string, string>,
  tier: ProbeTier,
): { tier: ProbeTier; message: string }[] {
  const out: { tier: ProbeTier; message: string }[] = [];
  for (const c of step.expect) {
    const msg = checkOne(c, a, vars);
    if (msg) out.push({ tier: c.tier ?? tier, message: msg });
  }
  return out;
}

function checkOne(c: Check, a: Answer, vars: Record<string, string>): string | undefined {
  switch (c.kind) {
    case "status":
      return c.in.includes(a.status) ? undefined : `expected ${c.in.join(" or ")}, got ${a.status}`;
    case "json": {
      const got = pointerOf(a.json, c.pointer);
      const want = fillValue(c.value, vars);
      return looseEqual(got, want)
        ? undefined
        : `expected ${c.pointer} = ${JSON.stringify(want)}, got ${JSON.stringify(got)}`;
    }
    case "jsonNot": {
      const got = pointerOf(a.json, c.pointer);
      const not = fillValue(c.value, vars);
      return looseEqual(got, not) ? `${c.pointer} must not be ${JSON.stringify(not)}` : undefined;
    }
    case "absent": {
      const hit = c.values
        .map((v) => fillString(v, vars))
        .find((v) => v !== "" && a.text.includes(v));
      return hit ? `the answer carries ${JSON.stringify(hit)}` : undefined;
    }
    case "present": {
      const miss = c.values.map((v) => fillString(v, vars)).find((v) => !a.text.includes(v));
      return miss ? `the answer does not carry ${JSON.stringify(miss)}` : undefined;
    }
    case "header":
      return a.headers[c.name.toLowerCase()] !== undefined ? undefined : `no ${c.name} header`;
  }
}

/** Numbers saved as strings compare equal to the number.  An object is compared
 *  by the members `want` names, each in this way: an answer may carry more of
 *  them (an optional one the request left out). */
function looseEqual(got: unknown, want: unknown): boolean {
  if (JSON.stringify(got) === JSON.stringify(want)) return true;
  if (want !== null && typeof want === "object") {
    if (got === null || typeof got !== "object") return false;
    if (Array.isArray(want) !== Array.isArray(got)) return false;
    if (Array.isArray(want) && want.length !== (got as unknown[]).length) return false;
    const held = got as Record<string, unknown>;
    return Object.entries(want).every(([k, v]) => looseEqual(held[k], v));
  }
  if (typeof want === "string" && (typeof got === "number" || typeof got === "boolean")) {
    return String(got) === want;
  }
  if (typeof want !== "string" || typeof got !== "string") return false;
  // One moment, or one amount, spelled two ways.
  if (INSTANT.test(want) && INSTANT.test(got)) return Date.parse(want) === Date.parse(got);
  return AMOUNT.test(want) && AMOUNT.test(got) && Number(want) === Number(got);
}

const INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d/;
const AMOUNT = /^-?\d{1,15}(\.\d+)?$/;

function pointerOf(json: unknown, ptr: string): unknown {
  if (ptr === "" || ptr === "/") return json;
  let cur: unknown = json;
  for (const part of ptr.slice(1).split("/")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part.replace(/~1/g, "/").replace(/~0/g, "~")];
  }
  return cur;
}

function fillString(
  s: string,
  vars: Record<string, string>,
  spell?: (own: string) => string,
): string {
  return fillRunText(s, vars.run ?? "", spell).replace(
    /\{\{([^}]+)\}\}/g,
    (m, k: string) => vars[k] ?? m,
  );
}

/** A whole-string placeholder takes the variable's value (a number saved from
 *  an answer stays a number); a placeholder inside a string is spliced.  The
 *  members of an object and the elements of a list are filled the same way. */
function fillValue(v: unknown, vars: Record<string, string>): unknown {
  if (Array.isArray(v)) return v.map((x) => fillValue(x, vars));
  if (v !== null && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillValue(x, vars)]));
  }
  if (typeof v !== "string") return v;
  const whole = /^\{\{([^}]+)\}\}$/.exec(v);
  if (whole && vars[whole[1]!] !== undefined) {
    const raw = vars[whole[1]!]!;
    const n = Number(raw);
    return raw !== "" && !Number.isNaN(n) && /^-?\d+(\.\d+)?$/.test(raw) ? n : raw;
  }
  return fillString(v, vars);
}

function fill(v: unknown, vars: Record<string, string>, env: RunEnv): unknown {
  if (typeof v === "string") return v === "{{uuid}}" ? env.uuid() : fillString(v, vars);
  if (Array.isArray(v)) return v.map((x) => fill(x, vars, env));
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = fill(x, vars, env);
    return out;
  }
  return v;
}

/** Claims by `user` field → claims by token claim path (dotted paths nest). */
export function toClaimPaths(
  set: Pick<ProbeSet, "claimPaths">,
  byField: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(byField)) {
    if (value === null || value === undefined) continue;
    const path = (set.claimPaths[field] ?? field).split(".");
    let cur = out;
    for (const seg of path.slice(0, -1)) {
      cur[seg] = (cur[seg] as Record<string, unknown> | undefined) ?? {};
      cur = cur[seg] as Record<string, unknown>;
    }
    cur[path[path.length - 1]!] = value;
  }
  return out;
}

function tenantValue(set: ProbeSet, env: RunEnv, side: string): string {
  return set.tenantFormat === "uuid"
    ? env.uuid()
    : `t${side}-${env.runId}-${env.uuid().slice(0, 8)}`;
}

function callerLabel(c: Caller): string {
  if ("anonymous" in c) return "no token";
  return "token" in c ? `${c.principal} (${c.token} token)` : c.principal;
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
