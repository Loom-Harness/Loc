// The emitted `host/idempotency.ts`, run: how long a request holds its
// `Idempotency-Key`, and how often old keys are dropped.  The module is
// transpiled as emitted; its store is an in-memory stand-in on the same clock.
// A booted case would have to hold a request open for over 30 seconds.

import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDEMPOTENCY_CLAIM_MS, IDEMPOTENCY_PURGE_MS } from "../../../src/ir/plan/effect-key.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const SOURCE = `system Shop {
  subdomain Core {
    context Work has handlers { aggregate Entry has crud { note: string } }
  }
  api WorkApi has routes(of: Core)
  storage pg { type: postgres }
  resource state { for: Work, kind: state, use: pg }
  deployable d { platform: node contexts: [Work] dataSources: [state] serves: WorkApi port: 4000 }
}
language Domain { term Entry { plural: Entries } }`;

interface Claim {
  scope: string;
  token: string;
  request_hash: string;
  status: number | null;
  content_type: string | null;
  body: string | null;
  lockedUntil: number;
}

type Next = () => Promise<void>;
type Middleware = (c: unknown, next: Next) => Promise<Response | undefined>;

const claims = new Map<string, Claim>();
let purges = 0;
let tokens = 0;
/** The isolation level the route declares. */
let level: string | undefined;

/** The claim `token` still owns: held, unanswered and not taken over. */
const owned = (key: string, token: string): Claim | undefined => {
  const c = claims.get(key);
  return c && c.status === null && c.token === token ? c : undefined;
};

const store = {
  async expire() {
    purges++;
  },
  async heldByAnother(scope: string, key: string) {
    const c = claims.get(key);
    return c !== undefined && c.scope !== scope;
  },
  async claim(scope: string, key: string, _tenant: string | null, request_hash: string) {
    const c = claims.get(key);
    if (c && (c.status !== null || c.lockedUntil >= Date.now())) return undefined;
    const lockedUntil = Date.now() + IDEMPOTENCY_CLAIM_MS;
    const token = String(++tokens);
    claims.set(key, {
      scope,
      token,
      request_hash,
      status: null,
      content_type: null,
      body: null,
      lockedUntil,
    });
    return token;
  },
  async renew(_scope: string, key: string, token: string) {
    const c = owned(key, token);
    if (c) c.lockedUntil = Date.now() + IDEMPOTENCY_CLAIM_MS;
  },
  async find(_scope: string, key: string) {
    const c = claims.get(key);
    return c && { request_hash: c.request_hash, answer: c.status === null ? undefined : c };
  },
  async release(_scope: string, key: string, token: string) {
    if (owned(key, token)) claims.delete(key);
  },
  async answer(
    _s: string,
    key: string,
    token: string,
    status: number,
    content_type: string,
    body: string,
  ) {
    const c = owned(key, token);
    if (c) Object.assign(c, { status, content_type, body });
    return c !== undefined;
  },
};

/** Fails the savepoint a request runs in, after the request has answered. */
let undone: Error | undefined;

/** A work whose transactions run their body and nothing else. */
const work = {
  open: 0,
  async transaction<T>(body: (work: unknown) => Promise<T>): Promise<T> {
    work.open++;
    try {
      const value = await body(work);
      if (work.open === 2 && undone) throw undone;
      return value;
    } finally {
      work.open--;
    }
  },
  run: (body: (db: unknown) => unknown) => body(undefined),
};

async function load(): Promise<Middleware> {
  const files = await generateSystemFiles(SOURCE);
  /** The emitted module at `path`, run with `modules` for its imports. */
  const run = (path: string, modules: Record<string, unknown>): Record<string, unknown> => {
    const source = [...files].find(([p]) => p.endsWith(path))![1];
    const js = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const mod = { exports: {} as Record<string, unknown> };
    new Function("require", "module", "exports", js)((n: string) => modules[n], mod, mod.exports);
    return mod.exports;
  };
  const crypto = await import("node:crypto");
  const idempotency = run("d/host/idempotency.ts", {
    "node:crypto": crypto,
    "hono/factory": { createMiddleware: (m: Middleware) => m },
    "hono/route": { matchedRoutes: () => [] },
    "hono/utils/handler": { findTargetHandler: () => undefined },
    "../platform/route-isolation": {
      declaredIsolation: () => level,
      declaresCount: () => false,
    },
    "../platform/work": { countsBefore: () => undefined },
    "../platform/auth/callers": { holdWork: () => {}, requestWork: () => work },
    "../platform/effect-keys": run("d/platform/effect-keys.ts", {
      "node:crypto": crypto,
      "node:async_hooks": await import("node:async_hooks"),
      "./auth/callers": { requestWork: () => ({ caller: { kind: "anonymous" } }) },
    }),
    "../platform/refused-commit": run("d/platform/refused-commit.ts", {
      "./obs/als": {},
      "./obs/metrics": {},
      "./wire": {},
    }),
    "../platform/problem-details": { frameworkProblemFields: () => ({}) },
    "../platform/wire": {
      answerProblem: (_c: unknown, status: number) => new Response(null, { status }),
      answerReplay: (stored: { status: number; body: string }) =>
        new Response(stored.body, { status: stored.status }),
    },
    "../platform/idempotency.store": { openRequestKeys: () => store },
    "../platform/store": { systemScope: () => ({}) },
  });
  return (idempotency.idempotencyKeys as (db: unknown) => Middleware)(undefined);
}

/** Sends `POST /api/entries` with key `k`; `work` is what the handler does. */
async function send(m: Middleware, work: () => Promise<Response>, key = "k"): Promise<Response> {
  const raw = new Request("http://d/api/entries", { method: "POST", body: `{"note":"n"}` });
  const c = {
    req: {
      raw,
      method: "POST",
      url: raw.url,
      path: "/api/entries",
      header: (n: string) => (n.toLowerCase() === "idempotency-key" ? key : undefined),
    },
    get: () => undefined,
    res: new Response(null),
  };
  const early = await m(c, async () => {
    c.res = await work();
  });
  return early ?? c.res;
}

const answerIn = (ms: number, status = 201) =>
  new Promise<Response>((r) => setTimeout(() => r(new Response("{}", { status })), ms));

describe("the emitted request-key middleware", () => {
  let m: Middleware;

  beforeEach(async () => {
    m = await load();
    claims.clear();
    purges = 0;
    level = undefined;
    undone = undefined;
    vi.useFakeTimers({ now: 1_800_000_000_000 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // A renewal changes the claim's row, which a fixed snapshot could not answer on.
  it.each([
    "repeatable read",
    "serializable",
  ])("lets a retry take over a request that outlives its claim at %s, and rolls that one back", async (declared) => {
    level = declared;
    const first = send(m, () => answerIn(IDEMPOTENCY_CLAIM_MS * 2));
    await vi.advanceTimersByTimeAsync(IDEMPOTENCY_CLAIM_MS + 1000);
    const second = send(m, () => answerIn(10, 202));
    await vi.advanceTimersByTimeAsync(IDEMPOTENCY_CLAIM_MS * 2);
    expect((await second).status).toBe(202);
    expect((await first).status).toBe(409);
    expect((await send(m, () => answerIn(10))).status).toBe(202);
  });

  it("answers a repeat 409 for as long as the first request runs", async () => {
    let runs = 0;
    const slow = () => {
      runs++;
      return answerIn(IDEMPOTENCY_CLAIM_MS * 4);
    };
    const first = send(m, slow);
    await vi.advanceTimersByTimeAsync(IDEMPOTENCY_CLAIM_MS * 3);
    expect((await send(m, slow)).status).toBe(409);
    await vi.advanceTimersByTimeAsync(IDEMPOTENCY_CLAIM_MS * 2);
    expect((await first).status).toBe(201);
    expect((await send(m, slow)).status).toBe(201);
    expect(runs).toBe(1);
  });

  it("stops renewing once the request has answered or failed", async () => {
    await Promise.all([send(m, () => answerIn(10)), vi.advanceTimersByTimeAsync(10)]);
    const failed = send(m, () => Promise.reject(new Error("down")), "other");
    await expect(failed).rejects.toThrow("down");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a refusal whose savepoint the database gave up on, and never a success", async () => {
    undone = new Error("current transaction is aborted");
    expect((await send(m, async () => new Response("{}", { status: 422 }))).status).toBe(422);
    expect(claims.get("k")!.status).toBe(422);
    await expect(send(m, async () => new Response("{}", { status: 201 }), "other")).rejects.toThrow(
      "aborted",
    );
    expect(claims.has("other")).toBe(false);
  });

  it("gives the key of a dead process to a retry once the claim runs out", async () => {
    await store.claim("", "k", null, "");
    // The caller's scope and this request's hash.
    const probe = send(m, () => answerIn(0), "probe");
    await vi.advanceTimersByTimeAsync(0);
    await probe;
    const { scope, request_hash } = claims.get("probe")!;
    Object.assign(claims.get("k")!, { scope, request_hash });
    expect((await send(m, () => answerIn(0))).status).toBe(409);
    await vi.advanceTimersByTimeAsync(IDEMPOTENCY_CLAIM_MS + 1);
    const retry = send(m, () => answerIn(0));
    await vi.advanceTimersByTimeAsync(0);
    expect((await retry).status).toBe(201);
  });

  it("drops old keys now and then, not on each request", async () => {
    for (let i = 0; i < 5; i++) {
      const r = send(m, () => answerIn(0), `k${i}`);
      await vi.advanceTimersByTimeAsync(0);
      await r;
    }
    expect(purges).toBe(1);
    await vi.advanceTimersByTimeAsync(IDEMPOTENCY_PURGE_MS);
    const r = send(m, () => answerIn(0), "later");
    await vi.advanceTimersByTimeAsync(0);
    await r;
    expect(purges).toBe(2);
  });
});
