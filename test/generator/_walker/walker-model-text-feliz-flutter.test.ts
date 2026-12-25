// Implicit model-text sites on the Feliz (F#) and Flutter (Dart) frontends — the
// fan-out of the React reference (`walker-model-text.test.ts`, #4448).
//
// A form field's label, an enum select's options, the create submit button and an
// `EnumBadge`'s value read the SAME identity keys the catalog carries
// (`<Ctx>.<Type>.<facet>[.<member>]`), spelled in each target's translate call
// (`I18n.t "k" "d"` / `t('k', 'd')`).  Each fact reaches the translator once.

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
        CreateForm { of: Product }
      }
    }
    page Other {
      route: "/other"
      body: Stack {
        QueryView {
          of: ShopApi.Product.all,
          paged: true,
          data: rows => Table { Column { label(Product.status), p => EnumBadge { p.status } }, rows: rows.items }
        }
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

/** The implicit-site keys the fixture's CreateForm + EnumBadge render. */
const IMPLICIT: Record<string, string> = {
  "Cat.Product.field.name": "Name",
  "Cat.Product.field.status": "Status",
  "Cat.Address.field.street": "Street",
  "Cat.Product.field.home": "Home",
  "Cat.Product.op.create": "Create",
  "Cat.Status.value.Draft": "Draft",
  "Cat.Status.value.InReview": "In Review",
};

describe("no page-scoped duplicate of a model fact", () => {
  for (const platform of ["feliz", "flutter"]) {
    it(`${platform}: the catalog holds each model fact under one identity key`, async () => {
      const catalog = catalogOf(await generateSystemFiles(SYSTEM(platform)));
      const byText = new Map<string, string[]>();
      for (const [k, v] of Object.entries(catalog)) byText.set(v, [...(byText.get(v) ?? []), k]);
      for (const message of Object.values(IMPLICIT)) {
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
