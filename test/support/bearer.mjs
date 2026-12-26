// A signed token for a test caller, from the claims the model declares.
//
// `startTestIssuer` starts one fake issuer with a key of its own and leaves the
// key and the issuer's address in the environment, so a worker, a child process
// or a bundled check signs for the same issuer without asking it.  Signing is synchronous: a header can be built anywhere.

import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";

/** The environment variable carrying the issuer's private key (a JWK). */
export const ISSUER_KEY_ENV = "TEST_OIDC_KEY";
const KEY_ID = "loom-playground";
/** Seconds a token lives: longer than any run. */
const LIFETIME_S = 24 * 3600;

/** Start the issuer `bearer` signs for, and put its settings in the environment:
 *  a generated server started afterwards trusts it.  It does not keep the
 *  process open. */
export async function startTestIssuer(opts = {}) {
  const { start } = await import("./fakes/oidc.mjs");
  const key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "jwk" });
  const fake = await start({ personas: [], audience: "loom-behavioural", ...opts, key, unref: true });
  Object.assign(process.env, fake.env, { [ISSUER_KEY_ENV]: JSON.stringify(key) });
  return fake;
}

const b64url = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
let loaded;

/** `payload` signed by the running issuer. */
export function signToken(payload) {
  const raw = process.env[ISSUER_KEY_ENV];
  if (!raw) throw new Error(`${ISSUER_KEY_ENV} is not set: start the issuer first (startTestIssuer)`);
  if (loaded?.raw !== raw) loaded = { raw, key: createPrivateKey({ key: JSON.parse(raw), format: "jwk" }) };
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64url({ alg: "RS256", typ: "JWT", kid: KEY_ID })}.${b64url({
    iss: process.env.OIDC_ISSUER,
    aud: process.env.OIDC_AUDIENCE,
    azp: process.env.OIDC_CLIENT_ID,
    iat: now,
    exp: now + LIFETIME_S,
    typ: "Bearer",
    ...payload,
  })}`;
  return `${body}.${sign("RSA-SHA256", Buffer.from(body), loaded.key).toString("base64url")}`;
}

/** The token payload of claims keyed by `user { … }` field: `id` is the `sub`
 *  claim and any other field its own name, unless `paths` maps it. */
export function tokenPayload(claims, paths = {}) {
  const out = {};
  for (const [field, value] of Object.entries(claims)) {
    if (value === null || value === undefined) continue;
    const path = (paths[field] ?? (field === "id" ? "sub" : field)).split(".");
    let at = out;
    for (const part of path.slice(0, -1)) at = at[part] ??= {};
    at[path.at(-1)] = value;
  }
  return out;
}

const signed = new Map();

/** The `authorization` header value of a caller with these claims. */
export function bearer(claims, paths) {
  const key = `${process.env.OIDC_ISSUER} ${JSON.stringify([claims, paths])}`;
  let value = signed.get(key);
  if (value === undefined) signed.set(key, (value = `Bearer ${signToken(tokenPayload(claims, paths))}`));
  return value;
}
