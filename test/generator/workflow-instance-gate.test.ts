// The workflow instance-READ gate (`workflow X requires <expr> { … }`) on all
// five backends — M-T3.15 §A2.
//
// `GET /workflows/<wf>/instances` and `.../instances/{id}` publish every
// instance's correlation id and state. They were ungated on every backend and
// invisible to `validateDefaultDeny` — the last member of the system-read class
// still in the "ungated" column after #2523 moved the folded projection out of
// it.
//
// They were also UNGATEABLE, which is why an emitter fix alone was never the
// answer: a workflow had no author-facing surface to hang a read gate on.
// Commands carry `requires` in their bodies; finds and projections carry it on
// the declaration header. This adds the header clause and enforces it.
//
// The contract pinned here, per backend:
//   1. BOTH instance routes gate — an ungated list is the same leak with half
//      the surface, and an ungated by-id read lets a caller confirm that a
//      correlation id exists.
//   2. The gate precedes the read, so a denied caller never reaches the store.
//   3. The COMMAND route keeps its own body gate. The two are independent: this
//      fixture gates the command on `clerk` and the reads on `supervisor`
//      precisely so a backend that conflated them would fail here.
//
// The negative case is pinned too — an ungated workflow emits no gate
// machinery at all, so this cannot pass by gating unconditionally.

import { describe, expect, it } from "vitest";
import { writeOutRefusals } from "../_helpers/declared-refusals.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/index.js";
import { workflowText } from "../_helpers/node-layout.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const READ_GATE = " requires currentUser.role == supervisor";

const system = (platform: string, gate: string) => `system Shop {
  roles { clerk supervisor }
  user { id: string role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Sales {
    context Orders has handlers {
      aggregate Order { code: string }
      workflow Fulfilment${gate} {
        orderId: Order id
        stage: string
        create start(order: Order id) requires currentUser.role == clerk {
          orderId := order
          stage := "started"
        }
      }
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)} contexts: [Orders] dataSources: [ordersState] serves: SalesApi port: 8080 auth: required }
}`;

async function fileEndingWith(platform: string, gate: string, suffix: string): Promise<string> {
  const files = await generateSystemFiles(system(platform, gate));
  if (suffix.endsWith("host/workflows.ts")) return writeOutRefusals(workflowText(files));
  for (const [path, content] of files) if (path.endsWith(suffix)) return writeOutRefusals(content);
  throw new Error(`no generated file ending with ${suffix} (platform ${platform})`);
}

/** Per backend: the file carrying the instance reads, the emitted 403 guard,
 *  and — per route — where the handler starts and the shared reader it calls.
 *  Assertions are scoped to the slice at `at`, so an anchor cannot be satisfied
 *  by an identical string in a sibling handler. */
const BACKENDS = [
  {
    name: "dotnet",
    file: "OrdersWorkflowInstancesController.cs",
    guard:
      'if (!(currentUser.Role == "supervisor")) throw new ForbiddenException("Forbidden: workflow Fulfilment instances");',
    list: { at: "AllFulfilmentInstances()", read: "ListFulfilmentInstancesAsync(" },
    byKey: { at: "GetFulfilmentInstanceById(", read: "GetFulfilmentInstanceAsync(" },
  },
  {
    name: "java",
    file: "OrdersWorkflowInstancesController.java",
    guard:
      'if (!(Objects.equals(currentUser.role(), "supervisor"))) throw new ForbiddenException("Forbidden: workflow Fulfilment instances");',
    list: { at: "allFulfilmentInstances()", read: ".listFulfilmentInstances()" },
    byKey: { at: "getFulfilmentInstanceById(", read: ".findFulfilmentInstance(" },
  },
  {
    name: "python",
    file: "http/workflow_routes.py",
    guard: 'raise ForbiddenError("Forbidden: workflow Fulfilment instances")',
    list: { at: "async def fulfilment_instances(", read: "read_fulfilment_instances(session)" },
    byKey: { at: "async def fulfilment_instance(", read: "read_fulfilment_instance(session, id)" },
  },
  {
    name: "elixir",
    file: "/workflow_instances_controller.ex",
    guard: '"Forbidden: workflow Fulfilment instances"',
    list: { at: "def fulfilment_instances(", read: ".fulfilment_instances()" },
    byKey: { at: "def fulfilment_instance(", read: ".fulfilment_instance(id)" },
  },
] as const;

// Node routes the instance reads through the api unit: the list route carries
// its own gate and calls the reader, the by-key read is a scaffolded query
// handler whose dispatch function gates before the reader.
const NODE_GUARD =
  'if (!((!currentUser.isSystem) && (currentUser.role === "supervisor"))) throw new ForbiddenError("Forbidden: workflow Fulfilment instances");';

describe("workflow instance-read gate", () => {
  it("node: gates BOTH instance routes, each before its read", async () => {
    const dispatch = await fileEndingWith("node", READ_GATE, "orders/dispatch.ts");
    const list = dispatch.slice(dispatch.indexOf("export async function pageList"));
    expect(list.indexOf(NODE_GUARD)).toBeGreaterThan(-1);
    expect(list.indexOf("readFulfilmentInstancePage(work, ")).toBeGreaterThan(
      list.indexOf(NODE_GUARD),
    );
    const byKey = dispatch.slice(dispatch.indexOf("export async function dispatchGet"));
    expect(byKey.indexOf(NODE_GUARD)).toBeGreaterThan(-1);
    expect(byKey.indexOf("readFulfilmentInstance(work, ")).toBeGreaterThan(
      byKey.indexOf(NODE_GUARD),
    );
  });

  it("node: an UNGATED workflow emits no instance gate", async () => {
    for (const suffix of ["sales-api/routes.ts", "orders/dispatch.ts"]) {
      const out = await fileEndingWith("node", "", suffix);
      expect(out).not.toContain("Forbidden: workflow Fulfilment");
      expect(out).not.toContain('"supervisor"');
    }
  });

  for (const b of BACKENDS) {
    it(`${b.name}: gates BOTH instance routes, each before its read`, async () => {
      const out = await fileEndingWith(b.name, READ_GATE, b.file);
      const occurrences = out.split(b.guard).length - 1;
      expect(occurrences, `expected 2 gates on ${b.name}, got ${occurrences}`).toBe(2);
      for (const route of [b.list, b.byKey]) {
        const start = out.indexOf(route.at);
        expect(start, `handler '${route.at}' not found on ${b.name}`).toBeGreaterThan(-1);
        const body = out.slice(start);
        const gateAt = body.indexOf(b.guard);
        const readAt = body.indexOf(route.read);
        expect(gateAt, `no gate in '${route.at}' on ${b.name}`).toBeGreaterThan(-1);
        expect(readAt, `no read in '${route.at}' on ${b.name}`).toBeGreaterThan(-1);
        expect(readAt).toBeGreaterThan(gateAt);
      }
    });
  }

  for (const b of BACKENDS) {
    it(`${b.name}: an UNGATED workflow emits no instance gate`, async () => {
      const out = await fileEndingWith(b.name, "", b.file);
      expect(out).not.toContain("Forbidden: workflow Fulfilment instances");
      expect(out).not.toContain('"supervisor"');
    });
  }

  it("the read gate is independent of the command gate", async () => {
    // The command is gated on `clerk`, the reads on `supervisor`. A backend
    // that reused one predicate for both — or let the header gate swallow the
    // command — would show the wrong role at one of the two sites.
    const wf = await fileEndingWith("node", READ_GATE, "host/workflows.ts");
    const routes = await fileEndingWith("node", READ_GATE, "sales-api/routes.ts");
    const dispatch = await fileEndingWith("node", READ_GATE, "orders/dispatch.ts");
    const cmdAt = wf.indexOf('operationId: "startFulfilment"');
    expect(cmdAt).toBeGreaterThan(-1);
    const command = wf.slice(cmdAt);
    expect(command).toContain('currentUser.role === "clerk"');
    expect(command).not.toContain('"supervisor"');
    expect(routes).not.toContain('"clerk"');
    expect(dispatch).not.toContain('"clerk"');
  });

  it("declares the 403 it can answer, not just enforces it", async () => {
    expect(await fileEndingWith("node", READ_GATE, "sales-api/routes.ts")).toContain(
      '403: { description: "Forbidden", content: { "application/problem+json": { schema: ProblemDetails } } },',
    );
    expect(
      await fileEndingWith("dotnet", READ_GATE, "OrdersWorkflowInstancesController.cs"),
    ).toContain('[ProducesResponseType(typeof(ProblemResponse), 403, "application/problem+json")]');
    expect(await fileEndingWith("python", READ_GATE, "http/workflow_routes.py")).toContain(
      '403: {"model": ProblemDetails, "description": "Forbidden", "content": PROBLEM_JSON}',
    );
  });
});
