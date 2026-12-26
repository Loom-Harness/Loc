// `CreateForm { of: <Aggregate> }` walker-side auto-dispatch.
//
// Walker introspects an aggregate's IR field list and emits one
// RHF-bound input per non-optional field, dispatching by type
// (string→TextInput, int/decimal→NumberInput, bool→Switch via
// Controller, datetime→TextInput[type=datetime-local], enum→Select,
// `X id`→Select with auto-injected `useXOptions()` picker, value-
// object→nested Fieldset).  Required-field metadata becomes RHF
// rules through Zod (zodResolver(Create<Agg>Request)).
//
// What this test pins:
//   1. The page TSX emits with `useForm` + `zodResolver` + a
//      `useCreate<Agg>()` mutation hook.
//   2. Each non-optional aggregate field surfaces in the form.
//   3. `X id` targets auto-inject `use<TargetPlural>Options()` hooks at
//      page-top.
//   4. The default submit handler matches scaffold parity
//      (`create.mutateAsync` + notify + navigate to `/<plural>/{id}`).
//   5. An explicit `onSubmit: vals => …` lambda overrides the
//      default handler and skips the notifications import.
//   6. `testid:` on the Form sets the per-field testid namespace
//      (so `<slug>-input-<f>` becomes `<testid>-input-<f>`).
//   7. RHF parity with scaffold's New-page output — the field-level
//      TSX comes from the SAME `prepareFormFieldVM` + `renderFormField`
//      preparer, so any future Zod-rules / Controller / register
//      tweak in the scaffold path automatically applies here.

import { describe, expect, it } from "vitest";
import { forReferencePair } from "../../_helpers/api-reads.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles, generateSystemFilesUnchecked } from "../../_helpers/index.js";

const buildAndGenerate = generateSystemFiles;

const baseOrderSystem = (body: string) =>
  bindUiApis(`
  system S {
    subdomain M {
      context C has handlers {
        aggregate Order is optimisticallyConcurrent, has crud {
          customerId: string
          derived display: string = customerId
          quantity:   int
        }
      }
    }
    ui WebApp {
      page CreateOrder {
        route: "/orders/new"
        body:  ${body}
      }
    }
    storage loomDb { type: postgres }
    resource cState { for: C, kind: state, use: loomDb }
    api MApi has routes(of: M)
    deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: MApi
}
    deployable web { platform: web design: mantine, targets: api, ui: WebApp, port: 3001 }
  }

language Domain { term Order { plural: Orders } }
`);

describe("CreateForm { of: <Aggregate> } auto-dispatch", () => {
  it("emits useForm + zodResolver + useCreate<Agg> mutation hook", async () => {
    const files = await buildAndGenerate(
      forReferencePair(baseOrderSystem(`CreateForm { of: Order }`)),
    );
    const tsx = files.get("web/src/pages/create-order.tsx")!;
    expect(tsx).toBeDefined();
    expect(tsx).toMatch(/import \{[^}]*useForm[^}]*\} from "react-hook-form"/);
    expect(tsx).toMatch(/import \{ zodResolver \} from "(\.\.\/)+lib\/zod-resolver"/);
    expect(tsx).toMatch(
      /import \{ CreateOrderRequest, type CreateOrderFormState, useCreateOrder \} from "\.\.\/api\/order"/,
    );
    expect(tsx).toMatch(/const create = useCreateOrder\(\)/);
    // An int field holds its typed text: the form is typed on the schema's input.
    expect(tsx).toMatch(/useForm<CreateOrderFormState, unknown, CreateOrderRequest>/);
    expect(tsx).toMatch(/resolver: zodResolver\(CreateOrderRequest\)/);
  });

  it("emits one input per non-optional aggregate field", async () => {
    const files = await buildAndGenerate(
      forReferencePair(baseOrderSystem(`CreateForm { of: Order }`)),
    );
    const tsx = files.get("web/src/pages/create-order.tsx")!;
    // string → TextInput with register("customerId")
    expect(tsx).toMatch(/<TextInput[^>]*\{\.\.\.register\("customerId"\)\}/);
    // int → a numeric-keyboard text input inside a Controller, holding the
    // typed text the request schema parses
    expect(tsx).toMatch(/<Controller[\s\S]*name="quantity"[\s\S]*inputMode="numeric"/);
  });

  it("renders optional fields in the create form (no edit page could set them later)", async () => {
    const files = await buildAndGenerate(
      forReferencePair(`
      system S {
        subdomain M {
          context C has handlers {
            aggregate Order is optimisticallyConcurrent, has crud {
              customerId: string
              derived display: string = customerId
              note:       string?
            }
          }
        }
        ui WebApp {
          page CreateOrder { route: "/orders/new"  body: CreateForm { of: Order } }
        }
        storage loomDb { type: postgres }
        resource cState { for: C, kind: state, use: loomDb }
        api MApi has routes(of: M)
        deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: MApi
}
        deployable web { platform: web design: mantine, targets: api, ui: WebApp, port: 3001 }
      }
    
language Domain { term Order { plural: Orders } }
`),
    );
    const tsx = files.get("web/src/pages/create-order.tsx")!;
    expect(tsx).toBeDefined();
    expect(tsx).toMatch(/register\("customerId"\)/);
    expect(tsx).toMatch(/register\("note"\)/);
    // An untouched optional input submits null, not "".
    expect(tsx).toMatch(/note: null/);
  });

  it("X id targets auto-inject use<TargetPlural>Options() at page-top", async () => {
    const files = await buildAndGenerate(
      forReferencePair(`
      system S {
        subdomain M {
          context C has handlers {
            aggregate Customer is optimisticallyConcurrent {
              name: string
              derived display: string = name
            }
            aggregate Order is optimisticallyConcurrent, has crud {
              customerId: Customer id
              quantity:   int
            }
          }
        }
        ui WebApp {
          page CreateOrder { route: "/orders/new"  body: CreateForm { of: Order } }
        }
        storage loomDb { type: postgres }
        resource cState { for: C, kind: state, use: loomDb }
        api MApi has routes(of: M)
        deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: MApi
}
        deployable web { platform: web design: mantine, targets: api, ui: WebApp, port: 3001 }
      }
    
language Domain { term Customer { plural: Customers } term Order { plural: Orders } }
`),
    );
    const tsx = files.get("web/src/pages/create-order.tsx")!;
    expect(tsx).toBeDefined();
    expect(tsx).toMatch(/import \{ useCustomerOptions \} from "\.\.\/api\/customer"/);
    expect(tsx).toMatch(/const customers = useCustomerOptions\(\)/);
    // Field is a Select with options from the hook.
    expect(tsx).toMatch(/<Select[\s\S]*data=\{\(customers\.data/);
  });

  it("X id target with COMPOUND display still emits a Select (reads wire `display` field)", async () => {
    // Before PR B: `derived display: string = firstName + " " + lastName`
    // (anything other than a single bare property reference) routed
    // the id field to the text-input fallback — Select picker
    // disabled, label rendered as raw uuid.  The wire response from
    // every backend already carries the computed `display` derived as
    // a JSON field, so the picker can always read `__o.display`
    // regardless of the source-expression shape.
    const files = await buildAndGenerate(
      forReferencePair(`
      system S {
        subdomain M {
          context C has handlers {
            aggregate Customer is optimisticallyConcurrent {
              firstName: string
              lastName: string
              derived display: string = firstName + " " + lastName
            }
            aggregate Order is optimisticallyConcurrent, has crud {
              customerId: Customer id
              quantity:   int
            }
          }
        }
        ui WebApp {
          page CreateOrder { route: "/orders/new"  body: CreateForm { of: Order } }
        }
        storage loomDb { type: postgres }
        resource cState { for: C, kind: state, use: loomDb }
        api MApi has routes(of: M)
        deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: MApi
}
        deployable web { platform: web design: mantine, targets: api, ui: WebApp, port: 3001 }
      }
    
language Domain { term Customer { plural: Customers } term Order { plural: Orders } }
`),
    );
    const tsx = files.get("web/src/pages/create-order.tsx")!;
    expect(tsx).toBeDefined();
    // Hook is still imported and the Select is rendered.
    expect(tsx).toMatch(/import \{ useCustomerOptions \} from "\.\.\/api\/customer"/);
    expect(tsx).toMatch(/<Select[\s\S]*data=\{\(customers\.data/);
    // Label binding reads the canonical wire `display` field — the
    // expression shape is opaque to the client.
    expect(tsx).toMatch(/label:\s*option\.display\b/);
    // No text-input fallback was emitted for the customerId field.
    expect(tsx).not.toMatch(/<TextInput[^>]*customerId/);
  });

  it("default submit handler emits the scaffold's create + notify + navigate flow", async () => {
    const files = await buildAndGenerate(
      forReferencePair(baseOrderSystem(`CreateForm { of: Order }`)),
    );
    const tsx = files.get("web/src/pages/create-order.tsx")!;
    expect(tsx).toMatch(/await create\.mutateAsync\(values\)/);
    expect(tsx).toMatch(/notifications\.show\(\{ color: "green", message: "Order created" \}\)/);
    expect(tsx).toMatch(/navigate\(`\/orders\/\$\{created\.id\}`\)/);
    // Default flow needs the notifications import too.
    expect(tsx).toMatch(/import \{ notifications \} from "@mantine\/notifications"/);
  });

  it("explicit onSubmit: lambda overrides the default flow and skips the notify import", async () => {
    const files = await generateSystemFilesUnchecked(
      baseOrderSystem(`CreateForm { of: Order, onSubmit: v => create.mutateAsync(v) }`),
      "`create` is the emitted form hook's name, not a name the model declares, so the " +
        "model is refused (`loom.unresolved-type`); the subject is the override's emission",
    );
    const tsx = files.get("web/src/pages/create-order.tsx")!;
    expect(tsx).toBeDefined();
    expect(tsx).toMatch(/handleSubmit\(async \(values\) => create\.mutateAsync\(values\)\)/);
    expect(tsx).not.toMatch(/notifications\.show/);
    expect(tsx).not.toMatch(/import \{ notifications \}/);
  });

  it("testid: on the Form replaces the auto-derived per-field testid namespace", async () => {
    const files = await buildAndGenerate(
      forReferencePair(baseOrderSystem(`CreateForm { of: Order, testid: "place-order" }`)),
    );
    const tsx = files.get("web/src/pages/create-order.tsx")!;
    expect(tsx).toBeDefined();
    expect(tsx).toMatch(/data-testid="place-order-input-customerId"/);
    expect(tsx).toMatch(/data-testid="place-order-input-quantity"/);
    expect(tsx).toMatch(/data-testid="place-order-submit"/);
  });

  it("missing 'of:' or unknown aggregate emits a visible TSX comment placeholder", async () => {
    const files = await buildAndGenerate(
      forReferencePair(`
      system S {
        subdomain M { context C has handlers { } }
        ui WebApp {
          page Broken { route: "/x"  body: CreateForm {} }
        }
        api MApi has routes(of: M)
        deployable api { platform: node, contexts: [C], port: 3000, serves: MApi
}
        deployable web { platform: web design: mantine, targets: api, ui: WebApp, port: 3001 }
      }
    `),
    );
    const tsx = files.get("web/src/pages/broken.tsx")!;
    expect(tsx).toBeDefined();
    expect(tsx).toMatch(
      /\{\/\* loom:unrendered \[loom\.page-primitive-arg-missing\] CreateForm\(of: …\): missing 'of:' aggregate ref \*\/\}/,
    );
  });
});

describe("CreateForm renders the create-input contract, not raw fields (S1b)", () => {
  it("a stamp-target field never surfaces as a client input (form, defaults, page object)", async () => {
    const files = await buildAndGenerate(
      forReferencePair(`
      system S {
        user { id: guid  role: string }
        auth { provider: keycloak  enforcement: opt }
        subdomain M {
          context C has handlers {
            aggregate Order is optimisticallyConcurrent, has crud {
              customerId: string
              createdByRole: string
              stamp onCreate { createdByRole := currentUser.role }
            }
          }
        }
        ui WebApp {
          page CreateOrder {
            route: "/orders/new"
            body:  CreateForm { of: Order }
          }
        }
        storage loomDb { type: postgres }
        resource cState { for: C, kind: state, use: loomDb }
        api MApi has routes(of: M)
        deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, auth: required, serves: MApi
}
        deployable web { platform: web design: mantine, targets: api, ui: WebApp, port: 3001 }
      }
    
language Domain { term Order { plural: Orders } }
`),
    );
    const tsx = files.get("web/src/pages/create-order.tsx")!;
    expect(tsx).toBeDefined();
    // The client-suppliable field renders; the server-stamped one does not —
    // it isn't in Create<Agg>Request (promoteStampTargets → managed →
    // forCreateInput), so an input/defaultValue for it would not typecheck.
    expect(tsx).toMatch(/data-testid="orders-new-input-customerId"/);
    expect(tsx).not.toMatch(/createdByRole/);
    // Managed fields stay readable — the api module keeps it in the RESPONSE
    // schema while dropping it from the create request.
    const api = files.get("web/src/api/order.ts")!;
    expect(api).toBeDefined();
    const createSchema = api.slice(0, api.indexOf("OrderResponse"));
    expect(createSchema).not.toMatch(/createdByRole/);
    expect(api).toMatch(/createdByRole/);
  });

  it("seeds defaultValues from declared field defaults (client-evaluable subset)", async () => {
    const files = await buildAndGenerate(
      forReferencePair(`
      system S {
        subdomain M {
          context C has handlers {
            enum Priority { High Low }
            aggregate Order is optimisticallyConcurrent, has crud {
              customerId: string
              derived display: string = customerId
              quantity:   int      = 3
              label:      string   = "draft"
              active:     bool     = true
              priority:   Priority = High
            }
          }
        }
        ui WebApp {
          page CreateOrder { route: "/orders/new" body: CreateForm { of: Order } }
        }
        storage loomDb { type: postgres }
        resource cState { for: C, kind: state, use: loomDb }
        api MApi has routes(of: M)
        deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: MApi
}
        deployable web { platform: web design: mantine, targets: api, ui: WebApp, port: 3001 }
      }
    
language Domain { term Order { plural: Orders } }
`),
    );
    const tsx = files.get("web/src/pages/create-order.tsx")!;
    expect(tsx).toBeDefined();
    const defaults = tsx.match(/defaultValues:\s*(\{[^}]*\})/)?.[1] ?? "";
    // Declared defaults seed the form instead of the type-zero placeholder.
    expect(defaults).toMatch(/quantity:\s*3\b/);
    expect(defaults).toMatch(/label:\s*"draft"/);
    expect(defaults).toMatch(/active:\s*true\b/);
    // An enum-member default renders as its wire (member-name) string.
    expect(defaults).toMatch(/priority:\s*"High"/);
    // A field with no declared default keeps its type-zero seed.
    expect(defaults).toMatch(/customerId:\s*""/);
  });
});

describe("CreateForm { of: <Aggregate> } on shadcn — scalar array", () => {
  // String tier: the control an array input's <Controller> names has to be the
  // one shadcn's `form` object carries (the react build of
  // `subform-showcase.ddd` is the compile proof).
  it("names `form.control` on an array input's <Controller>", async () => {
    const files = await buildAndGenerate(
      forReferencePair(`
      system S {
        subdomain M {
          context C has handlers {
            aggregate Order is optimisticallyConcurrent, has crud {
              customerId: string
              derived display: string = customerId
              tags:       string[]
            }
          }
        }
        ui WebApp {
          page CreateOrder { route: "/orders/new"  body: CreateForm { of: Order } }
        }
        storage loomDb { type: postgres }
        resource cState { for: C, kind: state, use: loomDb }
        api MApi has routes(of: M)
        deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: MApi
}
        deployable web { platform: web design: shadcn, targets: api, ui: WebApp, port: 3001 }
      }
    
language Domain { term Order { plural: Orders } }
`),
    );
    const tsx = files.get("web/src/pages/create-order.tsx")!;
    expect(tsx).toMatch(/<Controller control=\{form\.control\} name="tags"/);
  });
});
