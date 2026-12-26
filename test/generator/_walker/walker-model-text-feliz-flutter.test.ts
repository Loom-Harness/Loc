// Implicit model-text sites on the Feliz (F#) and Flutter (Dart) frontends — the
// twin of the React reference (`walker-model-text.test.ts`).
//
// An `EnumBadge`'s value and a `label(…)` / `plural(…)` call read the identity
// keys the catalog carries (`<Ctx>.<Type>.<facet>[.<member>]`).  Each fact
// reaches the translator once.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { designClauseFor } from "../../fixtures/corpus/backends.js";

const SYSTEM = (platform: string) =>
  bindUiApis(`
system Shop {
  api ShopApi has routes(of: Catalog)
  subdomain Catalog {
    context Cat has handlers {
      enum Status { Draft, InReview }
      valueObject Address { street: string }
      aggregate Product has crud { name: string  status: Status  home: Address }
    }
  }
  storage db { type: postgres }
  resource s { for: Cat, kind: state, use: db }
  ui WebApp {
    framework: ${platform}
    page Home {
      route: "/"
      body: Stack {
        Heading { plural(Product) },
        KeyValueRow { label(Product.name), "x" },
        KeyValueRow { label(Address.street), "y" }
      }
    }
    page Other {
      route: "/other"
      state { products: Product[] = [] }
      body: Stack {
        Table { Column { label(Product.status), p => EnumBadge { p.status } }, rows: products }
      }
    }
  }
  deployable api { platform: node contexts: [Cat] dataSources: [s] serves: ShopApi port: 3000 }
  deployable web { platform: ${platform}${designClauseFor(platform)} targets: api ui: WebApp port: 3005 }
}`);

function fileEnding(files: Map<string, string>, suffix: string): string {
  const hit = [...files].find(([p]) => p.endsWith(suffix));
  if (!hit) throw new Error(`no ${suffix}`);
  return hit[1];
}

const catalogOf = (files: Map<string, string>): Record<string, string> =>
  JSON.parse(fileEnding(files, "contracts/messages.en.json")) as Record<string, string>;

/** The identity keys the fixture's labels + EnumBadge render. */
const IMPLICIT: Record<string, string> = {
  "Cat.Product.field.name": "Name",
  "Cat.Product.field.status": "Status",
  "Cat.Address.field.street": "Street",
  "Cat.Status.value.Draft": "Draft",
  "Cat.Status.value.InReview": "In Review",
};

describe("no page-scoped duplicate of a model fact", () => {
  for (const platform of ["feliz", "flutter"]) {
    it(`${platform}: the catalog holds each model fact under one identity key`, async () => {
      const catalog = catalogOf(await generateSystemFiles(SYSTEM(platform)));
      const byText = new Map<string, string[]>();
      for (const [k, v] of Object.entries(catalog)) byText.set(v, [...(byText.get(v) ?? []), k]);
      for (const [key, message] of Object.entries(IMPLICIT)) {
        expect(catalog[key], key).toBe(message);
        // A page's own `name` entry (its nav / app-bar label) is a different fact
        // from a model field that happens to read the same.
        const keys = (byText.get(message) ?? []).filter(
          (k) => /\.page\./.test(k) && !/\.page\.\w+\.name\./.test(k),
        );
        expect(keys, message).toEqual([]);
      }
    });
  }
});
