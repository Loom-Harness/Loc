import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { withPlurals } from "../../_helpers/plurals.js";
/**
 * The `masked-fields` build case shared by the frontend build harnesses.
 *
 * A `mask unless` field reaches a caller who fails the predicate as `null`, so
 * every client types it optional and every scaffolded read of it is null-safe.
 * The model reaches each read shape that has to be: a masked scalar
 * (`amount`), a masked `bool` (`flagged`, rendered three-way, not "No"), a
 * masked `provenanced` field (the `.value` hop and the lineage disclosure), and
 * a `derived` the mask taints (`total`).  The build proves the scaffolded pages
 * type-check against the optional client types.
 */

export type MaskedFieldsFramework = "react" | "vue" | "svelte" | "angular";

const DESIGN_FOR: Record<MaskedFieldsFramework, string> = {
  react: "mantine",
  vue: "vuetify",
  svelte: "shadcnSvelte",
  angular: "angularMaterial",
};

export function maskedFieldsSource(framework: MaskedFieldsFramework): string {
  const frameworkLine = framework === "react" ? "" : `framework: ${framework}`;
  // The web deployable names a pack of the ui's framework (`design:` is required).
  const design = DESIGN_FOR[framework];
  return withPlurals(
    bindUiApis(`
system Ledgers {
  roles { auditor }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Books {
    context Accounts has handlers {
      aggregate Ledger has crud {
        title: string
        amount: money mask unless currentUser.role == auditor
        flagged: bool mask unless currentUser.role == auditor
        score: int provenanced immutable mask unless currentUser.role == auditor
        derived total: money = amount + amount
        derived display: string = title
        operation rescore(n: int) requires currentUser.role == auditor {
          score := n
        }
      }
    }
  }
  storage db { type: postgres }
  resource ledgerState { for: Accounts, kind: state, use: db }
  ui Web has scaffold(subdomains: [Books], api: [BooksApi]) { ${frameworkLine} }
  api BooksApi has routes(of: Books)
  deployable api { platform: node, contexts: [Accounts], dataSources: [ledgerState], serves: BooksApi, port: 3000, auth: required }
  deployable web { platform: web design: ${design}, targets: api, ui: Web, port: 3001 }
}
`),
  );
}
