// Cross-backend parity for the WIRE-VALIDATION 422 on a routed handler's route
// (`route <M> "<path>" -> Ctx.Handler`, and the `getRoute` / `getHandler`
// routes, which are routed handlers).
//
// A routed route parses every request part it binds — a typed `{path}` token, a
// query param on a bodyless method, a JSON body field — and a value that fails
// its type answers the shared wire-validation 422 on every backend (Hono's
// `defaultHook`, FastAPI's request validation, ASP.NET's model-state filter,
// Spring's binder advice, the Phoenix param checks).  So the operation declares
// 422 exactly when it parses something, the same rule the derived routes follow
// (`errorStatuses` / `findValidatesRequest`).  The one derivation is
// `routedErrorStatuses` in `src/ir/util/routed-handler.ts`; each backend renders
// it in its own idiom, and this file reads the five renderings back.
//
// The NEGATIVE case carries equal weight: a param-less route parses nothing and
// must not declare 422, or the cure is the opposite contract lie.
//
// The fixture is generated once per backend in the registry, so a backend added
// there lands in this file and fails here until it has an extractor below.

import { describe, expect, it } from "vitest";
import { defaultBuiltInBackends } from "../../src/platform/registry.js";
import { snake } from "../../src/util/naming.js";
import type { AnyBackendPlatform } from "../_helpers/backend-system.js";
import { writeOutRefusals } from "../_helpers/declared-refusals.js";
import { elixirDocumentedOperations } from "../_helpers/elixir-openapi-ops.js";
import { generateSystemFilesOnBackends } from "../_helpers/generate.js";
import { javaDocumentedRoutes } from "../_helpers/java-openapi-annotations.js";

const FAMILIES = [...new Set(defaultBuiltInBackends().map((b) => b.manifest.family))].sort();

/** Four routed handlers spanning the predicate:
 *
 *   GET  /wallets/by_owner/{owner}   a `Customer id` path token  → 422
 *   GET  /wallets/by_label?label=    a query param               → 422
 *   POST /wallets/{walletId}/relabel  a path token + a JSON body  → 415 + 422
 *   GET  /wallets/any                 parses nothing              → no 422 */
const SRC = `
system RoutedDecl {
  subdomain RS {
    context R has handlers {
      aggregate Customer is optimisticallyConcurrent {
        email: string
        create(email: string) { }
      }
      aggregate Wallet is optimisticallyConcurrent {
        ownerId: Customer id
        label: string
        create(ownerId: Customer id, label: string) { }
        operation relabel(next: string) { label := next }
      }
      criterion WalletsByOwner(owner: Customer id) of Wallet = this.ownerId == owner
      criterion WalletsByLabel(wanted: string) of Wallet = this.label == wanted
      criterion AnyWallet of Wallet = this.label != ""
      query ListWalletsByOwner { owner: Customer id }
      queryHandler ListWalletsByOwner(q: ListWalletsByOwner): Wallet[] {
        let r = Wallet.all(WalletsByOwner(q.owner))
        return r
      }
      query ListWalletsByLabel { wanted: string }
      queryHandler ListWalletsByLabel(q: ListWalletsByLabel): Wallet[] {
        let r = Wallet.all(WalletsByLabel(q.wanted))
        return r
      }
      query ListAnyWallets { }
      queryHandler ListAnyWallets(q: ListAnyWallets): Wallet[] {
        let r = Wallet.all(AnyWallet())
        return r
      }
      command RenameWalletLabel { walletId: Wallet id  next: string }
      commandHandler RenameWalletLabel(cmd: RenameWalletLabel) {
        let w = Wallet.get(cmd.walletId)
        w.relabel(cmd.next)
      }
    }
  }
  api RApi has routes(of: RS) {
    route GET "/wallets/by_owner/{owner}" send R.ListWalletsByOwner
    route GET "/wallets/by_label" send R.ListWalletsByLabel
    route GET "/wallets/any" send R.ListAnyWallets
    route POST "/wallets/{walletId}/relabel" send R.RenameWalletLabel
  }
  storage pg { type: postgres }
  resource st { for: R, kind: state, use: pg }
  deployable api { platform: node, contexts: [R], dataSources: [st], serves: RApi, port: 4000 }
}
`;

let cache: Map<string, string> | undefined;
async function files(): Promise<Map<string, string>> {
  cache ??= await generateSystemFilesOnBackends(
    SRC,
    "api",
    Object.fromEntries(FAMILIES.map((f) => [f, `${f}Api`])) as Record<AnyBackendPlatform, string>,
  );
  return cache;
}

async function fileMatching(re: RegExp): Promise<string> {
  const all = await files();
  const key = [...all.keys()].find((k) => re.test(k));
  expect(key, `no emitted file matched ${re}`).toBeDefined();
  return all.get(key!)!;
}

const reEscape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function sorted(matches: IterableIterator<RegExpMatchArray>): number[] {
  return [...new Set([...matches].map((m) => Number(m[1])))].sort((a, b) => a - b);
}

interface Subject {
  method: string;
  path: string;
  handler: string;
}

/** The ERROR statuses one routed route declares, per backend family.  Each
 *  backend spells the declaration in its own idiom; what is compared is the
 *  resulting set. */
const errorStatuses: Record<string, (s: Subject) => Promise<number[]>> = {
  /** Hono: the `createRoute({ … responses: { … } })` block of the route. */
  async node({ method, path }) {
    const src = writeOutRefusals(await fileMatching(/\/r-api\/routes\.ts$/));
    const at = src.search(new RegExp(`method: "${method}",\\n\\s+path: "${reEscape(path)}",`));
    expect(at, `node: no route for ${method} ${path}`).toBeGreaterThan(-1);
    const from = src.indexOf("responses: {", at);
    const block = src.slice(from, src.indexOf("\n    }),", from));
    return sorted(block.matchAll(/^\s+(\d{3}): \{/gm)).filter((s) => s >= 400);
  },
  /** FastAPI: `responses={NNN: {"model": ProblemDetails, …}}` on the decorator. */
  async python({ method, path }) {
    const src = await fileMatching(/r_api\/routes\.py$/);
    // FastAPI spells a path token in snake case.
    const pyPath = path.replace(/\{(\w+)\}/g, (_, n: string) => `{${snake(n)}}`);
    const line = src.split("\n").find((l) => l.startsWith(`@router.${method}("${pyPath}"`));
    expect(line, `python: no route decorator for ${method} ${path}`).toBeDefined();
    return sorted(line!.matchAll(/(\d{3}): \{"model": ProblemDetails/g));
  },
  /** ASP.NET: the `[ProducesResponseType]` run above the action. */
  async dotnet({ handler }) {
    const src = await fileMatching(/RApiRoutesController\.cs$/);
    const at = src.indexOf(`Task<IActionResult> ${handler}(`);
    expect(at, `dotnet: no action ${handler}`).toBeGreaterThan(-1);
    const from = src.lastIndexOf("    [Http", at);
    return sorted(
      src
        .slice(from, at)
        .matchAll(
          /ProducesResponseType\(typeof\(ProblemResponse\), (\d{3}), "application\/problem\+json"\)/g,
        ),
    );
  },
  /** springdoc: the `@ApiResponse` annotations above the controller method. */
  async java({ method, path }) {
    const route = javaDocumentedRoutes(await files()).get(`${method} /api${path}`);
    expect(route, `java: no documented route for ${method} ${path}`).toBeDefined();
    return route!.errors;
  },
  /** OpenApiSpex: the routed action's `operation` spec. */
  async elixir({ method, path }) {
    const block = elixirDocumentedOperations(await files()).get(`${method} /api${path}`);
    expect(block, `elixir: no ${method} operation for ${path}`).toBeDefined();
    return sorted(block!.matchAll(/(\d{3}) => %OpenApiSpex\.Response\{/g)).filter((s) => s >= 400);
  },
};

const BY_OWNER: Subject = {
  method: "get",
  path: "/wallets/by_owner/{owner}",
  handler: "ListWalletsByOwner",
};
const BY_LABEL: Subject = {
  method: "get",
  path: "/wallets/by_label",
  handler: "ListWalletsByLabel",
};
const RELABEL: Subject = {
  method: "post",
  path: "/wallets/{walletId}/relabel",
  handler: "RenameWalletLabel",
};
const ANY: Subject = { method: "get", path: "/wallets/any", handler: "ListAnyWallets" };

describe("a routed route declares the 422 its request validator answers", () => {
  it("every registered backend has an extractor here", () => {
    expect(Object.keys(errorStatuses).sort()).toEqual(FAMILIES);
  });

  for (const family of FAMILIES) {
    it(`${family}: a validated path token, query param or body declares 422`, async () => {
      const read = errorStatuses[family]!;
      expect(await read(BY_OWNER), "path token").toContain(422);
      expect(await read(BY_LABEL), "query param").toContain(422);
      expect(await read(RELABEL), "path + body").toContain(422);
    });

    it(`${family}: a route that parses nothing declares no 422`, async () => {
      expect(await errorStatuses[family]!(ANY)).not.toContain(422);
    });
  }

  it("the five declare the SAME error set for each route", async () => {
    // What the conformance parity gate diffs on a booted stack, read here off
    // the emitted source instead.
    for (const [subject, want] of [
      // A list read parses its request part and loads no single row: no body
      // (no 400 / 415) and no not-found.
      [BY_OWNER, [422]],
      [BY_LABEL, [422]],
      // The handler loads a versioned `Wallet` by the path id and saves it, so
      // the route reads a body and `If-Match` and declares its 404 and 409.
      [RELABEL, [400, 404, 409, 415, 422]],
      [ANY, []],
    ] as const) {
      const got: Record<string, number[]> = {};
      for (const family of FAMILIES) got[family] = await errorStatuses[family]!(subject);
      expect(got, `${subject.method} ${subject.path}`).toEqual(
        Object.fromEntries(FAMILIES.map((f) => [f, want])),
      );
    }
  });
});
