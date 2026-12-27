// `README.md` at the generated system root (testability audit finding F12).
//
// The generated tree used to say nothing about itself: `api/`, `web_app/`,
// `e2e/` and `.loom/` with no page explaining what they were, that the `e2e`
// directories are standalone npm projects, or what state they assume.  These
// pin the two properties that make the file worth having — it EXISTS, and it
// is DERIVED (a system with no frontend must not describe one; a system that
// emitted no `e2e/` must not describe an e2e project) — plus the
// scaffold-once marker, which is what stops it clobbering `ddd new`'s README
// or a reader's own edits.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";
import { withPlurals } from "../_helpers/plurals.js";

/** A one-backend, no-UI system, with unit `test` blocks but no `test e2e`. */
const BACKEND_ONLY = `
  system Ledger {
    subdomain Core {
      context Accounting has handlers {
        aggregate Entry is optimisticallyConcurrent, has crud {
          memo: string
          amount: int

          test "an entry keeps its memo" {
            let e = Entry.create(memo: "rent", amount: 100)
            expect(e.memo).toBe("rent")
          }
        }
      }
    }
    storage pg { type: postgres }
    resource accountingState { for: Accounting, kind: state, use: pg }
    deployable api {
      platform: node, contexts: [Accounting],
      dataSources: [accountingState], port: 3000, serves: none
}
  }
`;

/** Backend + React frontend + an e2e block — the shape the audit ran. */
const BACKEND_AND_UI = `
  system Storefront {
    subdomain Core {
      context Catalog has handlers {
        aggregate Product is optimisticallyConcurrent, has crud {
          sku: string
        }
      }
    }
    storage pg { type: postgres }
    resource catalogState { for: Catalog, kind: state, use: pg }
    ui WebApp has pages(of: [CoreApi]), home { }
    api CoreApi has routes(of: Core)
    deployable api {
      platform: node, contexts: [Catalog],
      dataSources: [catalogState], port: 3000, serves: CoreApi
}
    deployable webApp { platform: web design: shadcn, targets: api, ui: WebApp { CoreApi: api }, port: 3001 }
    test e2e "create a product" against api {
      let p = CoreApi.createProduct(sku: "WIDGET-1")
      let read = CoreApi.getProductById(id: p.id)
      expect(read.sku).toBe("WIDGET-1")
    }
  }
`;

/** Two backends, no frontend. */
const TWO_BACKENDS = `
  system Split {
    subdomain Core {
      context Orders has handlers { aggregate Order is optimisticallyConcurrent, has crud { ref: string } }
      context Billing has handlers { aggregate Invoice is optimisticallyConcurrent, has crud { ref: string } }
    }
    api OrdersApi { route POST "/orders" send Orders.CreateOrder  route GET "/orders/{id}" send Orders.GetOrderById }
    storage ordersDb { type: postgres }
    storage billingDb { type: postgres }
    resource ordersState { for: Orders, kind: state, use: ordersDb }
    resource billingState { for: Billing, kind: state, use: billingDb }
    deployable ordersApi {
      platform: node, contexts: [Orders], dataSources: [ordersState], port: 3000, serves: OrdersApi
}
    deployable billingApi {
      platform: node, contexts: [Billing], dataSources: [billingState], port: 3100, serves: none
}
    test e2e "create an order" against ordersApi {
      let o = OrdersApi.createOrder(ref: "A-1")
      let read = OrdersApi.getOrderById(id: o.id)
      expect(read.ref).toBe("A-1")
    }
  }
`;

/** One .NET backend — its connection string is ADO.NET-keyword shaped. */
const DOTNET_BACKEND = `
  system Ledger {
    subdomain Core {
      context Accounting has handlers { aggregate Entry is optimisticallyConcurrent, has crud { memo: string } }
    }
    storage pg { type: postgres }
    resource accountingState { for: Accounting, kind: state, use: pg }
    deployable api {
      platform: dotnet, contexts: [Accounting],
      dataSources: [accountingState], port: 8080, serves: none
}
  }
`;

async function readme(source: string): Promise<string> {
  const files = await generateSystemFiles(withPlurals(source));
  const md = files.get("docs/README.md");
  expect(md, "generate system must emit a README.md at the output root").toBeDefined();
  return md!;
}

describe("README.md — it is emitted at all", () => {
  it("writes one at the system root", async () => {
    const files = await generateSystemFiles(withPlurals(BACKEND_ONLY));
    expect([...files.keys()]).toContain("docs/README.md");
  });

  it("titles it with the system name", async () => {
    expect(await readme(BACKEND_ONLY)).toContain("# Ledger");
  });
});

describe("docs/README.md — regenerated, never at the root", () => {
  // The project's root README.md is the team's own file (`ddd new` writes
  // one), so the generated page lives under docs/ and is ordinary output.
  it("writes no root README.md", async () => {
    const files = await generateSystemFiles(withPlurals(BACKEND_ONLY));
    expect(files.has("README.md")).toBe(false);
  });
});

describe("README.md — it names every deployable", () => {
  it("names the single backend, its platform and its port", async () => {
    const md = await readme(BACKEND_ONLY);
    expect(md).toContain("`api/`");
    expect(md).toContain("node");
    expect(md).toContain("3000");
    expect(md).toContain("`Accounting`");
  });

  it("names both a backend and a frontend, each with its own port", async () => {
    const md = await readme(BACKEND_AND_UI);
    expect(md).toContain("| `api/` | node | 3000 |");
    expect(md).toContain("| `web_app/` | web | 3001 |");
    // The frontend row says what it serves and who it talks to.
    expect(md).toContain("`WebApp` UI, calling `api`");
  });

  it("names BOTH backends of a two-backend system, each at its own port", async () => {
    const md = await readme(TWO_BACKENDS);
    expect(md).toContain("| `orders_api/` | node | 3000 |");
    expect(md).toContain("| `billing_api/` | node | 3100 |");
    expect(md).toContain("`Orders`");
    expect(md).toContain("`Billing`");
  });
});

describe("README.md — run recipes", () => {
  it("gives the compose recipe", async () => {
    expect(await readme(BACKEND_ONLY)).toContain("docker compose up --build");
  });

  it("gives a backend the DATABASE_URL it cannot boot without, pointed at localhost", async () => {
    const md = await readme(BACKEND_ONLY);
    expect(md).toContain("DATABASE_URL=postgres://postgres:postgres@localhost:5432/api");
    expect(md).toContain("npm run dev");
    // The compose hostname must not survive into a recipe meant for the host.
    expect(md).not.toContain("@db:5432");
  });

  it("binds each of two backends to its OWN port and database", async () => {
    const md = await readme(TWO_BACKENDS);
    expect(md).toContain("localhost:5432/orders_api");
    expect(md).toContain("localhost:5432/billing_api");
    expect(md).toContain("PORT=3000");
    expect(md).toContain("PORT=3100");
  });

  // .NET spells its connection string in ADO.NET keywords (`Host=db;Port=…`),
  // where the host and port are separate fields, so the `db:5432` rewrite the
  // other four backends need never fires. Missing it silently dropped
  // `ConnectionStrings__Default` from every dotnet recipe — the one variable
  // that deployable cannot boot without.
  it("rewrites the .NET connection string's host, not just URL-shaped ones", async () => {
    const md = await readme(DOTNET_BACKEND);
    expect(md).toContain("ConnectionStrings__Default=");
    expect(md).toContain("Host=localhost;Port=5432;Database=api");
    expect(md).not.toContain("Host=db;");
  });

  it("builds a vite frontend and pins it to the model's port, not the container default", async () => {
    const md = await readme(BACKEND_AND_UI);
    expect(md).toContain("npm run build");
    // Outside compose there is no port mapping, so `vite preview`'s baked-in
    // container port (3000) would otherwise collide with the backend's.
    expect(md).toContain("npm run preview -- --port 3001");
  });

  it("does not ask for env a native run does not need", async () => {
    const md = await readme(BACKEND_AND_UI);
    // Compose sets `VITE_API_PROXY_TARGET` because inside its network the
    // backend is a SERVICE name.  On the host it is not needed: the emitted
    // vite config already bakes `http://localhost:<target port>` as the
    // fallback, and the backend recipe above binds exactly that port.  Only
    // env the host rewrite actually changes is listed, which is what keeps
    // the recipe to the lines that matter.
    expect(md).not.toContain("VITE_API_PROXY_TARGET");
  });

  it("hands the reader a database that is actually reachable from the host", async () => {
    const md = await readme(BACKEND_ONLY);
    // NOT `docker compose up -d db`: the compose `db` service publishes no
    // port, so that leaves `localhost:5432` refused and every native recipe
    // above broken. Measured — it is why this names a `docker run` instead.
    expect(md).not.toContain("docker compose up -d db");
    expect(md).toContain("docker run --rm -d --name ledger-db -p 5432:5432");
    // The emitted db-init is what creates each backend's database.
    expect(md).toContain('-v "$PWD/db-init:/docker-entrypoint-initdb.d:ro"');
    // Same image the compose stack runs, threaded through rather than retyped.
    expect(md).toContain("postgres:18-alpine");
  });
});

describe("README.md — the test projects", () => {
  it("points at the backend's own unit tests", async () => {
    const md = await readme(BACKEND_ONLY);
    expect(md).toContain("### `api/` — unit tests");
    expect(md).toContain("npm test");
  });

  it("says the e2e project is standalone and needs its own install", async () => {
    const md = await readme(BACKEND_AND_UI);
    expect(md).toContain("### `e2e/` — API tests over HTTP");
    expect(md).toContain("cd e2e");
    expect(md).toContain("npm install");
    expect(md).toContain("its own npm project");
  });

  it("names the per-deployable base-URL variable the e2e project actually reads", async () => {
    const md = await readme(BACKEND_AND_UI);
    expect(md).toContain("E2E_API_BASE=http://localhost:3000");
    expect(md).toContain("E2E_WEB_APP_BASE=http://localhost:3001");
  });

  it("names one base-URL variable per backend in a two-backend system", async () => {
    const md = await readme(TWO_BACKENDS);
    expect(md).toContain("E2E_ORDERS_API_BASE=http://localhost:3000");
    expect(md).toContain("E2E_BILLING_API_BASE=http://localhost:3100");
  });

  it("describes the frontend's Playwright project, browser install included", async () => {
    const md = await readme(BACKEND_AND_UI);
    expect(md).toContain("### `web_app/e2e/` — browser tests");
    expect(md).toContain("npx playwright install chromium");
    expect(md).toContain("npx playwright test");
    expect(md).toContain("E2E_BASE_URL");
  });

  // This is the expectation the previous version flagged for replacement: the
  // generated reset seam (`src/util/test-reset.ts`) has landed, so the README
  // no longer tells the reader to recreate the database between runs.
  //
  // It must not swing too far the other way either.  The reset is PER FILE by
  // default, so blocks within one run still share a database — deliberately,
  // because a `test e2e` block may build on rows an earlier one created.  A
  // README promising isolation the suite does not take is the same defect as
  // the one this replaced, pointing the other way.
  it("states the state contract wherever an e2e suite was emitted", async () => {
    const md = await readme(BACKEND_AND_UI);
    expect(md).toContain("#### State between tests");
    expect(md).toContain("once before it starts");
    // H-30: the reset is opt-in, token-gated, and NOT enabled by compose.
    expect(md).toContain("only when **you opt in**");
    expect(md).toContain("TEST_RESET_TOKEN");
    expect(md).toContain("The generated `docker-compose.yml` does **not** enable it");
    expect(md).not.toContain("already sets it on every backend service");
    // The sharing that REMAINS, and the way out of it.
    expect(md).toContain("Blocks within one run still share that database");
    expect(md).toContain("E2E_RESET=per-test");
    // The fresh-database fallback survives, for a backend that refuses.
    expect(md).toContain("TEST_RESET=1");
    expect(md).toContain("docker compose down -v");
    // …and it must not claim per-test isolation it does not have by default.
    expect(md).not.toContain("each test sees only the rows it creates itself");
  });

  // Measured: recreating the database under a RUNNING backend fails all four
  // tests, not three — each backend applies its migrations once at boot, so
  // the fresh database has no tables at all. A reset instruction that omits
  // the restart sends the reader from a real problem to a worse one.
  it("says the backends must restart with the database, not just the database", async () => {
    const md = await readme(BACKEND_AND_UI);
    expect(md).toContain("restart the backends with it");
    expect(md).toContain("migrations once, at boot");
  });
});

describe("README.md — it is derived, not a static blob", () => {
  it("does not describe an e2e project for a model that emitted none", async () => {
    const md = await readme(BACKEND_ONLY);
    expect(md).not.toContain("### `e2e/`");
    expect(md).not.toContain("playwright");
    // ...and therefore must not claim a state contract for a suite that
    // does not exist.
    expect(md).not.toContain("#### State between tests");
  });

  it("does not describe a frontend for a system that has none", async () => {
    const md = await readme(TWO_BACKENDS);
    expect(md).not.toContain("react");
    expect(md).not.toContain("web_app");
    expect(md).not.toContain("browser tests");
  });

  it("does not describe browser tests for a backend-only system with e2e", async () => {
    const md = await readme(TWO_BACKENDS);
    // The API e2e project IS emitted here...
    expect(md).toContain("### `e2e/` — API tests over HTTP");
    // ...but no deployable mounts a UI, so there is no Playwright project.
    expect(md).not.toContain("playwright");
  });

  it("only lists the derived artifacts this model actually produced", async () => {
    const md = await readme(BACKEND_ONLY);
    expect(md).toContain("## `docs/` and `contracts/`");
    expect(md).toContain("the OpenAPI document");
    // No requirement / solution / testCase in this model, so no traceability
    // artifact is emitted — and the README must not advertise one.
    const files = await generateSystemFiles(withPlurals(BACKEND_ONLY));
    expect(files.has("docs/traceability.md")).toBe(false);
    expect(md).not.toContain("requirement traceability");
  });
});

describe("README.md — regeneration", () => {
  it("explains the overwrite contract and how `.loomignore` pins an edit", async () => {
    const md = await readme(BACKEND_ONLY);
    expect(md).toContain("`.loomignore`");
    expect(md).toContain("--dry-run");
    expect(md).toContain("overwrite a file you hand-edited");
  });
});

// Under `auth { oidc }` the backends accept only verified tokens, so a reader
// (or an agent) who reaches for the dev-claims header gets 401 and no reason.
// The README names the bundled dev IdP, its user, and a working token recipe.
describe("signing in to an auth { oidc } stack", () => {
  const OIDC = `
system Shop {
  user { id: string  role: string }
  auth { enforcement: opt  provider: auth0  oidc { issuer: "https://shop.eu.auth0.com/"  clientId: env("OIDC_CLIENT_ID") } }
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, has crud { code: string }
    }
  }
  storage primary { type: postgres }
  resource s { for: Orders, kind: state, use: primary }
  api SalesApi has routes(of: Sales)
  deployable api { platform: node contexts: [Orders] serves: SalesApi dataSources: [s] port: 4000 auth: required }
  test e2e "creates an order" against api {
    let o = SalesApi.createOrder(code: "A1")
    expect(SalesApi.getOrderById(id: o.id).code).toBe("A1")
  }
}`;

  it("names the dev Keycloak, the demo user and a token recipe that matches the realm", async () => {
    const files = await generateSystemFiles(withPlurals(OIDC));
    const md = files.get("docs/README.md")!;
    const realm = JSON.parse(files.get("keycloak/realm.json")!) as {
      realm: string;
      clients: { clientId: string }[];
    };
    expect(md).toContain("### Signing in");
    expect(md).toContain("**`demo` / `demo`**");
    expect(md).toContain(
      `http://localhost:8081/realms/${realm.realm}/protocol/openid-connect/token`,
    );
    expect(md).toContain(`client_id=${realm.clients[0]!.clientId}`);
    expect(md).toContain("`x-dev-claims` is ignored");
    expect(md).toContain("The suite signs itself in");
  });

  // A declared env-bound audience fails closed when it resolves empty, so the
  // "real provider" recipe must name the variable or the deployment 401s.
  it("names OIDC_AUDIENCE for a real provider only when the model declares an env audience", async () => {
    const plain = (await generateSystemFiles(withPlurals(OIDC))).get("docs/README.md")!;
    expect(plain).not.toContain("plus `OIDC_AUDIENCE`");
    const withAud = OIDC.replace(
      'clientId: env("OIDC_CLIENT_ID") }',
      'clientId: env("OIDC_CLIENT_ID")  audience: env("OIDC_AUDIENCE") }',
    );
    expect(withAud).not.toBe(OIDC);
    const md = (await generateSystemFiles(withPlurals(withAud))).get("docs/README.md")!;
    expect(md).toContain("plus `OIDC_AUDIENCE` (the value that provider puts in `aud`)");
    expect(md).toContain("rejects every token");
  });

  it("says nothing about signing in when there is no auth block", async () => {
    const md = await readme(BACKEND_ONLY);
    expect(md).not.toContain("### Signing in");
    expect(md).not.toContain("signs itself in");
  });
});

describe("README.md — what the in-process suites need", () => {
  /** BACKEND_ONLY plus a context-level `test`: an integration test. */
  const WITH_INTEGRATION = BACKEND_ONLY.replace(
    "      }\n    }\n    storage pg",
    `        test "a saved entry reads back" {
          let e = Entry.create(memo: "rent", amount: 100)
          let back = Entry.find(e.id)
          expect(back.memo).toBe("rent")
        }
      }
    }
    storage pg`,
  );

  it("claims no database only for a model whose suites need none", async () => {
    const md = await readme(BACKEND_ONLY);
    expect(md).not.toContain("No database");
    expect(md).not.toContain("integration test");
    expect(md).not.toContain("TEST_DATABASE_URL");
  });

  it("says a context test needs Postgres and points the suite at the project's own database", async () => {
    expect(WITH_INTEGRATION).not.toBe(BACKEND_ONLY);
    const files = await generateSystemFiles(withPlurals(WITH_INTEGRATION));
    // Vacuity guard: the model really emitted an integration suite.
    expect([...files.keys()].some((p) => /^api\/.*integration.*\.test\.ts$/.test(p))).toBe(true);
    const md = files.get("docs/README.md")!;
    expect(md).toContain("is an **integration test**");
    expect(md).toContain(
      "TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/api npm test",
    );
  });

  it("ends each unit block with a one-test command naming a test from the model", async () => {
    const md = await readme(BACKEND_ONLY);
    expect(md).toContain("npm test -- -t 'an entry keeps its memo'   # just one test");
    const dotnet = await readme(
      DOTNET_BACKEND.replace(
        "context Accounting has handlers { aggregate Entry is optimisticallyConcurrent, has crud { memo: string } }",
        `context Accounting has handlers { aggregate Entry is optimisticallyConcurrent, has crud { memo: string
        test "an entry keeps its memo" { let e = Entry.create(memo: "rent")  expect(e.memo).toBe("rent") } } }`,
      ),
    );
    expect(dotnet).toMatch(
      /dotnet test \S+ --filter 'DisplayName=an entry keeps its memo' {3}# just one test/,
    );
  });
});
