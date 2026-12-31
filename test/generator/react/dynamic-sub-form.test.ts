// Dynamic sub-form rows — a `CreateForm` whose aggregate has an `X[]` field of a
// value-object (e.g. `items: LineItem[]`) renders a repeatable row group via RHF
// `useFieldArray`.  Shared VM (`prepareFormFieldVM` → `rowFields`) + the pack's
// `field-input-array` template.
//
// The hoist appears in EVERY form template that owns a `useForm(...)` for an
// aggregate with an object array: the create form (`form-of-decls`), the
// operation dialog (`form-op-module`), and the workflow form
// (`form-runs-decls`).  Row markup without the matching hoist reads an undefined
// `moreFields`, so the op-form leg has its own case.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SRC = `
system Shop {
  api ShopApi has routes(of: Catalog)
  subdomain Catalog {
    context Cat has handlers {
      valueObject LineItem { sku: string  qty: int }
      aggregate Order is optimisticallyConcurrent, has crud {
        customer: string
        items: LineItem[]
      }
    }
  }
  storage db { type: postgres }
  resource catState { for: Cat, kind: state, use: db }
  ui WebApp {
    page NewOrder {
      route: "/new"
      body: Stack { Heading { "New order", level: 1 }, CreateForm { ShopApi.createOrder } }
    }
  }
  deployable api { platform: node contexts: [Cat] resources: [catState] serves: ShopApi port: 3000 }
  deployable web { platform: web targets: api ui: WebApp { ShopApi: api } port: 3005 design: shadcn }
}
`;

async function pageTsx(): Promise<string> {
  const files = await generateSystemFiles(withPlurals(SRC));
  return files.get("web/src/pages/new-order.tsx")!;
}

describe("react dynamic sub-form rows — create form", () => {
  it("hoists a useFieldArray for the object array + imports it", async () => {
    const tsx = await pageTsx();
    expect(tsx).toMatch(/import \{[^}]*\buseFieldArray\b[^}]*\} from "react-hook-form"/);
    expect(tsx).toContain(
      'const { fields: itemsFields, append: appendItems, remove: removeItems } = useFieldArray({ control: form.control, name: "items" });',
    );
  });

  it("renders repeatable rows with indexed-path registers", async () => {
    const tsx = await pageTsx();
    expect(tsx).toContain("itemsFields.map((field, index) => (");
    // Each sub-field is the pack's own single-field input (the one a top-level
    // field of that type gets), bound at the runtime-indexed path with a
    // row-indexed test id.  The numeric one is a `Controller`/`FormField` at
    // the indexed name, never a bare `register`.
    expect(tsx).toContain("name={`items.${index}.qty`}");
    expect(tsx).toContain("orders-new-input-items-${index}-sku");
    expect(tsx).toContain("orders-new-input-items-${index}-qty");
    expect(tsx).not.toContain("register(`items.${index}.qty`");
    // Add / remove controls.
    expect(tsx).toContain("onClick={() => removeItems(index)}");
    expect(tsx).toContain('onClick={() => appendItems({ sku: "", qty: 0 })}');
    // The add control names the ELEMENT.
    expect(tsx).toContain(`{t("chrome.addItem.LineItem", "Add Line Item")}`);
    expect(tsx).not.toContain("(arrays not yet supported in forms)");
  });

  it("leaves a scalar-only create form without field-array wiring", async () => {
    // A form with no object array must not gain a useFieldArray hoist.
    const scalar = `
system S {
  api A has routes(of: Sub)
  subdomain Sub { context C has handlers {
    aggregate Widget is optimisticallyConcurrent, has crud { name: string  size: int }
  } }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  ui W {    page NewWidget { route: "/new"  body: Stack { Heading { "New", level: 1 }, CreateForm { A.createWidget } } }
  }
  deployable api { platform: node contexts: [C] resources: [st] serves: A port: 3000 }
  deployable web { platform: web targets: api ui: W { A: api } port: 3005 design: shadcn }
}`;
    const files = await generateSystemFiles(withPlurals(scalar));
    const tsx = files.get("web/src/pages/new-widget.tsx")!;
    expect(tsx).not.toContain("useFieldArray");
  });
});

describe("react dynamic sub-form rows — operation form", () => {
  // An `OperationForm` whose op takes an `X[]` value-object param renders the row
  // markup (`moreFields.map`) and hoists the `useFieldArray` it reads.
  const OP_SRC = `
system Shop {
  api ShopApi has routes(of: Catalog)
  subdomain Catalog {
    context Cat has handlers {
      valueObject LineItem { sku: string  qty: int }
      aggregate Order is optimisticallyConcurrent {
        customer: string
        items: LineItem[]
        operation addItems(more: LineItem[]) { }
      }
    }
  }
  storage db { type: postgres }
  resource catState { for: Cat, kind: state, use: db }
  ui WebApp {
    page OrderDetail(id: Order id) {
      route: "/orders/:id"
      body: QueryView {
        of: ShopApi.getOrderById(id: id), single: true,
        loading: Text { "…" }, error: Text { "err" }, empty: Text { "none" },
        data: o => Stack { Heading { o.customer, level: 1 }, OperationForm { ShopApi.addItems(id: id) } }
      }
    }
  }
  deployable api { platform: node contexts: [Cat] resources: [catState] serves: ShopApi port: 3000 }
  deployable web { platform: web design: shadcn targets: api ui: WebApp { ShopApi: api } port: 3005 }
}
`;

  it("hoists useFieldArray for an array-of-VO op parameter", async () => {
    const files = await generateSystemFiles(withPlurals(OP_SRC));
    const tsx = files.get("web/src/pages/order-detail.tsx")!;
    expect(tsx).toContain(
      'const { fields: moreFields, append: appendMore, remove: removeMore } = useFieldArray({ control: form.control, name: "more" });',
    );
    expect(tsx).toContain("moreFields.map((field, index) => (");
    expect(tsx).toContain("name={`more.${index}.qty`}");
    expect(tsx).not.toContain("register(`more.${index}.qty`");
  });
});
