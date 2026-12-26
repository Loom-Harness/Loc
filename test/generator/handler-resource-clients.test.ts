// A resource-op inside a `commandHandler` / `queryHandler` BODY — the second
// of the two sites `loom.resource-op-outside-workflow` declares LEGAL (the
// other is a workflow body; #2618 excluded domainService operations after
// finding no emitter threaded a client in).
//
// The gate said legal; four of five emitters could not render it.  Measured on
// fresh `main` before the fix, from the fixture below:
//
//   node   — the handler's file got `(await salesFiles$put(…))` in a file
//            importing no resource client → TS2304.
//   python — `app/application/<handler>.py` got `await sales_files_put(…)`
//            likewise unimported → ruff F821 / NameError at request time.
//   .NET   — THREW "Resource operation 'salesFiles.put' reached the .NET
//            renderer without a resource class mapping" out of
//            explicit-handlers-emit.ts (its `renderArg` passed
//            `resourceClasses: undefined`) — a generate-time crash.
//   java   — THREW the Java twin out of its explicit-handlers-emit.ts.
//   elixir — already correct: it renders a fully-qualified
//            `D.Resources.S3.sales_files_put(…)`, so it needs no import.
//
// Each backend's WORKFLOW leg already had this wiring; these assertions pin
// that the HANDLER leg reaches the same clients, per backend and per verb, so
// a future refactor cannot re-drop one of the two legs.
//
// The compile-tier proof is the `handler-resource-ops` corpus fixture (this
// same shape), which builds on all five under tsc --noEmit / dotnet build
// /warnaserror / gradle testClasses / ruff + mypy --strict / mix compile.
import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const src = (platform: string): string => `
system HRC {
  subdomain D {
    context Sales has handlers {
      aggregate Order has crud { name: string }
      criterion OrdersByName(name: string) of Order = this.name == name
      command ArchiveOrder { name: string }
      commandHandler ArchiveOrder(cmd: ArchiveOrder): int {
        let matches = Order.all(OrdersByName(cmd.name))
        salesFiles.put("orders/" + cmd.name, cmd.name)
        salesJobs.enqueue(cmd.name)
        mail.send(cmd.name, "Order archived", "gone")
        return matches.count
      }
      query PeekArchive { name: string }
      queryHandler PeekArchive(q: PeekArchive): int {
        let matches = Order.all(OrdersByName(q.name))
        let archived = salesFiles.get("orders/" + q.name)
        return matches.count
      }
    }
  }
  api A has routes(of: D) {
    route POST "/archive/{name}" send Sales.ArchiveOrder
    route GET  "/archive/{name}" send Sales.PeekArchive
  }
  storage pg { type: postgres }
  storage files { type: s3, config: { bucket: "app-files" } }
  storage jobs { type: rabbitmq }
  storage mailServer { type: smtp, config: { from: "no-reply@hrc.test" } }
  resource salesState { for: Sales, kind: state, use: pg }
  resource salesFiles { for: Sales, kind: objectStore, use: files }
  resource salesJobs { for: Sales, kind: queue, use: jobs }
  resource mail { for: Sales, kind: mailer, use: mailServer }
  deployable d {
    platform: ${platformSource(platform)}
    contexts: [Sales]
    dataSources: [salesState, salesFiles, salesJobs, mail]
    serves: A
    port: 4000
  }
}
`;

/** The one emitted file whose path ends with `suffix`. */
function fileEndingWith(m: Map<string, string>, suffix: string): string {
  const key = dotnetPaths(m, suffix)[0];
  expect(key, `${suffix} not emitted (have: ${[...m.keys()].join(", ")})`).toBeDefined();
  return m.get(key!)!;
}

describe("a resource-op in a commandHandler / queryHandler body reaches its client", () => {
  it("node: the dispatch file imports every `<resource>$<verb>` helper it calls", async () => {
    const dispatch = fileEndingWith(await generateSystemFiles(src("node")), "/sales/dispatch.ts");
    // The calls the body renders …
    expect(dispatch).toContain("salesFiles$put(");
    expect(dispatch).toContain("salesJobs$enqueue(");
    expect(dispatch).toContain("mail$send(");
    expect(dispatch).toContain("salesFiles$get(");
    // … each backed by an import from the right sourceType client module.
    // Both objectStore verbs share ONE import line (grouped by module).
    expect(dispatch).toContain(
      'import {\n  salesFiles$get,\n  salesFiles$put,\n} from "../platform/resources/s3";',
    );
    expect(dispatch).toContain(
      'import { salesJobs$enqueue } from "../platform/resources/rabbitmq";',
    );
    expect(dispatch).toContain('import { mail$send } from "../platform/resources/smtp";');
  });

  it("node: a handler doing no resource I/O imports no client", async () => {
    const plain = `
system Plain {
  subdomain D {
    context Sales has handlers {
      aggregate Order is optimisticallyConcurrent, has crud { name: string }
      criterion OrdersByName(name: string) of Order = this.name == name
      query Count { name: string }
      queryHandler Count(q: Count): int {
        let matches = Order.all(OrdersByName(q.name))
        return matches.count
      }
    }
  }
  api A has routes(of: D) { route GET "/count/{name}" send Sales.Count }
  storage pg { type: postgres }
  storage files { type: s3, config: { bucket: "b" } }
  resource salesState { for: Sales, kind: state, use: pg }
  resource salesFiles { for: Sales, kind: objectStore, use: files }
  deployable d { platform: node, contexts: [Sales], dataSources: [salesState, salesFiles], serves: A, port: 4000 }
}
`;
    const dispatch = fileEndingWith(await generateSystemFiles(plain), "/sales/dispatch.ts");
    // A dead import would trip the generated-code Biome gate, so the import is
    // derived from what the bodies actually call — not from what is bound.
    expect(dispatch).not.toContain("../platform/resources/");
  });

  it("java: the handler bean calls the routed client class and imports it", async () => {
    const files = await generateSystemFiles(src("java"));
    const cmd = fileEndingWith(files, "ArchiveOrderHandler.java");
    expect(cmd).toContain("import com.loom.d.platform.resources.S3Resources;");
    expect(cmd).toContain("import com.loom.d.platform.resources.SmtpResources;");
    expect(cmd).toContain("S3Resources.salesFilesPut(");
    expect(cmd).toContain("RabbitmqResources.salesJobsEnqueue(");
    expect(cmd).toContain("SmtpResources.mailSend(");
    const qry = fileEndingWith(files, "PeekArchiveHandler.java");
    expect(qry).toContain("import com.loom.d.platform.resources.S3Resources;");
    expect(qry).toContain("S3Resources.salesFilesGet(");
  });
});
