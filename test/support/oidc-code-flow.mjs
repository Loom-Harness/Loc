// The authorization-code round trip a browser makes against a generated
// backend's OIDC handshake, driven headlessly against the fake issuer
// (./oidc.mjs):
//
//   GET <auth>/login        → 3xx to the issuer's authorization_endpoint, with
//                             the state + PKCE cookies set
//   GET <issuer>/authorize  → 302 back to the redirect_uri with ?code&state
//   GET <auth>/callback     → the backend exchanges the code (PKCE verifier)
//                             and sets its session cookie
//   GET <auth>/me           → the declared principal, read from that session
//   POST <auth>/refresh     → a rotated session; the spent refresh token is
//                             refused on replay
//   GET <auth>/login?returnTo=<url> … callback → back to that page, when it
//                             is a same-origin path or on an allowed origin;
//                             never to another origin or a near miss of an
//                             allowed one (src/util/return-to.ts)
//
// plus the negative arm the handshake exists for: a callback whose `state`
// does not match the state cookie is refused and sets no session.
//
// The backend is reached through `request(path, init)`, which must NOT follow
// redirects (`fetch(base + path, { ...init, redirect: "manual" })` for a booted
// server, `app.fetch(new Request(origin + path, init))` in-process).  The
// redirect_uri's origin is whatever the backend's default names; only its
// path + query are replayed against `request`, the way a browser on the
// public origin would land there.
//
// Returns one result row per step in the behavioural tier's shape
// (`{ tier, name, status: "pass" | "fail", error? }`).

/** The one origin an absolute `returnTo` may point at in the behavioural legs.
 *  Each runner boots its backend with `PROBE_RETURN_ENV`. */
export const PROBE_RETURN_ORIGIN = "http://app.example:3101";

/** The environment that allows `PROBE_RETURN_ORIGIN` (src/util/return-to.ts). */
export const PROBE_RETURN_ENV = { OIDC_RETURN_ORIGINS: PROBE_RETURN_ORIGIN };

/** A `returnTo` the backend must not follow, each ending in `/x`: another
 *  origin, a scheme-relative or backslashed path, and near misses of the
 *  allowed origin (a suffix, a prefix, a userinfo, another case, another
 *  scheme, the default port). */
export const HOSTILE_RETURN_TO = [
  "https://evil.example/x",
  "//evil.example/x",
  "/\\evil.example/x",
  "http://app.example:3101.evil.com/x",
  "http://app.example.evil.com:3101/x",
  "http://app.example:3101@evil.example/x",
  "http://APP.example:3101/x",
  "https://app.example:3101/x",
  "http://app.example/x",
];

// "probe": a harness probe, not a DSL test — kept out of the Definition-of-Done
// rollup like the tier's other probes.
const TIER = "probe";

/** A minimal cookie jar: name → value, honouring deletions. */
function makeJar() {
  const jar = new Map();
  return {
    absorb(res) {
      const lines = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
      for (const line of lines) {
        const [pair, ...attrs] = line.split(";");
        const eq = pair.indexOf("=");
        if (eq < 0) continue;
        const name = pair.slice(0, eq).trim();
        const value = pair.slice(eq + 1).trim();
        const expired = attrs.some((a) => {
          const [k, v] = a.split("=").map((x) => x?.trim());
          if (/^max-age$/i.test(k)) return Number(v) <= 0;
          if (/^expires$/i.test(k)) return Date.parse(v) <= Date.now();
          return false;
        });
        if (expired || value === "") jar.delete(name);
        else jar.set(name, value);
      }
    },
    header() {
      return [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    },
    names() {
      return [...jar.keys()];
    },
    get(name) {
      return jar.get(name);
    },
    clone() {
      const c = makeJar();
      for (const [k, v] of jar) c.set(k, v);
      return c;
    },
    set(name, value) {
      jar.set(name, value);
    },
  };
}

const isRedirect = (s) => s >= 300 && s < 400;
const pathOf = (loc) => {
  const u = new URL(loc, "http://backend.invalid");
  return u.pathname + u.search;
};

/**
 * Drive the code flow and report each step.
 *
 * @param {object} args
 * @param {(path: string, init?: RequestInit) => Promise<Response>} args.request
 * @param {{ issuer: string, principals: Record<string,{sub:string}> }} args.oidc  the fake issuer
 * @param {string} [args.authBase]     the backend's auth route prefix (default "/api/auth")
 * @param {string} [args.principal]    the principal /authorize logs in (default "agent")
 * @param {(me: any) => string|null} [args.checkMe]  extra assertion on the /me body
 * @param {boolean} [args.sessionDepth]  also check what the node backend adds
 *   around the session: two sign-ins at once both finish, a failed one goes back
 *   to the app, the cookie is refused from another origin's page, two
 *   tabs may renew at once, and sign-out revokes the refresh token and goes on
 *   to the provider to end its session.  The frozen backends do not have these.
 */
export async function probeCodeFlow({ request, oidc, authBase = "/api/auth", principal = "agent", checkMe, sessionDepth = false }) {
  const out = [];
  const pass = (name) => out.push({ tier: TIER, name: `oidc code flow: ${name}`, status: "pass" });
  const fail = (name, error) => out.push({ tier: TIER, name: `oidc code flow: ${name}`, status: "fail", error });
  const expectedSub = oidc.principals[principal]?.sub;

  /** /login → issuer → back; resolves to the callback path and the jar. */
  async function startLogin(label, query = "") {
    const jar = makeJar();
    const login = await request(`${authBase}/login${query}`, { method: "GET" });
    jar.absorb(login);
    const loc = login.headers.get("location") ?? "";
    if (!isRedirect(login.status) || !loc.startsWith(`${oidc.issuer}/`)) {
      fail(`${label}: /login redirects to the issuer`, `GET ${authBase}/login → ${login.status} location=${JSON.stringify(loc)}`);
      return null;
    }
    const authz = new URL(loc);
    authz.searchParams.set("login_hint", principal);
    const back = await fetch(authz, { redirect: "manual" });
    const cb = back.headers.get("location") ?? "";
    if (back.status !== 302 || !/[?&]code=/.test(cb)) {
      fail(`${label}: the issuer redirects back with a code`, `${back.status} ${cb || (await back.text()).slice(0, 200)}`);
      return null;
    }
    return { jar, callback: pathOf(cb) };
  }

  // ── Negative arm: a forged `state` is refused and sets no session. ──────────
  {
    const name = "callback refuses a state that does not match the state cookie";
    const started = await startLogin("forged state");
    if (started) {
      const forged = started.callback.replace(/([?&]state=)[^&]*/, "$1forged-state");
      const withState = /[?&]state=/.test(forged) ? forged : `${forged}&state=forged-state`;
      const res = await request(withState, { method: "GET", headers: { cookie: started.jar.header() } });
      const before = started.jar.get("session");
      started.jar.absorb(res);
      const sessionSet = started.jar.get("session") !== before && started.jar.get("session") !== undefined;
      const me = await request(`${authBase}/me`, { method: "GET", headers: { cookie: started.jar.header() } });
      const meBody = await me.text();
      const authenticated = me.status === 200 && meBody.includes(expectedSub ?? "\u0000");
      if (sessionSet || authenticated) {
        fail(name, `forged-state callback → ${res.status} and established a session (cookies: ${started.jar.names().join(",")})`);
      } else {
        pass(name);
      }
    }
  }

  // ── Where the callback returns to. ─────────────────────────────────────────
  /** The callback's redirect after a sign-in started with `returnTo`. */
  const returnedTo = async (label, returnTo) => {
    const s = await startLogin(label, `?returnTo=${encodeURIComponent(returnTo)}`);
    if (!s) return null;
    const res = await request(s.callback, { method: "GET", headers: { cookie: s.jar.header() } });
    if (!isRedirect(res.status)) {
      fail(label, `callback → ${res.status}, not a redirect`);
      return null;
    }
    return res.headers.get("location") ?? "";
  };
  for (const [wanted, how] of [
    ["/orders/7?tab=lines", "a same-origin path"],
    [`${PROBE_RETURN_ORIGIN}/orders/7?tab=lines`, "an allowed origin"],
  ]) {
    const name = `the callback returns to the page the sign-in started from (${how})`;
    const loc = await returnedTo(name, wanted);
    if (loc === null) continue;
    // A relative path may come back absolutized onto the backend's own origin.
    const to = new URL(loc, "http://backend.invalid");
    const same = wanted.startsWith("/")
      ? to.pathname + to.search === wanted && (loc.startsWith("/") || ["localhost", "127.0.0.1"].includes(to.hostname))
      : loc === wanted;
    if (same) pass(name);
    else fail(name, `returned to ${JSON.stringify(loc)}, wanted ${wanted}`);
  }
  for (const hostile of HOSTILE_RETURN_TO) {
    const name = `the callback does not follow returnTo ${JSON.stringify(hostile)}`;
    const loc = await returnedTo(name, hostile);
    if (loc === null) continue;
    // Every hostile row ends in `/x`; the fallback never does.  A location
    // no URL parser accepts (`…:3101.evil.com`) is not the fallback either.
    let followed;
    try {
      followed = loc === hostile || new URL(loc, "http://backend.invalid").pathname === "/x";
    } catch {
      followed = true;
    }
    if (followed) fail(name, `returned to ${JSON.stringify(loc)}`);
    else pass(name);
  }

  // ── The real round trip. ───────────────────────────────────────────────────
  const started = await startLogin("code flow");
  if (!started) return out;
  const { jar, callback } = started;
  const cbRes = await request(callback, { method: "GET", headers: { cookie: jar.header() } });
  jar.absorb(cbRes);
  if (!(isRedirect(cbRes.status) || (cbRes.status >= 200 && cbRes.status < 300))) {
    fail("callback exchanges the code and sets a session", `${cbRes.status} ${(await cbRes.text()).slice(0, 300)}`);
    return out;
  }
  pass("callback exchanges the code and sets a session");

  const readMe = async (j) => {
    const r = await request(`${authBase}/me`, { method: "GET", headers: { cookie: j.header(), accept: "application/json" } });
    const text = await r.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      /* reported below */
    }
    return { status: r.status, body, text };
  };
  const checkPrincipal = (label, me) => {
    if (me.status !== 200 || !me.body || typeof me.body !== "object") {
      fail(label, `GET ${authBase}/me → ${me.status} ${me.text.slice(0, 200)}`);
      return false;
    }
    if (me.body.id !== expectedSub) {
      fail(label, `principal id ${JSON.stringify(me.body.id)} != ${JSON.stringify(expectedSub)}`);
      return false;
    }
    const extra = checkMe?.(me.body) ?? null;
    if (extra) {
      fail(label, extra);
      return false;
    }
    pass(label);
    return true;
  };
  if (!checkPrincipal("/me answers the logged-in principal from the session cookie", await readMe(jar))) return out;

  // ── Refresh rotation. ──────────────────────────────────────────────────────
  const spent = jar.clone();
  const refreshed = await request(`${authBase}/refresh`, { method: "POST", headers: { cookie: jar.header() } });
  jar.absorb(refreshed);
  if (refreshed.status < 200 || refreshed.status >= 300) {
    fail("refresh rotates the session", `POST ${authBase}/refresh → ${refreshed.status} ${(await refreshed.text()).slice(0, 200)}`);
    return out;
  }
  if (!checkPrincipal("refresh rotates the session", await readMe(jar))) return out;
  const replay = await request(`${authBase}/refresh`, { method: "POST", headers: { cookie: spent.header() } });
  if (replay.status >= 200 && replay.status < 300) {
    fail("a spent refresh token is refused on replay", `replayed refresh → ${replay.status}`);
  } else {
    pass("a spent refresh token is refused on replay");
  }
  if (!sessionDepth) return out;

  const renew = (j, headers = {}) =>
    request(`${authBase}/refresh`, { method: "POST", headers: { cookie: j.header(), ...headers } });
  const step = (name, ok, error) => (ok ? pass(name) : fail(name, error));

  // Two tabs start a sign-in; the first one still finishes.
  const first = await startLogin("two sign-ins at once");
  const second = await startLogin("two sign-ins at once");
  if (first && second) {
    const shared = first.jar.clone();
    for (const n of second.jar.names()) shared.set(n, second.jar.get(n));
    const landed = [];
    for (const s of [first, second]) {
      const res = await request(s.callback, { method: "GET", headers: { cookie: shared.header() } });
      const got = makeJar();
      got.absorb(res);
      landed.push(got.get("session") !== undefined);
    }
    step("two sign-ins at once both finish", landed.every(Boolean), `session set: ${landed.join(", ")}`);
  }
  const refused = await request(`${authBase}/callback?error=access_denied&state=unknown`, { method: "GET" });
  step(
    "a sign-in that fails goes back to the app",
    isRedirect(refused.status) && /[?&]signInFailed=1/.test(refused.headers.get("location") ?? ""),
    `→ ${refused.status} ${refused.headers.get("location")}`,
  );

  // The refusal comes before the exchange: the same token still renews below.
  const foreign = await renew(jar, { origin: "http://evil.example", "sec-fetch-site": "same-site" });
  step("another origin's page cannot renew the session", foreign.status === 403, `→ ${foreign.status}`);

  const both = await Promise.all([renew(jar), renew(jar)]);
  step(
    "two tabs renewing at once both stay signed in",
    both.every((r) => r.status === 200),
    `→ ${both.map((r) => r.status).join(", ")}`,
  );
  jar.absorb(both[0]);

  if (oidc.idToken) {
    const statusOf = async (token) =>
      (await request(`${authBase}/me`, { method: "GET", headers: { authorization: `Bearer ${token}` } })).status;
    const [access, id] = [await statusOf(oidc.token), await statusOf(oidc.idToken)];
    step(
      "an ID token is refused where the same access token is accepted",
      access === 200 && id === 401,
      `access token → ${access}, ID token → ${id}`,
    );
  }

  const held = jar.clone();
  const signOut = await request(`${authBase}/logout`, { method: "GET", headers: { cookie: jar.header() } });
  jar.absorb(signOut);
  step(
    "sign-out clears both cookies",
    jar.get("session") === undefined && jar.get("refresh") === undefined,
    `still set: ${jar.names().join(", ")}`,
  );
  const after = await renew(held);
  step("sign-out revokes the refresh token", after.status === 401, `→ ${after.status}`);
  const end = signOut.headers.get("location") ?? "";
  const asked = isRedirect(signOut.status) && end.startsWith(`${oidc.issuer}/`) ? new URL(end).searchParams : null;
  step(
    "sign-out ends the provider's session and names whose",
    !!asked?.get("id_token_hint") && !!asked.get("post_logout_redirect_uri"),
    `→ ${signOut.status} ${end.slice(0, 200)}`,
  );
  return out;
}

/** `request` for a booted HTTP backend at `base` (no redirect following). */
export const httpRequest = (base) => (path, init = {}) => fetch(base + path, { ...init, redirect: "manual" });
