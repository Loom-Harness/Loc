// The model the conformance gate is proved on: the M2 exit fixture
// `tenancy-gated` as committed, plus four additions the gate needs and the
// fixture does not carry.
//
//   - `auth { oidc … }`: the harness contract's credentials are a mock OIDC
//     issuer only.  The fixture authenticates through the
//     dev-stub, and a server generated without an `oidc` block has no issuer
//     setting to point at the gate's issuer.  `enforcement: opt` keeps every
//     read the fixture serves open, as it is without an `auth` block.
//   - `Note.secret … mask unless`: a masked field, so a dropped mask can be
//     planted and caught.
//   - `Ticket` with a read gate and a gated `destroy`: a delete passes the
//     row's read gate first and then its own gate, so a missing gate on delete
//     can be planted and caught.  (`policy { write X requires … }` is still
//     refused at phase ⑦, `loom.policy-form-pending`.)
//   - `NotesTitled` and `noteTitle`: a handler that answers masked aggregates
//     and a workflow that answers one of its fields, the two answers no probe
//     reads for a masked value and the attack sweep does.
//
// Each addition is appended to the fixture's text, never edited into it, so
// the committed fixture stays the one the corpus legs run.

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
      policy {
        read Ticket requires currentUser.role == clerk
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
  const user = "  user { id: guid  tenantId: string  role: string }\n";
  const api = "  api BillingApi has routes(of: Core) {\n";
  const billing = "    context Billing has handlers, multitenancy {\n";
  if (!base.includes(user) || !base.includes(billing) || !base.includes(api)) {
    throw new Error("tenancy-gated changed shape: update test/conformance/exit-model.ts");
  }
  return withPlurals(
    base
      .replace("roles { agent }", "roles { agent clerk }")
      .replace(user, user + AUTH)
      .replace(billing, billing + BILLING_ADDITIONS)
      .replace(api, api + NOTE_ROUTE),
  );
}
