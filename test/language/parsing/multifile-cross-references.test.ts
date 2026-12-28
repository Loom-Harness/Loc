// A reference means the same whether its target sits in the same file or in
// another one of the project: every case is one model, checked whole and split
// across files whose subdomains, infrastructure and deployments are written at
// different levels.  Both must validate and generate the same tree.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { AstUtils, EmptyFileSystem, URI } from "langium";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseProject } from "../../../src/cli/project.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { createDddServices } from "../../../src/language/ddd-module.js";
import { type Aggregate, isAggregate } from "../../../src/language/generated/ast.js";
import { generateSystemFilesFromProject } from "../../_helpers/generate.js";
import { asRoot, asRoots } from "../../_helpers/versioned.js";

// Events: a `timerSource for:`, an `on(e:)` reactor and fold, a `create(e:)`
// starter, bare and `Context.Name`.
const events = {
  domain: `
    subdomain A { context Pa has handlers {
      published event Made { y: Xx id }
      published event Tick { at: datetime }
      aggregate Xx has crud { n: int }
      channel Makes { carries: Made  delivery: broadcast  retention: ephemeral }
    } }`,
  reactors: `
    subdomain B { context Pb has handlers {
      aggregate Yy has crud { n: int }
      projection Count keyed by k { k: Pa.Xx id  n: int  on(e: Pa.Made) by e.y { n := n + 1 } }
      workflow W { k: Pa.Xx id
        create(e: Pa.Made) by e.y { }
        on(e: Pa.Made) by e.y { } }
      workflow T { on(e: Pa.Tick) { send CreateYy { n: 1 } } }
    } }`,
  deploy: `
    api A has routes(of: A)
    storage pg { type: postgres }
    storage bus { type: redis }
    resource s1 { for: Pa, kind: state, use: pg }
    resource s2 { for: Pb, kind: state, use: pg }
    channelSource cs { for: Makes, use: bus }
    deployable d { platform: node contexts: [Pa, Pb] dataSources: [s1, s2] channels: [cs] serves: A port: 4000 }`,
  // declarable only inside `system { }`
  inSystem: `timerSource sw { for: Tick, cron: "*/5 * * * *" }`,
};

// Resources used in workflow bodies, including a bound api's typed operation.
const resources = {
  domain: `
    subdomain Core { context Orders has handlers {
      published event Placed { code: string, order: Order id }
      aggregate Order has crud { code: string }
      channel Life { carries: Placed  delivery: broadcast  retention: ephemeral }
    } }`,
  reactors: `
    subdomain Ship { context Shipping has handlers {
      aggregate Shipment has crud { orderCode: string }
      workflow Make { create(orderId: Orders.Order id) {
        let o = orders.getOrderById(orderId)
        send CreateShipment { orderCode: o.code }
        jobs.enqueue(o.code)
        files.put(o.code, o.code) } }
      query JobStats { }
      queryHandler JobStats(q: JobStats): QueueStats { let st = jobs.stats()  return st }
      workflow React { k: Orders.Order id  create(e: Orders.Placed) by e.order { } }
    } }`,
  deploy: `
    storage primary { type: postgres }
    storage bus { type: redis }
    storage mq { type: rabbitmq }
    storage blob { type: s3, config: { bucket: "b" } }
    resource ordersState   { for: Orders,   kind: state, use: primary }
    resource shippingState { for: Shipping, kind: state, use: primary }
    resource orders        { for: Shipping, kind: api,   use: OrdersApi }
    resource jobs          { for: Shipping, kind: queue, use: mq }
    resource files         { for: Shipping, kind: objectStore, use: blob }
    channelSource cs { for: Life, use: bus }
    api OrdersApi has routes(of: Core)
    deployable a { platform: node contexts: [Orders] dataSources: [ordersState] channels: [cs] serves: OrdersApi port: 3000 }
    deployable b { platform: node contexts: [Shipping] dataSources: [shippingState, orders, jobs, files] channels: [cs] port: 3001 serves: none }`,
};

// A ui in its own file: its api handle, a `match await` error variant of a
// context it binds, a listener on a projection, the principal's claim and
// `tenancy using`.
const pages = {
  domain: `
    subdomain Billing {
      tenancy using Organization
      context Accounts has handlers {
        aggregate Organization has crud { name: string }
        aggregate Invoice is tenantOwned has crud { total: int
          operation pay() : int or Declined { return total } }
        error Declined { reason: string }
        published event InvoicePaid is tenantOwned { invoice: Invoice id }
        channel Payments { carries: InvoicePaid  delivery: broadcast  retention: ephemeral }
        projection Paid keyed by invoice { invoice: Invoice id  n: int  on(e: InvoicePaid) { n := n + 1 } }
        policy { write Organization requires currentUser.tenantId != null }
      }
    }`,
  reactors: `
    ui Web {
      on Accounts.InvoicePaid(e) { }
      on Paid.updated(k) { refetch(Paid) }
      area Main {
        page Home(id: string) { route: "/x/:id"
          action pay() {
            match await SalesApi.payInvoice(id: id) {
              int n => { }
              Declined d => { }
            }
          }
          body: Stack { Text { "hi" } } }
      }
    }`,
  deploy: `
    user { id: guid  tenantId: Organization id }
    auth { provider: keycloak  enforcement: opt }
    storage pg { type: postgres }
    resource s1 { for: Accounts, kind: state, use: pg }
    api SalesApi has routes(of: Billing)
    deployable d { platform: node contexts: [Accounts] dataSources: [s1] serves: SalesApi port: 3000 auth: required tenant: user.tenantId }
    deployable w { platform: web design: shadcn targets: d ui: Web { SalesApi: d } port: 3001 }`,
};

// The role and permission catalogues, a service principal, the built-in
// `AccessRecord` of a tenant registry, and a `user { }` claim, each declared in
// another file than the one that names it.
const authorization = {
  domain: `
    subdomain Core {
      tenancy using Organization
      permissions { membersManage }
      context People has handlers {
        aggregate Organization has crud { name: string }
        aggregate Member is tenantOwned has crud { status: string
          operation retire() requires currentUser.permissions.contains(membersManage) { status := "left" } }
        published event Touched is tenantOwned { member: Member id }
        channel Touches { carries: Touched  delivery: broadcast  retention: ephemeral }
        policy {
          write Organization requires currentUser.role == admin
          allow on Organization when currentUser.role == admin
          read AccessRecord requires currentUser.role == admin
        }
      }
    }`,
  reactors: `
    subdomain Ops { context Sweeps has handlers {
      aggregate Sweep has crud { n: int
        operation rerun() requires currentUser.permissions.contains(Core.permissions.membersManage) { n := n + 1 } }
      event Swept { sweep: Sweep id }
      channel Swepts { carries: Swept  delivery: queue  retention: work }
      workflow Mark { memberId: People.Member id
        create(e: People.Touched) by e.member {
          with currentUser = Janitor { send CreateSweep { n: 1 } } } }
      policy { read DeadLetter requires currentUser.permissions.contains(Core.permissions.membersManage) }
    } }`,
  deploy: `
    api CoreApi has routes(of: Core)
    storage pg { type: postgres }
    resource s1 { for: People, kind: state, use: pg }
    resource s2 { for: Sweeps, kind: state, use: pg }
    deployable d { platform: node contexts: [People, Sweeps] dataSources: [s1, s2] serves: CoreApi port: 3000
      auth: required tenant: user.tenantId }`,
  inSystem: `roles { admin grants [membersManage] }
    user { id: string  tenantId: Organization id  role: string  permissions: string[] }
    auth { provider: keycloak  enforcement: opt }
    user Janitor { role: admin }`,
};

describe("a reference reaches its target in another file of the project", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "loom-split-"));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const load = async (dir: string, files: Record<string, string>) => {
    fs.mkdirSync(path.join(tmp, dir));
    for (const [name, text] of Object.entries(asRoots(files))) {
      fs.writeFileSync(path.join(tmp, dir, name), text);
    }
    return parseProject(path.join(tmp, dir, "main.ddd"));
  };

  // phases ①, ④ and ⑦ asserted, over the whole import graph
  const generate = async (dir: string, files: Record<string, string>) => {
    await load(dir, files);
    return generateSystemFilesFromProject(path.join(tmp, dir, "main.ddd"));
  };

  it("refuses the same way split as whole", async () => {
    const errors = async (dir: string, files: Record<string, string>) => {
      const project = await load(dir, files);
      expect(project.diagnostics.filter((d) => d.includes(" error: "))).toEqual([]);
      return validateLoomModel(project.loom)
        .filter((d) => d.severity === "error")
        .map((d) => d.message)
        .sort();
    };
    // a built-in `DeadLetter` is tenant-less here only because `tenancy using` is
    // in the other file; a role cannot gate it
    const m = authorization;
    const reactors = m.reactors.replace(
      "currentUser.permissions.contains(Core.permissions.membersManage) }",
      "currentUser.role == admin }",
    );
    const whole = await errors("whole", {
      "main.ddd": `${reactors}\n${m.domain}\nsystem S {\n${m.deploy}\n${m.inSystem}\n}`,
    });
    const split = await errors("split", {
      "domain.ddd": m.domain,
      "reactors.ddd": reactors,
      "deploy.ddd": m.deploy,
      "main.ddd": `import "./reactors.ddd"\nimport "./deploy.ddd"\nimport "./domain.ddd"\nsystem S { ${m.inSystem} }`,
    });
    expect(whole).toHaveLength(1);
    expect(split).toEqual(whole);
  });

  it("calls a grant ambiguous when two files declare the permission", async () => {
    const project = await load("amb", {
      "a.ddd": "subdomain A { permissions { x } context Ca { aggregate T { n: int } } }",
      "b.ddd": "subdomain B { permissions { x } context Cb { aggregate U { n: int } } }",
      "main.ddd": `import "./a.ddd"\nimport "./b.ddd"\nsystem S { roles { admin grants [x] } }`,
    });
    expect(project.diagnostics.join("\n")).toContain("which more than one subdomain declares");
  });

  it("never reaches a workspace file the project does not import", async () => {
    const services = createDddServices(EmptyFileSystem);
    const doc = (name: string, text: string) => {
      const d = services.shared.workspace.LangiumDocumentFactory.fromString(
        text,
        URI.parse(`memory:///${name}.ddd`),
      );
      services.shared.workspace.LangiumDocuments.addDocument(d);
      return d;
    };
    const other = doc(
      "other",
      `subdomain A { context Pa {
         event Ping { n: int }
         channel Pings { carries: Ping  delivery: broadcast  retention: ephemeral } } }`,
    );
    const main = doc(
      "main",
      `system S {
         storage bus { type: redis }
         channelSource cs { for: Pings, use: bus }
         timerSource sw { for: Ping, cron: "*/5 * * * *" } }`,
    );
    await services.shared.workspace.DocumentBuilder.build([other, main], { validation: true });
    const errors = (main.diagnostics ?? []).map((d) => String(d.message));
    expect(errors).toContain(
      "channelSource 'cs' binds `for: Pings`, but no channel named 'Pings' is declared.",
    );
    expect(errors).toContain("Could not resolve reference to EventDecl named 'Ping'.");
  });

  // The entry's imports may be written in any order.  Each project is loaded
  // once per order; what it reports and what it lowers to are compared with the
  // order of declarations set aside, which is the one thing the order of files
  // decides.
  const qualifiedTypes = {
    domain: `subdomain Reference { context Geo {
      aggregate Country has crud { code: string }
      published event Added { country: Country id } } }`,
    reactors: `subdomain Clinics { context Visits {
      aggregate Visit has crud { country: Geo.Country id unchecked }
      projection Seen keyed by k { k: Geo.Country id  n: int  on(e: Geo.Added) by e.country { n := n + 1 } } } }`,
    deploy: `storage pg { type: postgres }
      resource s1 { for: Visits, kind: state, use: pg }`,
  };
  const ordered = (x: unknown): unknown => {
    if (Array.isArray(x))
      return x
        .map(ordered)
        .map((v) => [JSON.stringify(v), v] as const)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([, v]) => v);
    if (x instanceof Map) return ordered([...x]);
    if (x instanceof Set) return ordered([...x]);
    if (x && typeof x === "object")
      return Object.fromEntries(
        Object.keys(x)
          .sort()
          .map((k) => [k, ordered((x as Record<string, unknown>)[k])]),
      );
    return x;
  };
  const orders = <T>(xs: T[]): T[][] =>
    xs.length < 2
      ? [xs]
      : xs.flatMap((x, i) => orders(xs.filter((_, j) => j !== i)).map((rest) => [x, ...rest]));

  for (const [label, m] of Object.entries({
    events,
    resources,
    pages,
    authorization,
    qualifiedTypes,
  })) {
    it(`${label}: every order of the imports reads the same`, async () => {
      const dir = path.join(tmp, "p");
      fs.mkdirSync(dir);
      const files = ["domain", "reactors", "deploy"] as const;
      for (const f of files) fs.writeFileSync(path.join(dir, `${f}.ddd`), m[f]);
      const inSystem = "inSystem" in m ? m.inSystem : "";
      const read = async (order: readonly string[]) => {
        const imports = order.map((f) => `import "./${f}.ddd"`).join("\n");
        fs.writeFileSync(
          path.join(dir, "main.ddd"),
          asRoot(`${imports}\nsystem S { ${inSystem} }`),
        );
        const project = await parseProject(path.join(dir, "main.ddd"));
        // an import line's position moves with the order, nothing else does
        const reported = project.diagnostics.map((d) => d.replace(/main\.ddd:\d+/, "main.ddd"));
        const ir = project.errorCount === 0 ? validateLoomModel(project.loom) : [];
        const model = JSON.stringify(ordered(project.errorCount === 0 ? project.loom : null));
        return {
          diagnostics: [...reported, ...ir.map((d) => `${d.severity} ${d.message}`)].sort(),
          // a `with currentUser` site is named by its source offset
          model: model.replace(/"site":"(\w+):\d+"/g, '"site":"$1"'),
        };
      };
      const [first, ...rest] = orders([...files]);
      const expected = await read(first!);
      expect(expected.diagnostics.filter((d) => /^error | error: /.test(d))).toEqual([]);
      for (const order of rest) {
        const got = await read(order);
        expect(got.diagnostics, order.join()).toEqual(expected.diagnostics);
        expect(got.model === expected.model, `lowered model, imports ${order.join()}`).toBe(true);
      }
    }, 60_000);
  }

  for (const [label, m] of Object.entries({ events, resources, pages, authorization })) {
    it(label, async () => {
      const inSystem = "inSystem" in m ? m.inSystem : "";
      const whole = await generate("whole", {
        // declared in the order the split project's imports read them
        "main.ddd": `${m.reactors}\n${m.domain}\nsystem S {\n${m.deploy}\n${inSystem}\n}`,
      });
      const split = await generate("split", {
        "domain.ddd": m.domain,
        // imports nothing: the entry's imports make it one project
        "reactors.ddd": m.reactors,
        // the deployments are written at the root of their own file, the
        // `system` in the entry
        "deploy.ddd": m.deploy,
        "main.ddd": `import "./reactors.ddd"\nimport "./deploy.ddd"\nimport "./domain.ddd"\nsystem S { ${inSystem} }`,
      });
      expect([...split.keys()].sort()).toEqual([...whole.keys()].sort());
      // a `with currentUser` site is named by its source offset
      const siteless = (text = "") => text.replace(/site: "(\w+):\d+"/g, 'site: "$1"');
      for (const [file, text] of whole)
        expect(siteless(split.get(file)), file).toBe(siteless(text));
    }, 60_000);
  }
});

// A declaration of the project's single system may sit in another file, or at
// the root of one, so "the `system` node around me" is not where to look for it:
// `projectSystemMembers` / `projectNodes` (`composed-roots.ts`) are.  A new
// reader of the enclosing node says here why its own block is enough.
describe("readers of the enclosing system node", () => {
  const allowed: Record<string, string> = {
    "language/fix-hints.ts": "words a hint; resolves nothing",
    "language/validators/roles.ts": "skips a fragment with no system around it",
    "ir/lower/lower.ts": "fallback when the composed members are not passed in",
  };

  it("are each accounted for", () => {
    const src = new URL("../../../src/", import.meta.url);
    const found = ["language", "ir", "macros"].flatMap((dir) =>
      fs
        .readdirSync(new URL(`${dir}/`, src), { recursive: true, encoding: "utf8" })
        .filter((f) => f.endsWith(".ts"))
        .map((f) => `${dir}/${f}`)
        .filter((f) =>
          /getContainerOfType\([^)]*\bisSystem\)/.test(fs.readFileSync(new URL(f, src), "utf8")),
        ),
    );
    expect(found.sort()).toEqual(Object.keys(allowed).sort());
  });
});

// A workspace also holds files outside the project: a backup copy of the model,
// a second version, another project that reuses the names.
describe("a second declaration of a name outside the import closure", () => {
  const model = `system Rent { subdomain S {
    context Listings {
      published enum ListingStatus { Draft, Live }
      aggregate Listing has crud { status: ListingStatus }
    }
    context Sales {
      aggregate Deal has crud { listing: Listings.Listing id  state: Listings.ListingStatus }
    }
  } }`;

  async function buildBoth(other: string, own: string) {
    const { shared } = createDddServices(EmptyFileSystem);
    await shared.workspace.WorkspaceManager.initializeWorkspace([]);
    const factory = shared.workspace.LangiumDocumentFactory;
    // The other file is indexed first, as `broken.ddd` is before `model.ddd`.
    const docs = [
      factory.fromString(asRoot(other), URI.parse("inmemory:///w/broken.ddd")),
      factory.fromString(asRoot(own), URI.parse("inmemory:///w/model.ddd")),
    ];
    for (const doc of docs) shared.workspace.LangiumDocuments.addDocument(doc);
    await shared.workspace.DocumentBuilder.build(docs, { validation: true });
    return docs[1]!;
  }

  it("is not what a reference of the model resolves to", async () => {
    const own = await buildBoth(model, model);
    const strays: string[] = [];
    for (const node of AstUtils.streamAllContents(own.parseResult.value)) {
      for (const { reference } of AstUtils.streamReferences(node)) {
        const target = "ref" in reference ? reference.ref : undefined;
        const root = target && AstUtils.findRootNode(target);
        const uri = (root as { $document?: { uri: URI } } | undefined)?.$document?.uri;
        if (uri?.path === "/w/broken.ddd") strays.push(reference.$refText);
      }
    }
    expect(strays).toEqual([]);
    expect((own.diagnostics ?? []).filter((d) => d.severity === 1)).toEqual([]);
  });

  it("states nothing about the model's tenancy", async () => {
    const org = `system T { user { id: string  tenantId: Org id  permissions: string[] }
      subdomain Core { context People { aggregate Org { name: string } } } }`;
    const tenanted = org.replace("context People", "tenancy using Org context People");
    const own = await buildBoth(tenanted, org);
    const registry = [...AstUtils.streamAllContents(own.parseResult.value)].find(
      (n) => isAggregate(n) && n.name === "Org",
    ) as Aggregate;
    // The registry marker the block writes on its registry.
    expect(registry.members.filter((m) => m.$type === "AppliedCapability")).toEqual([]);
  });
});
