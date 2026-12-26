// A backend signs callers in with its identity provider, or serves everyone.
// There is no third way in: no emitted file and no toolchain source names a
// login that skips the provider.
//
// (1) Every backend with an `auth` block emits exactly one verifier, the one
//     that checks the provider's tokens; no emitted file (backend, compose,
//     Kubernetes, Helm, e2e suite) carries a claims header, a switch or a
//     built-in identity.
// (2) Nothing in the toolchain, the generated projects' templates or the
//     playground spells one either.
// (3) An unvalidated model without the block gets no server at all.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSystemFiles, generateSystemFilesUnchecked } from "../_helpers/index.js";

const REPO = join(__dirname, "../..");
const BACKENDS = ["node", "dotnet", "java", "python", "elixir"] as const;

/** What ships, and what signs callers in for a test. */
const TREES = [
  ...["src", "kit", "web/src", "packages", "designs", "api", "vite", "docker", "stacks"],
  ...["sveltekit", "vue", "angular", "examples", "scripts", "test/support", "test/behavioral"],
];

/** A login that skips the provider, however it is spelled. */
const DEVELOPMENT_LOGIN =
  /x-dev-claims|dev[-_ ]?claims|\bDEV_AUTH\b|dev[-_ ]?auth\b|dev[-_ ]?stub[-_ ]?(?:user|verifier|claims|identity)|register\w*DevStub|dev_user\b/i;

const model = (platform: string, auth: string): string => `
system Shop {
  user { id: string  role: string  customerId: string? }
  ${auth}
  subdomain Sales { context Orders has handlers {
    aggregate Order has crud { name: string }
  } }
  api OrdersApi has routes(of: Sales)
  storage pg { type: postgres }
  resource state { for: Orders, kind: state, use: pg }
  ui Web has scaffold(subdomains: [Sales], api: [OrdersApi]) { }
  deployable shop { platform: ${platform}  contexts: [Orders]  dataSources: [state]  serves: OrdersApi  port: 4000  auth: required${platform === "elixir" ? "  ui: Web { OrdersApi: shop }  design: coreComponents" : ""} }
  test e2e "a clerk reads" against shop {
    as { id: "ann", role: "clerk" }
    expect(OrdersApi.listOrders().total).toBe(0)
  }
}
language Domain { term Order { plural: Orders } }`;

const VERIFIER: Record<(typeof BACKENDS)[number], RegExp> = {
  node: /registerUserVerifier\((?!fn)/g,
  dotnet: /class \w+ : IUserVerifier\b/g,
  java: /implements UserVerifier\b/g,
  python: /^ *register_user_verifier\(/gm,
  elixir: /defp verify_token\(/g,
};

describe("a backend that signs callers in", () => {
  for (const platform of BACKENDS) {
    it(`${platform}: one verifier, and no way past it`, async () => {
      const files = await generateSystemFiles(
        model(platform, "auth { provider: keycloak  enforcement: opt }"),
        { emitKubernetes: true },
      );
      expect([...files.keys()].some((p) => p.startsWith("helm/"))).toBe(true);
      const named = [...files].filter(([, src]) => DEVELOPMENT_LOGIN.test(src)).map(([p]) => p);
      expect(named).toEqual([]);
      const verifiers = [...files]
        .filter(([p]) => p.startsWith("shop/"))
        .flatMap(([, src]) => src.match(VERIFIER[platform]) ?? []);
      expect(new Set(verifiers).size, verifiers.join("\n")).toBe(1);
    });

    it(`${platform}: emits nothing for a model without the block`, async () => {
      const files = generateSystemFilesUnchecked(
        model(platform, ""),
        "the emitters have to refuse it by themselves, whatever a caller validated",
      );
      await expect(files).rejects.toThrow(/auth: required without an `auth` block/);
    });
  }
});

describe("the toolchain", () => {
  it("names no development login", () => {
    const tracked = execFileSync("git", ["ls-files", ...TREES], {
      cwd: REPO,
      encoding: "utf8",
      maxBuffer: 1 << 26,
    })
      .trim()
      .split("\n");
    expect(tracked.length).toBeGreaterThan(1000);
    const named = tracked.filter((f) =>
      DEVELOPMENT_LOGIN.test(readFileSync(join(REPO, f), "utf8")),
    );
    expect(named).toEqual([]);
  });
});
