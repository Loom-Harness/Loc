// What a create factory writes into a field off the create input: the default
// the model gives it, the empty list for a list without one, and a type-valid
// placeholder where a stamp supplies the value later.
//
// The runtime half is the `corpus/managed-seeds` wire golden; these are the
// emitted-code assertions.
import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const src = (platform: string): string => `
system Seeds {
  subdomain D {
    context Desk has handlers {
      aggregate Ticket {
        title: string
        protected openedAt: datetime = now()
        protected hits: int = 0
        protected weight: decimal = 0
        protected escalated: bool = false
        protected note: string = ""
        protected labels: string[]
        internal seenAt: datetime = now()
        create(title: string) { }
      }
    }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Desk, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)}, contexts: [Desk], resources: [st], serves: A, port: 4000 }
}
`;

function fileEndingWith(m: Map<string, string>, suffix: string): string {
  const key = [...m.keys()].find((k) => k.endsWith(suffix));
  expect(key, `${suffix} not emitted`).toBeDefined();
  return m.get(key!)!;
}

describe("a server-owned field takes its first value in the create factory", () => {
  it("a default is written, a list starts empty", async () => {
    const ts = fileEndingWith(await generateSystemFiles(src("node")), "desk/ticket.ts");
    expect(ts).toContain("openedAt: new Date(),");
    expect(ts).toContain('note: "",');
    const py = fileEndingWith(await generateSystemFiles(src("python")), "app/domain/ticket.py");
    expect(py).toContain("opened_at=datetime.now(UTC),");
    expect(py).toContain('note="",');
    expect(py).toContain("labels=[],");
  });
});

// A stamped guid (`attributed`'s `createdBy`) is filled at persist time, so node
// and python still name a string-typed placeholder in the factory. `null`
// there fails `tsc` / `mypy --strict` (the node `ts-build` and python-build
// legs build this same fixture).
// Wiring no booted tier sees: a `0` here is a type error (`number` for `bigint`),
// which only the emitted project's `tsc` reports.
it("node: a long the create body sets is held as a bigint until then", async () => {
  const long = src("node")
    .replace("{ }\n", "{ big := 5 }\n")
    .replace("title: string\n", "title: string\n        protected big: long\n");
  const ts = fileEndingWith(await generateSystemFiles(long), "desk/ticket.ts");
  expect(ts).toContain("big: 0n,");
});

describe("a stamped non-optional id keeps a type-valid factory placeholder", () => {
  const stamped = (platform: string): string => `
system Stamps {
  user { id: guid  name: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    context Desk has handlers {
      aggregate Order is timestamped, attributed has crud {
        label: string
      }
    }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Desk, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)}, contexts: [Desk], resources: [st], serves: A, auth: required, port: 4000 }
}
`;

  it('node: createdBy / updatedBy are "", never null', async () => {
    const ts = fileEndingWith(await generateSystemFiles(stamped("node")), "desk/order.ts");
    expect(ts).toContain('createdBy: "",');
    expect(ts).toContain('updatedBy: "",');
    expect(ts).not.toMatch(/(created|updated)By: null,/);
  });
});
