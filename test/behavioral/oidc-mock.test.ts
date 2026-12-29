// The behavioural legs mint their tokens once, at start.  A token that expires
// inside a leg answers 401 to whichever case runs late, so its lifetime has to
// outlast the longest leg the workflows allow.

import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startMockIssuer } from "./oidc-mock.mjs";

const workflows = path.resolve(__dirname, "../../.github/workflows");

describe("the behavioural issuer's tokens", () => {
  // The issuer tells the apps of its process where it is through the environment, which
  // the other test files of this worker share.
  const before = { ...process.env };
  afterEach(() => {
    for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
    Object.assign(process.env, before);
  });

  it("outlive the longest behavioural leg", async () => {
    const budgets = fs
      .readdirSync(workflows)
      .filter((f) => f.startsWith("behavioral-"))
      .flatMap((f) =>
        [
          ...fs
            .readFileSync(path.join(workflows, f), "utf8")
            .matchAll(/^\s*timeout-minutes:\s*(\d+)/gm),
        ].map((m) => Number(m[1])),
      );
    expect(budgets.length).toBeGreaterThan(5);
    const issuer = await startMockIssuer();
    try {
      for (const token of [issuer.token, issuer.unauthorizedToken, issuer.idToken]) {
        const { exp, iat } = JSON.parse(
          Buffer.from(token.split(".")[1]!, "base64url").toString("utf8"),
        ) as { exp: number; iat: number };
        expect(exp - iat).toBeGreaterThan(2 * 60 * Math.max(...budgets));
      }
    } finally {
      await issuer.stop();
    }
  });
});
