// The model the conformance gate is proved on: the M2 exit fixture
// `tenancy-gated` as committed, plus five additions the gate needs and the
// fixture does not carry.
//
//   - `auth { oidc … }`: the harness contract's credentials are a mock OIDC
//     issuer only.  `enforcement: opt` keeps every read the fixture serves
//     open.
//   - `Note.secret … mask unless`: a masked field, so a dropped mask can be
//     planted and caught.
//   - `Ticket` with a read gate and a gated `destroy`: a delete passes the
//     row's read gate first and then its own gate, so a missing gate on delete
//     can be planted and caught.  (`policy { write X requires … }` is still
//     refused at phase ⑦, `loom.policy-form-pending`.)
//   - `NotesTitled` and `noteTitle`: a handler that answers masked aggregates
//     and a workflow that answers one of its fields, the two answers no probe
//     reads for a masked value and the attack sweep does.
//   - `Party` with a `Person` everybody reads and a `Firm` under a read gate:
//     two types in one table, which the attack sweep over HTTP must tell apart.
//
// Each addition is appended to the fixture's text, never edited into it, so
// the committed fixture stays the one the corpus legs run.

import { AUTH_BLOCK } from "../../scripts/codemod-auth-block.mjs";
import { withPlurals } from "../_helpers/plurals.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";

const AUTH = `
  auth {
    enforcement: opt
    oidc {
      issuer: env("OIDC_ISSUER")
      clientId: env("OIDC_CLIENT_ID")
    }
  }
`;

const BILLING_ADDITIONS = `
      aggregate Note is tenantOwned, optimisticallyConcurrent has crud {
        title: string
        secret: string mask unless currentUser.role == agent
      }
      aggregate Ticket is tenantOwned, optimisticallyConcurrent {
        subject: string
        create(subject: string) { }
        destroy requires currentUser.role == agent {
        }
      }
      abstract aggregate Party { name: string }
      aggregate Person extends Party is tenantOwned {
        nick: string
        create(name: string, nick: string) { name := name  nick := nick }
      }
      aggregate Firm extends Party is tenantOwned {
        vat: string
        create(name: string, vat: string) { name := name  vat := vat }
      }
      policy {
        read Ticket requires currentUser.role == clerk
        read Firm requires currentUser.role == clerk
      }
      criterion NotesByTitle(t: string) of Note = this.title == t
      query NotesTitled { t: string }
      queryHandler NotesTitled(q: NotesTitled): Note[] {
        let r = Note.all(NotesByTitle(q.t))
        return r
      }
      workflow noteTitle {
        create(note: Note id): string {
          let n = Note.get(note)
          return n.title
        }
      }
`;

const NOTE_ROUTE = `    route GET "/notes/titled/{t}" send Billing.NotesTitled
`;

/** The exit fixture's node source with the gate's additions. */
export function exitGateSource(): string {
  const base = corpusSourceFor("tenancy-gated", "node");
  const api = "  api BillingApi has routes(of: Core) {\n";
  const billing = "    context Billing has handlers, multitenancy {\n";
  if (!base.includes(AUTH_BLOCK) || !base.includes(billing) || !base.includes(api)) {
    throw new Error("tenancy-gated changed shape: update test/conformance/exit-model.ts");
  }
  return withPlurals(
    base
      .replace("roles { agent }", "roles { agent clerk }")
      .replace(AUTH_BLOCK, AUTH.trim())
      .replace(billing, billing + BILLING_ADDITIONS)
      .replace(api, api + NOTE_ROUTE),
  );
}
