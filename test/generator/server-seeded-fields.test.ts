// A server-owned field with no default takes the shared language-defined seed
// (`src/ir/util/server-init-seed.ts`) in EVERY backend's create factory.
//
// Measured on booted backends against Postgres before this was shared
// (`create(title)` then GET the row; the full matrix is in the PR body):
//
//                          node    python  dotnet        java   elixir
//   openedAt: datetime     now     now     0001-01-01    500    500
//   hits: int              0       0       0             0      500
//   weight: decimal        0       0       0             500    500
//   escalated: bool        false   false   false         false  500
//   note: string           ""      ""      500           500    500
//   labels: string[]       []      []      500           500    500
//   seenAt: datetime internal  201  201    201           500    422
//
// The runtime half is the `corpus/managed-seeds` wire golden on all seven
// legs; these are the emitted-code assertions per backend.
import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const src = (platform: string): string => `
system Seeds {
  subdomain D {
    context Desk with scaffoldHandlers {
      aggregate Ticket {
        title: string
        openedAt: datetime managed
        hits: int managed
        weight: decimal managed
        escalated: bool managed
        note: string managed
        labels: string[] managed
        seenAt: datetime internal
        create(title: string) { }
      }
      repository Tickets for Ticket { }
    }
  }
  api A with scaffoldApi(of: D)
  storage pg { type: postgres }
  resource st { for: Desk, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)}, contexts: [Desk], dataSources: [st], serves: A, port: 4000 }
}
`;

function fileEndingWith(m: Map<string, string>, suffix: string): string {
  const key = [...m.keys()].find((k) => k.endsWith(suffix));
  expect(key, `${suffix} not emitted`).toBeDefined();
  return m.get(key!)!;
}

describe("server-owned fields with no default are seeded in every create factory", () => {
  it("node and python already seeded — and still do, from the same table", async () => {
    const ts = fileEndingWith(await generateSystemFiles(src("node")), "desk/ticket.ts");
    expect(ts).toContain("openedAt: new Date(),");
    expect(ts).toContain('note: "",');
    const py = fileEndingWith(await generateSystemFiles(src("python")), "app/domain/ticket.py");
    expect(py).toContain("opened_at=datetime.now(UTC),");
    expect(py).toContain('note="",');
    expect(py).toContain("labels=[],");
  });
});

// A stamped guid (`auditable`'s `createdBy`) has no language-defined seed — the
// gate refuses an UNWRITTEN guid — but its stamp fills it at persist time, so
// node and python still name a string-typed placeholder in the factory. `null`
// there fails `tsc` / `mypy --strict` (the node `ts-build` and python-build
// legs build this same fixture).
describe("a stamped non-optional id keeps a type-valid factory placeholder", () => {
  const stamped = (platform: string): string => `
system Stamps {
  user { id: guid  name: string }
  subdomain D {
    context Desk with scaffoldHandlers {
      aggregate Order with crudish, auditable {
        label: string
      }
      repository Orders for Order { }
    }
  }
  api A with scaffoldApi(of: D)
  storage pg { type: postgres }
  resource st { for: Desk, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)}, contexts: [Desk], dataSources: [st], serves: A, auth: required, port: 4000 }
}
`;

  it('node: createdBy / updatedBy are "", never null', async () => {
    const ts = fileEndingWith(await generateSystemFiles(stamped("node")), "desk/order.ts");
    expect(ts).toContain('createdBy: "",');
    expect(ts).toContain('updatedBy: "",');
    expect(ts).not.toMatch(/(created|updated)By: null,/);
  });
});
