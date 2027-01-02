// The scaffolded pages a role-split app needs out of the box (the helpdesk
// evaluation, findings U1–U4 and U7):
//
//   * the List names each row by its natural label and links it to Detail,
//     instead of leading with a truncated raw id; the `auditable` bookkeeping
//     columns drop and the column count is capped (Detail keeps everything);
//   * Detail shows `derived` values read-only;
//   * Home offers no card for a List the principal may be refused;
//   * an operation whose `requires` reads only `currentUser` hides its Detail
//     trigger for a principal it refuses, as `Action` does.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";
import { withPlurals } from "../_helpers/plurals.js";

const DOMAIN = `
  user { id: string  role: string  customerId: Customer id? }
  auth { provider: keycloak  enforcement: opt }
  subdomain Sup { context T has handlers {
    enum St { Open, Closed }
    aggregate Customer has crud {
      name: string
      derived display: string = name
    }
    aggregate Ticket is timestamped, attributed {
      number: string
      subject: string
      status: St = Open
      customer: Customer id
      a1: string?
      a2: int = 0
      a3: bool = false
      a4: string?
      a5: string?
      a6: string?
      derived display: string = number + " " + subject
      derived isOpen: bool = status != Closed
      create(number: string, subject: string, customer: Customer id) requires currentUser.role == agent { }
      operation retitle(subject: string) requires currentUser.role == agent when isOpen {
        this.subject := subject
      }
      operation close() requires currentUser.role == agent or currentUser.customerId == customer when isOpen {
        status := Closed
      }
    }
    aggregate Tag {
      weight: int
      operation bump() requires true { weight := weight + 1 }
    }
    criterion TicketsUnassigned of Ticket = status == Open
    criterion TicketsMine of Ticket = customer == currentUser.customerId
    criterion TicketsBySubject(s: string) of Ticket = subject == s
    policy { read Ticket requires currentUser.role == agent }
  } }
  api A has routes(of: Sup)
  storage db { type: postgres }
  resource st { for: T, kind: state, use: db }
  ui W has pages(of: [A]), home { }`;

const SOURCE = `system S {
    roles { agent }
    ${DOMAIN}
    deployable api { platform: node, contexts: [T], resources: [st], serves: A, port: 3000, auth: required }
    deployable web { platform: web design: shadcn, targets: api, ui: W { A: api }, port: 3001, auth: ui }
  }`;

function file(files: Map<string, string>, path: string): string {
  const out = files.get(path);
  if (out === undefined) {
    const near = [...files.keys()].filter((k) => k.includes("ticket")).join("\n  ");
    throw new Error(`no ${path}; ticket files:\n  ${near}`);
  }
  return out;
}

describe("scaffolded List columns (U1)", () => {
  it("links each row by its label, drops the id column and the audit bookkeeping, caps the columns", async () => {
    const files = await generateSystemFiles(withPlurals(SOURCE));
    const list = file(files, "web/src/pages/tickets/list.tsx");
    // The label cell is the Detail link.
    expect(list).toContain(
      '<RouterLink to={("/tickets/" + String(row.id))} className="app-link">{row.display}</RouterLink>',
    );
    // No raw-id column.
    expect(list).not.toContain("<IdValue id={ row.id } />");
    // `number` / `subject` are already inside `display`.
    expect(list).not.toMatch(/"Number"\)|"Subject"\)/);
    // `auditable` bookkeeping stays off the list; `createdAt` is not reached
    // because the cap (6 data columns) is hit first.
    for (const h of ["Updated At", "Created By", "Updated By", "Created At"]) {
      expect(list).not.toContain(`"${h}")`);
    }
    // A literal header is page-keyed; a model-derived one (`label(Ticket.status)`)
    // is identity-keyed.
    const headers = [
      ...list.matchAll(/(?:columnHeader\.\w+|\.field\.\w+|\.name\.one)", "([^"]+)"/g),
    ].map((m) => m[1]);
    // One QueryView per arm (the `bySubject` filter arm, then `all`): each
    // table is the label column + six data columns.
    expect(headers.slice(0, 7)).toEqual(["Ticket", "Status", "Customer", "A1", "A2", "A3", "A4"]);
  });

  it("keeps the id column when the aggregate has no natural label", async () => {
    const files = await generateSystemFiles(withPlurals(SOURCE));
    const list = file(files, "web/src/pages/tags/list.tsx");
    expect(list).toContain("<IdValue id={ row.id } />");
  });
});

describe("Detail shows derived values (U2)", () => {
  it("renders each scalar derived read-only after the stored fields", async () => {
    const files = await generateSystemFiles(withPlurals(SOURCE));
    const detail = file(files, "web/src/pages/tickets/detail.tsx");
    // `display` is the page's heading, and no line of its own.
    expect(detail).toMatch(/<h1 [^>]*>\{ticket\.data\.display\}<\/h1>/);
    expect(detail).not.toContain("tickets-detail-display");
    expect(detail).toMatch(
      /data-testid="tickets-detail-isOpen"><p [^>]*>\{\(ticket\.data\.isOpen \? t\("[\w.]+", "Yes"\) : t\("[\w.]+", "No"\)\)\}<\/p>/,
    );
  });
});

describe("Home cards honour the List gate (U4)", () => {
  it("offers a card only for a List every principal may open", async () => {
    const files = await generateSystemFiles(withPlurals(SOURCE));
    const home = file(files, "web/src/pages/home.tsx");
    expect(home).toContain('to="/customers"');
    expect(home).not.toContain('to="/tickets"');
  });
});

describe("operation triggers honour a currentUser-only `requires` (U7)", () => {
  it("hides the agent-only trigger, keeps the instance-gated one", async () => {
    const detail = file(
      await generateSystemFiles(withPlurals(SOURCE)),
      "web/src/pages/tickets/detail.tsx",
    );
    expect(detail).toMatch(/\{\(currentUser\.role === "agent"\) \? \(\s*<RetitleTicketDialog/);
    // `close` reads `customer` (an instance field) — not client-evaluable, so
    // its trigger is not wrapped in a session gate.
    expect(detail).not.toMatch(/currentUser\.customerId/i);
  });
});
