// A variant `match` over a `T?` subject is a presence check (D-ABSENCE-MODEL):
// `T option` lowers to `T?`, so the `T` arm runs on present and `else` on
// absent.  A `T?` has no tagged form at runtime, so a backend that probed a
// `type` discriminator would compile and never take the `T` arm.

import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { withPlurals } from "../_helpers/plurals.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const SOURCE = (platform: string) => `
system S {
  subdomain D { context Shop has handlers {
    aggregate Order has crud {
      code: string
      note: string?
      operation caption(): string { return match note { string s => s, else => "none" } }
    }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Shop, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)} contexts: [Shop] dataSources: [st] serves: A }
}
`;

const EXPECTED: Record<string, { file: string; line: string }> = {
  node: { file: "d/shop/order.ts", line: 'return this._note !== null ? this._note : "none";' },
  python: {
    file: "d/app/domain/order.py",
    line: 'return (self._note if self._note is not None else "none")',
  },
  java: {
    file: "/Order.java",
    line: 'return this.note != null ? this.note : "none";',
  },
  dotnet: {
    file: "d/Domain/Orders/Order.cs",
    line: 'return this.Note is not null ? this.Note : "none";',
  },
  elixir: {
    file: "d/lib/d/shop.ex",
    line: '{:ok, (if record.note != nil, do: record.note, else: "none")}',
  },
};

describe("match over a `T?` subject", () => {
  for (const [platform, { file, line }] of Object.entries(EXPECTED)) {
    it(`${platform}: validates and renders a presence check`, async () => {
      const files = await generateSystemFiles(withPlurals(SOURCE(platform)));
      const hitPath = dotnetPaths(files, file)[0];
      const hit = hitPath === undefined ? undefined : ([hitPath, files.get(hitPath)!] as const);
      expect(hit, `${platform}: no ${file}`).toBeDefined();
      expect(hit![1]).toContain(line);
    });
  }
});
