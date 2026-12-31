// ---------------------------------------------------------------------------
// `Modal { OperationForm { <row>.<op> }, trigger: … }` inside a `For`.
//
// The shape is ordinary DDD: a board page lists orders and wants a confirm
// dialog per row.
//
//   QueryView { of: SalesApi.listOrder(), data: rows =>
//     For { each: rows, o => Modal { OperationForm { o.confirm }, trigger: … } } }
//
// It cannot be rendered, and the reason is architectural: an `OperationForm`
// records an OperationFormState the PAGE SHELL turns into a mutation hook
// declared at function top (`const confirm = useConfirmOrder(<id>)`).  A `For`
// item binding only exists inside the iteration callback, and React forbids a
// hook inside `.map`.  So the honest answer is a REFUSAL.
//
// Two gates here, and they fail for different reasons:
//
//   1. the refusal PROPAGATES — the modal emits no dialog for a form that
//      declined.  `<ConfirmOrderDialog>` is declared by the shell ONLY from a
//      recorded OperationFormState, so a modal that ignored its child's refusal
//      would render a component that does not exist;
//   2. the refusal SAYS WHY — the op-form emitter recognises a row binding as a
//      row binding rather than reporting a resolvable name as unresolvable,
//      which it can only do because `For` opens a row scope (`extendRowScope`,
//      the same one `Table`/`DataGrid` cells use).
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles, generateSystemFilesUnchecked } from "../../_helpers/index.js";

const ROW_MODAL_SYSTEM = bindUiApis(`
  system Boards {
    subdomain Sales {
      context Sales has handlers {
        aggregate Order has crud {
          code: string
          confirmed: bool
          function isMutable(): bool = confirmed == false
          operation confirm(note: string) {
            precondition isMutable()
            confirmed := true
          }
          derived display: string = code
        }
      }
    }
    api SalesApi has routes(of: Sales)
    ui Web {
      framework: react
      page Board {
        route: "/board"
        body: QueryView {
          of: SalesApi.listOrder(),
          data: rows => For {
            each: rows,
            o => Modal {
              title: "Confirm order",
              trigger: Button { "Confirm" },
              OperationForm { o.confirm }
            }
          }
        }
      }
    }
    storage primary { type: postgres }
    resource salesState { for: Sales, kind: state, use: primary }
    deployable api {
      platform: node, contexts: [Sales], resources: [salesState],
      serves: SalesApi, port: 4400
    }
    deployable web { platform: web design: shadcn, targets: api, ui: Web }
  }
`);

/** Concatenate every generated file so the assertions stay path-agnostic. */
function allFiles(files: Map<string, string>): string {
  let all = "";
  for (const content of files.values()) all += `\n${content}`;
  return all;
}

const REFUSED =
  "a live ui with an incomplete page is refused; what the walker writes in its place is the subject";

describe("Modal { OperationForm { <row>.<op> } } inside a For — refuses", () => {
  it("react: emits no dialog for a form that declined", async () => {
    const out = allFiles(await generateSystemFilesUnchecked(ROW_MODAL_SYSTEM, REFUSED));
    // Never declared, so rendering it is a compile error the gates downstream
    // of codegen report only after the page has been written as if it worked.
    expect(out).not.toContain("ConfirmOrderDialog");
    // …and the page says so where the dialog would have been.
    expect(out).toContain("codegen:unrendered");
  });

  it("react: names the row binding rather than calling it unresolvable", async () => {
    const out = allFiles(await generateSystemFilesUnchecked(ROW_MODAL_SYSTEM, REFUSED));
    expect(out).toContain("'o' binds a ROW of Order");
    expect(out).not.toContain("'o' is not an in-scope aggregate instance");
  });
});

describe("the sibling shape that MUST keep working — a single-record data binding", () => {
  // `OperationForm { p.<op> }` inside a `single: true` QueryView is the
  // scaffold's own Detail-page modal.  A fix that refused every non-param
  // instance would take this with it, which is what separates "propagate the
  // child's refusal" from "refuse harder".
  const detailModalSystem = `
    system Details {
      subdomain Sales {
        context Sales has handlers {
          aggregate Order is optimisticallyConcurrent, has crud {
            code: string
            confirmed: bool
            operation confirm(note: string) { confirmed := true }
            derived display: string = code
          }
        }
      }
      api SalesApi has routes(of: Sales)
      ui Web {
        page Detail(id: Order id) {
          route: "/orders/:id"
          body: QueryView {
            of: SalesApi.getOrderById(id: id),
            single: true,
            data: p => Modal {
              title: "Confirm order",
              trigger: Button { "Confirm" },
              OperationForm { p.confirm }
            }
          }
        }
      }
      storage primary { type: postgres }
      resource salesState { for: Sales, kind: state, use: primary }
      deployable api {
        platform: node, contexts: [Sales], resources: [salesState],
        serves: SalesApi, port: 4401
      }
      deployable web { platform: web design: shadcn, targets: api, ui: Web { SalesApi: api } }
    }
  `;

  it("react renders the dialog + the op-form module for a detail-page modal", async () => {
    const out = allFiles(await generateSystemFiles(detailModalSystem));
    expect(out).toContain(
      '<ConfirmOrderDialog mutation={ confirmWrite } id={ order.data?.id ?? "" } />',
    );
    expect(out).toContain("useConfirmOrder");
    expect(out).not.toContain("codegen:unrendered");
  });
});
