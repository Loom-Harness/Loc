// The conformance gate's mock OIDC issuer: the emulated provider
// (`src/emulation/oidc.ts`) behind a loopback HTTP server.  The server under
// test trusts it through its issuer setting (harness contract H2); the gate
// mints every caller's token from it, and the variants a server must refuse
// (forged, expired, another issuer or audience).
//
// Transport only: discovery, JWKS and signing are the provider's.

import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { TokenMinter } from "../../conformance/run.js";
import { createOidcProvider } from "../../emulation/oidc.js";
import type { AccessTokenShape } from "../../util/auth-providers.js";

export interface GateIssuer extends TokenMinter {
  readonly url: string;
  readonly port: number;
  readonly clientId: string;
  readonly audience: string;
  stop(): Promise<void>;
}

const PERSONA = "conformance";

export async function startIssuer(opts: {
  host?: string;
  port?: number;
  clientId: string;
  /** What every token names as its audience; `clientId` when left out. */
  audience?: string;
  /** The claim that carries it, and the provider's `token_use`. */
  token: AccessTokenShape;
}): Promise<GateIssuer> {
  const host = opts.host ?? "127.0.0.1";
  const provider = createOidcProvider();
  let issuer = "";
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (v !== undefined) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
      }
      provider
        .serve({
          method: req.method ?? "GET",
          url: `${issuer}${req.url ?? "/"}`,
          headers,
          body: new Uint8Array(Buffer.concat(chunks)),
        })
        .then((answer) => {
          res.writeHead(answer.status, answer.headers);
          res.end(Buffer.from(answer.body));
        })
        .catch((err: unknown) => {
          res.writeHead(500, { "content-type": "text/plain" });
          res.end(String(err));
        });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, host, () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  issuer = `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${port}`;
  const audience = opts.audience ?? opts.clientId;
  provider.configure({
    realms: [{ issuer, clientId: opts.clientId, audience, ...opts.token }],
    personas: [{ username: PERSONA, claims: {} }],
  });
  const access = async (claims: Readonly<Record<string, unknown>>, extra = {}) =>
    (await provider.mint({ persona: PERSONA, claims: { ...claims }, ...extra })).access_token;
  return {
    url: issuer,
    port,
    clientId: opts.clientId,
    audience,
    mint: (claims) => access(claims),
    bad: (claims, kind) =>
      kind === "forged"
        ? access(claims, { signWith: "foreign" })
        : kind === "expired"
          ? access(claims, { expiresIn: -120 })
          : kind === "wrong-audience"
            ? access(claims, { audience: `other-${randomUUID()}` })
            : kind === "wrong-use"
              ? access({ ...claims, token_use: "id" })
              : access({ ...claims, iss: `http://127.0.0.1:1/${randomUUID()}` }),
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}
