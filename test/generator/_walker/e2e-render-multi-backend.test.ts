// e2e expansion — one `it()` per backend deployable hosting the test's
// aggregates.
//
// Each `test e2e "..." against <deployable>` block emits one
// `it("<name> against <slug>")` per BACKEND deployable whose `moduleNames`
// covers every aggregate the test body references.  A context belongs to
// exactly one backend deployable, so the same assertions reach every backend
// by generating the one model once per backend: each variant must replay the
// test against its own backend, under its own ENDPOINTS slug and `/api`
// prefix.  That is what catches a backend whose wire drifts from the others
// (Hono returning `{ id }` while .NET returned a full DTO, a difference the
// OpenAPI parity gate was blind to).
//
// What this file pins, on every backend variant
// ---------------------------------------------
// 1. A test referencing an aggregate emits one `it()` against the backend
//    hosting it, pointed at the right ENDPOINTS slug and apiBasePath prefix.
// 2. A test referencing an aggregate hosted by ANOTHER deployable emits only
//    that deployable's `it()` — no replay against backends that don't own the
//    module.
// 3. The expansion respects platform — React/static frontends are skipped
//    (no API to call).

import { describe, expect, it } from "vitest";
import type { AnyBackendPlatform } from "../../_helpers/backend-system.js";
import { generateSystemFiles, generateSystemFilesOnBackends } from "../../_helpers/index.js";

const BANK = `
  system Bank {
    subdomain Accounts {
      context Banking has handlers {
        aggregate Account is optimisticallyConcurrent, has crud {
          balance: int
          derived display: string = "acct"
          operation deposit(amount: int) { balance := balance + amount }
        }
      }
    }
    subdomain Marketing {
      context Promo has handlers {
        aggregate Campaign is optimisticallyConcurrent, has crud {
          name: string
          derived display: string = name
        }
      }
    }
    api AccountsApi has routes(of: Accounts)
    api MarketingApi has routes(of: Marketing)
    deployable honoApi { platform: node, contexts: [Banking], dataSources: [bankingState], port: 3000, serves: AccountsApi
}
    resource bankingState { for: Banking, kind: state, use: loomDb }
    storage loomDb { type: postgres }
    resource promoState { for: Promo, kind: state, use: loomDb }
    deployable marketingApi { platform: node, contexts: [Promo], dataSources: [promoState], port: 3010, serves: MarketingApi
}
    ui WebUi has pages(of: [AccountsApi]), home { }
    deployable webApp { platform: web design: shadcn, targets: honoApi, ui: WebUi { AccountsApi: honoApi }, port: 8080 }

    test e2e "create an account" against honoApi {
      let a = AccountsApi.createAccount(balance: 0)
      let read = AccountsApi.getAccountById(id: a.id)
      expect(read.balance).toBe(0)
    }

    test e2e "create a campaign" against marketingApi {
      let c = MarketingApi.createCampaign(name: "Spring")
      let read = MarketingApi.getCampaignById(id: c.id)
      expect(read.name).toBe("Spring")
    }
  }

language Domain { term Account { plural: Accounts } term Campaign { plural: Campaigns } }
`;

/** The Banking backend's name per platform, and the slug its files land under. */
const BANKING: [AnyBackendPlatform, string, string][] = [
  ["node", "honoApi", "hono_api"],
  ["dotnet", "dotnetApi", "dotnet_api"],
  ["elixir", "elixirApi", "elixir_api"],
];

/** BANK with its Banking backend on `platform` — the emitted e2e suite. */
async function bankE2e(platform: AnyBackendPlatform, name: string): Promise<string> {
  const files = await generateSystemFilesOnBackends(BANK, "honoApi", { [platform]: name });
  const e2e = files.get("e2e/Bank.e2e.test.ts");
  expect(e2e, "e2e file missing").toBeDefined();
  return e2e!;
}

describe("e2e expansion — replay against the hosting backend", () => {
  it.each(
    BANKING,
  )("%s: the account test emits its it() against the Banking backend", async (platform, name, slug) => {
    const e2e = await bankE2e(platform, name);
    expect(e2e).toMatch(new RegExp(`it\\("create an account against ${slug}"`));
  });

  it.each(
    BANKING,
  )("%s: the emitted it() points at the right ENDPOINTS slug", async (platform, name, slug) => {
    const e2e = await bankE2e(platform, name);
    expect(e2e).toMatch(
      new RegExp(
        `it\\("create an account against ${slug}"[\\s\\S]*?const base = ENDPOINTS\\.${slug};`,
      ),
    );
  });

  it.each(
    BANKING,
  )("%s: the backend replay carries the /api prefix", async (platform, name, slug) => {
    const e2e = await bankE2e(platform, name);
    // Every backend mounts its domain routes under the shared `/api` base path.
    expect(e2e).toMatch(
      new RegExp(
        `it\\("create an account against ${slug}"[\\s\\S]*?post\\(\`\\$\\{base\\}\\/api\\/accounts\``,
      ),
    );
  });

  it.each(
    BANKING,
  )("%s: a test referencing an aggregate served by only ONE backend emits one it()", async (platform, name, slug) => {
    const e2e = await bankE2e(platform, name);
    // Only marketingApi serves the Marketing module → only one `it()` for
    // the campaign test.
    expect(e2e).toMatch(/it\("create a campaign against marketing_api"/);
    expect(e2e).not.toMatch(new RegExp(`it\\("create a campaign against ${slug}"`));
  });

  it.each(
    BANKING,
  )("%s: frontend (react/static) deployables are excluded from replay even when modules nominally cover", async (platform, name) => {
    const e2e = await bankE2e(platform, name);
    // `webApp` is `platform: web` (targets the Banking backend).  Through the
    // `targets:` enrichment its `moduleNames` would inherit Accounts — but
    // isBackendPlatform skips frontends, so no `against web_app` it() emits.
    expect(e2e).not.toMatch(/it\("create an account against web_app"/);
  });
});

const TO_THROW = `
  system Pay {
    subdomain Accounts {
      context Banking has handlers {
        aggregate Account is optimisticallyConcurrent, has crud {
          balance: int
          invariant balance >= 0
          derived display: string = "acct"
        }
      }
    }
    storage loomDb { type: postgres }
    resource bankingState { for: Banking, kind: state, use: loomDb }
    api AccountsApi has routes(of: Accounts)
    deployable honoApi { platform: node, contexts: [Banking], dataSources: [bankingState], port: 3000, serves: AccountsApi
}

    test e2e "negative balance is rejected" against honoApi {
      expect(AccountsApi.createAccount(balance: -1)).toThrow(400)
    }
    test e2e "missing account is 404" against honoApi {
      expect(AccountsApi.getAccountById(id: "00000000-0000-0000-0000-000000000000")).toThrow(404)
    }
    test e2e "bare toThrow keeps an unconstrained throw" against honoApi {
      expect(AccountsApi.createAccount(balance: -1)).toThrow()
    }
  }

language Domain { term Account { plural: Accounts } }
`;

describe("e2e expansion — toThrow status matcher", () => {
  it("lowers expect(call).toThrow(N) into a /→ N\\b/ regex on rejects.toThrow", async () => {
    const files = await generateSystemFiles(TO_THROW);
    const e2e = files.get("e2e/Pay.e2e.test.ts")!;
    expect(e2e, "e2e file missing").toBeDefined();
    // The create rejection pins 400; the missing-getById pins 404.
    expect(e2e).toMatch(/rejects\.toThrow\(\/→ 400\\b\/\)/);
    expect(e2e).toMatch(/rejects\.toThrow\(\/→ 404\\b\/\)/);
  });

  it("renders the inner throwing call (the matcher is peeled, not emitted on the fetch)", async () => {
    const files = await generateSystemFiles(TO_THROW);
    const e2e = files.get("e2e/Pay.e2e.test.ts")!;
    // The throwing call is wrapped in the rejects-assertion lambda; the status
    // never leaks onto the fetch call itself.
    expect(e2e).toMatch(/await expect\(async \(\) => \{ await post\(`\$\{base\}\/api\/accounts`/);
  });

  it("a bare toThrow() (no status) emits an unconstrained rejects.toThrow()", async () => {
    const files = await generateSystemFiles(TO_THROW);
    const e2e = files.get("e2e/Pay.e2e.test.ts")!;
    expect(e2e).toMatch(/rejects\.toThrow\(\);/);
  });
});

describe("e2e expansion — count assertion", () => {
  it.each(
    BANKING,
  )("%s: Bank emits exactly 2 it()s — one for accounts + one for marketing", async (platform, name) => {
    // Belt-and-suspenders count: anti-drift gate that catches the
    // case where a backend gets accidentally double-emitted, or a
    // referenced-but-uncovered backend silently sneaks in.
    const e2e = await bankE2e(platform, name);
    const itCount = (e2e.match(/^\s*it\(/gm) ?? []).length;
    expect(itCount).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Auth: an auth-required system rejects every unauthenticated request 401
// before it reaches the create/validation/not-found path the assertion pins.
// The generated harness forwards a bearer token from E2E_BEARER_TOKEN (set by
// the runner) on BOTH verbs, and sends no Authorization header when the var is
// unset — so an auth-less system's output is unaffected.
// ---------------------------------------------------------------------------
describe("e2e harness — principal forwarding", () => {
  it("threads both E2E_BEARER_TOKEN (OIDC) and E2E_DEV_CLAIMS (dev-stub) onto POST and GET, without hardcoding a provider", async () => {
    const e2e = (await generateSystemFiles(BANK)).get("e2e/Bank.e2e.test.ts")!;
    // The bearer token is read from the env and only becomes an Authorization
    // header when present (auth-less runs send nothing).
    expect(e2e).toContain("const token = process.env.E2E_BEARER_TOKEN;");
    expect(e2e).toContain("if (token) headers.authorization = `Bearer ${token}`;");
    // The dev-stub principal is base64-encoded into x-dev-claims, the exact
    // channel every backend's dev-stub verifier merges over its built-in identity.
    expect(e2e).toContain("const claims = process.env.E2E_DEV_CLAIMS;");
    expect(e2e).toContain('headers["x-dev-claims"] = Buffer.from(claims).toString("base64");');
    // POST merges the auth header alongside content-type; GET carries it too.
    expect(e2e).toContain('headers: { "content-type": "application/json", ...authHeaders() }');
    expect(e2e).toContain("await fetch(url, { headers: authHeaders() });");
  });
});

const SAME_INSTANT = `
  system Log {
    subdomain S {
      context C has handlers {
        aggregate Entry is optimisticallyConcurrent, has crud {
          at: datetime
        }
      }
    }
    storage loomDb { type: postgres }
    resource cState { for: C, kind: state, use: loomDb }
    api SApi has routes(of: S)
    deployable honoApi { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: SApi
}

    test e2e "instant round-trips regardless of wire format" against honoApi {
      let e = SApi.createEntry(at: "2024-01-01T00:00:00Z")
      let read = SApi.getEntryById(id: e.id)
      expect(read.at).toBeSameInstant("2024-01-01T00:00:00Z")
      expect(read.at).not.toBeSameInstant("2025-01-01T00:00:00Z")
    }
  }

language Domain { term Entry { plural: Entries } }
`;

describe("e2e expansion — toBeSameInstant matcher", () => {
  it("lowers toBeSameInstant to instant-equality on Date.getTime() (format-agnostic)", async () => {
    const files = await generateSystemFiles(SAME_INSTANT);
    const e2e = files.get("e2e/Log.e2e.test.ts")!;
    expect(e2e, "e2e file missing").toBeDefined();
    // The wire value and the expected literal are both parsed to epoch ms, so a
    // `…00.0000000Z` vs `…00Z` format difference cannot fail the assertion.
    expect(e2e).toMatch(
      /expect\(new Date\(read\.at\)\.getTime\(\)\)\.toBe\(new Date\("2024-01-01T00:00:00Z"\)\.getTime\(\)\)/,
    );
    // Negation is preserved through the lowering.
    expect(e2e).toMatch(
      /expect\(new Date\(read\.at\)\.getTime\(\)\)\.not\.toBe\(new Date\("2025-01-01T00:00:00Z"\)\.getTime\(\)\)/,
    );
    // It never emits a bare `toBeSameInstant` (vitest has no such matcher).
    expect(e2e).not.toMatch(/toBeSameInstant/);
  });
});
