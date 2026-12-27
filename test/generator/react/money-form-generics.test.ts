import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { withPlurals } from "../../_helpers/plurals.js";

// ---------------------------------------------------------------------------
// A form over a bare `money` field is typed on both sides of its schema.
//
// `zodResolver` types the resolver's INPUT as `z.input`.  Money is the one wire
// type whose schema TRANSFORMS on parse (decimal string in, `Decimal` out), so
// `z.input ≠ z.output` and the single-generic `useForm<Create<Agg>Request>`
// asks for a `Resolver<{total: Decimal}, …>` while `zodResolver` hands back a
// `Resolver<{total: string | Decimal}, …>`:
//
//   error TS2322: Type 'Resolver<{ ref: string; total: string | Decimal; }, …>'
//     is not assignable to type 'Resolver<{ ref: string; total: Decimal; }, …>'
//   error TS2345: Argument of type 'TFieldValues' is not assignable …
//
// So the form takes RHF's THREE-generic form —
// `useForm<FormState, unknown, Request>` — only where the schema reaches money.  The condition matters twice: the `FormState` alias is itself
// only emitted where `z.input` diverges, and every other form stays on the
// single generic.
// ---------------------------------------------------------------------------

const system = (totalType: string) => `
system MoneyForm {
  subdomain Ops {
    context Ops has handlers {
      aggregate Invoice has crud {
        ref: string
        total: ${totalType}
      }
      workflow IssueInvoice transactional: default {
        create(ref: string, total: ${totalType}) {
          send CreateInvoice { ref: ref, total: total }
        }
      }
    }
  }
  api OpsApi has routes(of: Ops)
  ui Web has pages(of: [OpsApi]), home {
    page Issue {
      route: "/issue"
      body: WorkflowForm { OpsApi.startIssueInvoice }
    }
  }
  storage primary { type: postgres }
  resource opsState { for: Ops, kind: state, use: primary }
  deployable svc {
    platform: node
    contexts: [Ops]
    dataSources: [opsState]
    serves: OpsApi
    port: 4000
  }
  deployable web {
    platform: web
    targets: svc
    ui: Web { OpsApi: svc }
    port: 3000
    design: shadcn
  }
}
`;

async function build(totalType: string): Promise<Map<string, string>> {
  return generateSystemFiles(withPlurals(system(totalType)));
}

describe("money forms use RHF's three-generic useForm", () => {
  it("emits <FormState, unknown, Request> and imports the alias, on create/update/workflow", async () => {
    const files = await build("money");

    const create = files.get("web/src/pages/invoices/new.tsx")!;
    expect(create).toContain("useForm<CreateInvoiceFormState, unknown, CreateInvoiceRequest>(");
    expect(create).toContain("CreateInvoiceFormState");

    const detail = files.get("web/src/pages/invoices/detail.tsx")!;
    expect(detail).toContain("useForm<UpdateInvoiceFormState, unknown, UpdateInvoiceRequest>(");

    // Workflow requests live in their own module, which emits the alias under the
    // same gate.
    const issue = files.get("web/src/pages/issue.tsx")!;
    expect(issue).toContain("useForm<IssueInvoiceFormState, unknown, IssueInvoiceRequest>(");
    expect(files.get("web/src/api/workflows.ts")).toContain(
      "export type IssueInvoiceFormState = z.input<typeof IssueInvoiceRequest>;",
    );
  });

  it("leaves a form with no parsed field on the single generic", async () => {
    // A `string`'s schema does not transform, so input === output and the extra
    // generics would be noise — and the `FormState` alias isn't emitted for it.
    // (A number or money field holds its typed text, so its schema transforms.)
    const files = await build("string");
    const create = files.get("web/src/pages/invoices/new.tsx")!;
    expect(create).toContain("useForm<CreateInvoiceRequest>(");
    expect(create).not.toContain("FormState");
    expect(files.get("web/src/api/invoice.ts")).not.toContain("CreateInvoiceFormState");
  });
});

// ---------------------------------------------------------------------------
// The form's fields and the schema it resolves against (`Create<Agg>Request`) are
// not the same list: the schema takes every create input, an optional one included.
// The rule: the generic describes what `zodResolver` PARSES, so it must be
// keyed on the schema's field set, never on the subset the form draws.
// ---------------------------------------------------------------------------

describe("the create-form generic follows the SCHEMA's field set, not the rendered one", () => {
  it("an OPTIONAL money field still forces the three-generic form", async () => {
    const files = await build("money?");
    const api = files.get("web/src/api/invoice.ts")!;
    // The alias is emitted — the schema carries the transform either way…
    expect(api).toContain(
      "export type CreateInvoiceFormState = z.input<typeof CreateInvoiceRequest>;",
    );
    // …so the form must name it.
    const page = files.get("web/src/pages/invoices/new.tsx")!;
    expect(page).toContain("useForm<CreateInvoiceFormState, unknown, CreateInvoiceRequest>(");
    expect(page).toContain("CreateInvoiceFormState");
  });

  it("an aggregate with no parsed field is untouched — still the single generic", async () => {
    const files = await build("string");
    const page = files.get("web/src/pages/invoices/new.tsx")!;
    expect(page).toContain("useForm<CreateInvoiceRequest>(");
    expect(page).not.toContain("FormState");
  });
});
