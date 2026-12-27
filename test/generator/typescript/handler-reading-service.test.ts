// M-T5.14 — a `commandHandler` / `queryHandler` that orchestrates a
// `reading`-tier domain service.
//
// A reading service op is emitted as `async isHolderFree(accounts:
// AccountRepositoryPort, holder: string)` — its repository read ports come
// AHEAD of the user args (domain-services.md rev. 4), and the orchestrating
// caller supplies them.  Workflows did.  Handlers did not, in three separate
// seams, and the emitted route named all three defects in one line:
//
//   return c.json(Registration.isHolderFree(holder) as unknown, 200);
//
//   1. arity-short  — no `accounts` handle          (TS2554)
//   2. un-awaited   — the op is async               (a Promise serialised `{}`)
//   3. unresolved   — `Registration` never imported (TS2304)
//
// …and no diagnostic for any of it.  The statement path was already right
// (`honoWorkflowStmtTarget` threads the resolver); only the handler's `return`
// render, its port-repo construction, and its service import were missing.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SRC = `
system S {
  subdomain D {
    context C has handlers {
      aggregate Account is optimisticallyConcurrent, has crud { holder: string  balance: int }
      criterion AccountsByHolder(holder: string) of Account = this.holder == holder

      // reading tier — takes a read port.
      domainService Registration {
        operation isHolderFree(holder: string): bool {
          return Account.find(AccountsByHolder(holder)) == null
        }
      }
      // pure tier — takes none, so it must stay byte-identical (no await,
      // no prepended handle).
      domainService Fees {
        operation double(n: int): int { return n + n }
      }

      query HolderFree { holder: string }
      queryHandler HolderFree(q: HolderFree): bool {
        return Registration.isHolderFree(q.holder)
      }
      query Doubled { n: int }
      queryHandler Doubled(q: Doubled): int {
        return Fees.double(q.n)
      }
    }
  }
  api A has routes(of: D) {
    route GET "/holder-free/{holder}" send C.HolderFree
    route GET "/doubled/{n}" send C.Doubled
  }
  storage pg { type: postgres }
  resource s { for: C, kind: state, use: pg }
  deployable api { platform: node  contexts: [C]  dataSources: [s]  serves: A  port: 8080 }
}
`;

let cache: string | undefined;
async function dispatch(): Promise<string> {
  if (cache === undefined) {
    const files = await generateSystemFiles(withPlurals(SRC));
    const k = [...files.keys()].find((key) => key.endsWith("/c/dispatch.ts"));
    expect(k, "c/dispatch.ts not emitted").toBeDefined();
    cache = files.get(k!)!;
  }
  return cache;
}

function handlerBody(src: string, record: string): string {
  const start = src.indexOf(`export async function dispatch${record}(`);
  expect(start, `dispatch of ${record} not found`).toBeGreaterThanOrEqual(0);
  const next = src.indexOf("\n}\n", start);
  return src.slice(start, next === -1 ? undefined : next);
}

describe("node/Hono handler → reading domain service", () => {
  it("the reading call gets its read-repo handle, ahead of the user args", async () => {
    const body = handlerBody(await dispatch(), "HolderFree");
    expect(body).toContain("Registration.isHolderFree(accounts, q.holder)");
  });

  it("the reading call is awaited — the service op is async", async () => {
    const body = handlerBody(await dispatch(), "HolderFree");
    expect(body).toContain("return await Registration.isHolderFree(accounts, q.holder);");
  });

  it("the handler CONSTRUCTS the port repository, even though its own body never reads it", async () => {
    const body = handlerBody(await dispatch(), "HolderFree");
    expect(body).toContain(
      "const accounts: HandedAccountRepository = new AccountRepository(work);",
    );
  });

  it("the service namespace is imported — it was TS2304 before", async () => {
    const src = await dispatch();
    expect(src).toContain('import {\n  Fees,\n  Registration,\n} from "./services";');
  });

  it("a PURE service call stays byte-identical: no handle, no await", async () => {
    const body = handlerBody(await dispatch(), "Doubled");
    expect(body).toContain("Fees.double(q.n)");
    expect(body).not.toContain("await Fees.double");
  });
});
