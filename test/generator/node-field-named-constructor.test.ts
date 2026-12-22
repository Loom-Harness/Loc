import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";

// A field named `constructor` cannot back a class getter (TS1341: "Class
// constructor may not be an accessor"), and an instance's own `.constructor`
// is the class.  Node escapes only the instance-member spelling
// (`constructor_`); the wire key, column name and plain-object keys keep the
// declared name.

const SRC = `
system S { subdomain D { context C {
  aggregate A is optimisticallyConcurrent, has crud {
    constructor: string
    n: int
    contains items: Item[]
    entity Item { constructor: string  q: int }
  }
  valueObject V { constructor: string  k: int  derived constructor2: string = constructor }
  aggregate B is optimisticallyConcurrent, has crud {
    name: string
    tag: V
    contains constructor: Slot[]
    derived constructor2: string = name
    entity Slot { constructor: string }
  }
} }
  storage p { type: postgres }
  resource r { for: C, kind: state, use: p }
  deployable api { platform: node, contexts: [C], dataSources: [r], port: 3000, serves: none
}
}
`;

describe("node: a field named `constructor`", () => {
  it("escapes the getter and every instance read, keeps wire/column keys", async () => {
    const files = await generateSystemFiles(SRC);
    const domain = files.get("api/c/a.ts")!;
    expect(domain).not.toMatch(/get constructor\(/);
    expect(domain.match(/get constructor_\(\): string/g)).toHaveLength(2);

    const repo = files.get("api/c/a.repository.ts")!;
    expect(repo).toContain("constructor: aggregate.constructor_,");
    expect(repo).toContain("constructor: child.constructor_,");
    expect(repo).not.toMatch(/(aggregate|child)\.constructor\b[^_]/);

    // The wire contract and the column stay `constructor`.
    expect(files.get("api/api/a.routes.ts")!).toContain("constructor: z.string()");
    expect(files.get("api/c/schema.ts")!).toContain('constructor: text("constructor")');
  });

  it("escapes value-object fields, containments and derived members the same way", async () => {
    const files = await generateSystemFiles(SRC);
    const vo = files.get("api/c/value-objects.ts")!;
    expect(vo).toContain("readonly constructor_: string;");
    expect(vo).toContain("this.constructor_ = constructor;");
    expect(vo).toContain("this.constructor_ === other.constructor_");
    expect(vo).not.toMatch(/readonly constructor:/);

    const b = files.get("api/c/b.ts")!;
    expect(b).toContain("get constructor_(): readonly Slot[]");
    expect(b).not.toMatch(/get constructor\(/);

    const wire = files.get("api/c/b.repository.ts")!;
    expect(wire).toContain("constructor: root.constructor_.map(");
    expect(wire).toContain("constructor: e.constructor_");
    expect(wire).toContain("constructor: root.tag.constructor_");
  });
});
