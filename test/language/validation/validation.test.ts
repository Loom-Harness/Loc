import { describe, expect, it } from "vitest";
import { isAdvisoryCode } from "../../../src/diagnostics/advisory.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { parseString } from "../../_helpers/index.js";

const parse = (source: string) => parseString(source);

describe("validation", () => {
  it("flags non-bool invariants", async () => {
    const { errors } = await parse(`
      context T {
        valueObject V {
          n: int
          invariant n + 1
        }
      }
    `);
    expect(errors.some((e) => /invariant/i.test(e) && /bool/i.test(e))).toBe(true);
  });

  it("flags wrong-arity intrinsic matcher calls", async () => {
    // The compiler knows the test-matcher surface, so it enforces arity:
    // `toHaveText` takes exactly one argument.
    const { errors } = await parse(`
      context T {
        aggregate A {
          name: string
          derived bad: bool = name.toHaveText("a", "b")
        }
      }
    
language Domain { term A { plural: As } }
`);
    expect(errors.some((e) => /matcher/i.test(e) && /argument/i.test(e))).toBe(true);
  });

  it("flags a bare-boolean 'expect' with no matcher", async () => {
    // Assertions are method-based: `expect` must carry a matcher.  The bare
    // `expect <bool>` form is rejected (use `expect(x).toBe(y)`).
    const { errors } = await parse(`
      context T {
        aggregate A {
          name: string
          derived display: string = name
          test "name is set" {
            let a = A.create(name: "y")
            expect a.name == "y"
          }
        }
      }
    
language Domain { term A { plural: As } }
`);
    expect(errors.some((e) => /expect/i.test(e) && /matcher/i.test(e))).toBe(true);
  });

  it("flags 'toThrow(<status>)' used outside a 'test e2e' block", async () => {
    // The status argument pins a live HTTP rejection, so it is only valid in an
    // e2e block; an in-process unit test must use a bare `toThrow()`.
    const { errors } = await parse(`
      context T {
        aggregate A {
          name: string
          derived display: string = name
          operation rename(n: string) { name := n }
          test "rename to empty is rejected" {
            let a = A.create(name: "y")
            expect(a.rename("")).toThrow(400)
          }
        }
      }
    
language Domain { term A { plural: As } }
`);
    expect(errors.some((e) => /toThrow/.test(e) && /e2e/i.test(e))).toBe(true);
  });

  it("flags a non-integer-literal 'toThrow' status argument", async () => {
    const { errors } = await parse(`
      system S {
        subdomain M {
          context C has handlers {
            aggregate Account is optimisticallyConcurrent {
              balance: int
              invariant balance >= 0
              derived display: string = "acct"
            }
          }
        }
        deployable api { platform: node, contexts: [C], port: 3000   serves: none
}
        test e2e "negative balance is rejected" against api {
          expect(api.accounts.create({ balance: -1 })).toThrow("400")
        }
      }
    
language Domain { term Account { plural: Accounts } }
`);
    expect(errors.some((e) => /toThrow/.test(e) && /integer/i.test(e))).toBe(true);
  });

  it("flags non-bool preconditions", async () => {
    const { errors } = await parse(`
      context T {
        aggregate A {
          x: int
          operation tweak(y: int) {
            precondition x + y
          }
        }
      }
    
language Domain { term A { plural: As } }
`);
    expect(errors.some((e) => /precondition/i.test(e) && /bool/i.test(e))).toBe(true);
  });

  it("flags emit field shape mismatch", async () => {
    const { errors } = await parse(`
      context T {
        event Done { who: string }
        aggregate A {
          name: string
          operation finish() {
            emit Done { who: 42 }
          }
        }
      }
    
language Domain { term A { plural: As } }
`);
    expect(errors.some((e) => /Done/.test(e) || /string/.test(e))).toBe(true);
  });

  it("rejects assignment to a derived property", async () => {
    const { errors } = await parse(`
      context T {
        aggregate A {
          x: int
          derived doubled: int = x * 2
          operation tweak() {
            doubled := 0
          }
        }
      }
    
language Domain { term A { plural: As } }
`);
    expect(errors.some((e) => /derived/i.test(e))).toBe(true);
  });

  it("accepts a well-typed aggregate", async () => {
    const { errors } = await parse(`
      context T {
        aggregate A {
          x: int
          invariant x >= 0
          operation bump() {
            precondition x >= 0
            x := x + 1
          }
        }
      }
    
language Domain { term A { plural: As } }
`);
    expect(errors).toEqual([]);
  });

  it("accepts a single string `display` field on an aggregate", async () => {
    const { errors } = await parse(`
      context T {
        aggregate Product {
          sku: string
          derived display: string = sku
          desc: string
        }
      }
    
language Domain { term Product { plural: Products } }
`);
    expect(errors).toEqual([]);
  });

  it("rejects multiple `derived display` fields on an aggregate", async () => {
    const { errors } = await parse(`
      context T {
        aggregate Product {
          sku: string
          derived display: string = sku
          name: string
          derived display: string = name
        }
      }
    
language Domain { term Product { plural: Products } }
`);
    expect(errors.some((e) => /multiple 'derived display' fields/i.test(e))).toBe(true);
  });

  it("rejects `derived display` with a non-string return type", async () => {
    const { errors } = await parse(`
      context T {
        aggregate Product {
          qty: int
          derived display: int = qty
        }
      }
    
language Domain { term Product { plural: Products } }
`);
    expect(errors.some((e) => /must have type 'string'/i.test(e))).toBe(true);
  });

  it("rejects a react deployable without 'targets:'", async () => {
    const { errors } = await parse(`
      system S {
        subdomain M { context T has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
        deployable api { platform: node, contexts: [T], port: 3000   serves: none
}
        deployable web { platform: web design: mantine, port: 3001 }
      }
    
language Domain { term A { plural: As } }
`);
    expect(errors.some((e) => /targets/i.test(e))).toBe(true);
  });

  it("rejects 'targets:' on a non-react deployable", async () => {
    const { errors } = await parse(`
      system S {
        subdomain M { context T has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
        deployable api { platform: node, contexts: [T], port: 3000   serves: none
}
        deployable other { platform: node, contexts: [T], targets: api, port: 3010   serves: none
}
      }
    
language Domain { term A { plural: As } }
`);
    expect(errors.some((e) => /targets/i.test(e))).toBe(true);
  });

  it("rejects a react deployable targeting another react deployable", async () => {
    const { errors } = await parse(`
      system S {
        subdomain M { context T has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
        deployable api { platform: node, contexts: [T], port: 3000   serves: none
}
        deployable webA { platform: web design: mantine, targets: api, port: 3001 }
        deployable webB { platform: web design: mantine, targets: webA, port: 3002 }
      }
    
language Domain { term A { plural: As } }
`);
    expect(errors.some((e) => /frontend/i.test(e) && /target/i.test(e))).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // Page metamodel validator obligations.
  // ---------------------------------------------------------------------------

  describe("a record type is not callable", () => {
    it('rejects a value-object call (Cost(10, "USD"))', async () => {
      const { errors } = await parse(`
        context Sales {
          valueObject Cost { amount: decimal  currency: string }
          aggregate Order {
            derived total: Cost = Cost(0.0, "USD")
          }
        }
      
language Domain { term Order { plural: Orders } }
`);
      expect(errors.some((e) => /'Cost' is not callable/.test(e))).toBe(true);
    });

    it("rejects an entity-part call (LineItem(...))", async () => {
      const { errors } = await parse(`
        context Sales {
          aggregate Order {
            entity LineItem { qty: int }
            contains lines: LineItem[]
            operation addLine(qty: int) {
              lines += LineItem(qty)
            }
          }
        }
      
language Domain { term Order { plural: Orders } term LineItem { plural: LineItems } }
`);
      expect(errors.some((e) => /'LineItem' is not callable/.test(e))).toBe(true);
    });

    it("accepts the BuilderCall form", async () => {
      const { errors } = await parse(`
        context Sales {
          valueObject Cost { amount: decimal  currency: string }
          aggregate Order {
            derived total: Cost = Cost { amount: 0.0, currency: "USD" }
          }
        }
      
language Domain { term Order { plural: Orders } }
`);
      expect(errors.some((e) => /v2 syntax/.test(e))).toBe(false);
    });
  });

  describe("v2 BuilderCall — unknown type names", () => {
    it("rejects a typo on a VO name", async () => {
      const { errors } = await parse(`
        context Sales {
          valueObject Cost { amount: decimal  currency: string }
          aggregate Order {
            derived total: Cost = Mony { amount: 0.0, currency: "USD" }
          }
        }
      
language Domain { term Order { plural: Orders } }
`);
      expect(errors.some((e) => /Unknown builder type 'Mony'/.test(e))).toBe(true);
    });

    it("special-cases the `Aggregate { }` literal — points at `.create({ … })`", async () => {
      // An aggregate root is constructed through its `create({ … })` factory,
      // not the value-object `{ }` builder literal.  Reaching for `Task { … }`
      // must NOT surface the generic "unknown builder type" hint (which talks
      // about walker primitives and misroutes the fix) — it names the remedy.
      const { errors } = await parse(`
        system S {
          subdomain M {
            context C has handlers {
              aggregate Task is optimisticallyConcurrent, has crud {
                title: string
                test "bare literal" {
                  let t = Task { title: "x" }
                  expect(t.title).toBe("x")
                }
              }
            }
          }
        }
      
language Domain { term Task { plural: Tasks } }
`);
      // The targeted diagnostic fires…
      expect(
        errors.some((e) => /'Task' is an aggregate — construct it with 'Task\.create\(/.test(e)),
      ).toBe(true);
      // …and the generic builder-type error does NOT (it would misdirect).
      expect(errors.some((e) => /Unknown builder type 'Task'/.test(e))).toBe(false);
    });

    it("rejects a typo on a walker primitive name", async () => {
      const { errors } = await parse(`
        system S {
          ui WebApp {
            page P {
              route: "/p"
              body: Stak { Heading { "hi" } }
            }
          }
        }
      `);
      expect(errors.some((e) => /Unknown builder type 'Stak'/.test(e))).toBe(true);
    });

    it("rejects the retired polymorphic `Form` (split into the named-leaf forms)", async () => {
      // The polymorphic `Form { creates: | runs: | of: | <inst>.<op> }`
      // dispatcher was replaced by the four named-leaf primitives
      // (CreateForm / OperationForm / WorkflowForm / DestroyForm).  Plain
      // `Form` must stay rejected so the old spelling can't silently
      // resurface, and the diagnostic hint must not advertise it as a
      // valid primitive.
      const { errors } = await parse(`
        system S {
          subdomain M { context C has handlers { aggregate Order is optimisticallyConcurrent { status: string } } }
          ui WebApp { page P { route: "/p"  body: Form { of: Order } } }
        }
      
language Domain { term Order { plural: Orders } }
`);
      expect(errors.some((e) => /Unknown builder type 'Form'/.test(e))).toBe(true);
      // The hint suggests a real primitive, never the retired `Form`.
      expect(errors.some((e) => /e\.g\., Stack, Form, Card/.test(e))).toBe(false);
    });

    it("rejects the removed `scaffold*` body sentinels (no longer admissible)", async () => {
      // The hand-written `scaffold*` page-body primitives (and their IR
      // phase ⑤c expander) were removed — the only scaffold surface is now
      // the `has scaffold(...)` page macro, which emits full unfoldable
      // trees.  A bare `scaffoldList { of: X }` in a page body must fail
      // validation as an unknown builder type.
      const { errors } = await parse(`
        system S {
          subdomain M { context C has handlers { aggregate Order is optimisticallyConcurrent { name: string } } }
          ui WebApp { page P { route: "/p"  body: scaffoldList { of: Order } } }
        }
      
language Domain { term Order { plural: Orders } }
`);
      expect(errors.some((e) => /Unknown builder type 'scaffoldList'/.test(e))).toBe(true);
    });

    it("accepts a known walker primitive", async () => {
      const { errors } = await parse(`
        system S {
          ui WebApp {
            page P { route: "/p"  body: Stack { Heading { "hi" } } }
          }
        }
      `);
      expect(errors.some((e) => /Unknown builder type/.test(e))).toBe(false);
    });

    it("accepts a user-defined component", async () => {
      const { errors } = await parse(`
        system S {
          ui WebApp {
            component PageBox(title: string) { body: Card { title } }
            page P { route: "/p"  body: PageBox { "hi" } }
          }
        }
      `);
      expect(errors.some((e) => /Unknown builder type/.test(e))).toBe(false);
    });

    it("accepts a root-level (model-scope) value object constructed by name", async () => {
      // A `valueobject` declared at file scope — outside any context — is
      // an ambient shared-kernel type.  Constructing it by bare name from a
      // context in the SAME document must resolve: the enclosing context's
      // VOs were already accepted, this covers the file-level ones (gap
      // fix — previously rejected as an unknown builder type).
      const { errors } = await parse(`
        valueObject Weight { grams: decimal  invariant grams >= 0 }
        context C {
          aggregate Parcel {
            w: Weight
            derived display: string = "p"
            operation reweigh(extra: decimal) {
              w := Weight { grams: w.grams + extra }
            }
          }
        }
      `);
      expect(errors.some((e) => /Unknown builder type/.test(e))).toBe(false);
    });

    it("accepts a record payload constructed by name in a `return` (exception-less)", async () => {
      // A record payload (`error`/`payload`/…) is a structural record, so it's
      // constructible with the builder-call form — the producer-side surface
      // for exception-less returns (exception-less.md).  `NotFound { … }` must
      // resolve where it previously failed as an unknown builder type.
      const { errors } = await parse(`
        context Shop {
          error NotFound { resource: string }
          aggregate Order {
            code: string
            operation lookup(): string or NotFound {
              fail NotFound { resource: code }
            }
          }
        }
      
language Domain { term Order { plural: Orders } }
`);
      expect(errors.some((e) => /Unknown builder type/.test(e))).toBe(false);
    });

    it("rejects a typo on a payload name", async () => {
      const { errors } = await parse(`
        context Shop {
          error NotFound { resource: string }
          aggregate Order {
            code: string
            operation lookup(): string or NotFound {
              return NotFund { resource: code }
            }
          }
        }
      
language Domain { term Order { plural: Orders } }
`);
      expect(errors.some((e) => /Unknown builder type 'NotFund'/.test(e))).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // Page metamodel validator obligations.
  // ---------------------------------------------------------------------------
  describe("page metamodel", () => {
    it("rejects duplicate ui block names within a system", async () => {
      const { errors } = await parse(`
        system S {
          ui WebApp { }
          ui WebApp { }
        }
      `);
      expect(errors.some((e) => /Duplicate ui block 'WebApp'/.test(e))).toBe(true);
    });

    it("rejects 'ui:' on a 'platform: node' deployable", async () => {
      const { errors } = await parse(`
        system S {
          subdomain M { context T has handlers { } }
          ui WebApp { }
          deployable api { platform: node, contexts: [T], ui: WebApp, port: 3000   serves: none
}
        }
      `);
      expect(errors.some((e) => /binding is only valid on platforms that mount a UI/.test(e))).toBe(
        true,
      );
    });

    it("accepts 'ui:' on a 'platform: dotnet' deployable (fullstack mode)", async () => {
      // dotnet flipped from backend-only to dual-mode.  A
      // dotnet deployable that declares `ui:` becomes a fullstack
      // service that hosts an embedded React SPA from wwwroot/.
      // Backend-only dotnet (no `ui:`) keeps working unchanged.
      const { errors } = await parse(`
        system S {
          subdomain M { context T has handlers { } }
          ui WebApp { }
          deployable api { platform: dotnet design: mantine, contexts: [T], ui: WebApp, port: 8080   serves: none
}
        }
      `);
      expect(errors).toEqual([]);
    });

    it("rejects a 'platform: web' deployable without a 'ui:' binding", async () => {
      const { errors } = await parse(`
        system S {
          subdomain M { context T has handlers { } }
          deployable api { platform: node, contexts: [T], port: 3000   serves: none
}
          deployable web { platform: web design: mantine, targets: api, port: 3001 }
        }
      `);
      expect(errors.some((e) => /Web deployable 'web' must declare a 'ui:'/.test(e))).toBe(true);
    });

    it("accepts a 'platform: web' deployable with a 'ui:' binding", async () => {
      const { errors } = await parse(`
        system S {
          subdomain M { context T has handlers { } }
          ui WebApp { }
          deployable api { platform: node, contexts: [T], port: 3000   serves: none
}
          deployable web { platform: web design: mantine, targets: api, ui: WebApp, port: 3001 }
        }
      `);
      expect(errors).toEqual([]);
    });

    it("accepts a 'platform: web' deployable with a 'ui:' binding", async () => {
      const { errors } = await parse(`
        system S {
          subdomain M { context T has handlers { } }
          ui WebApp { }
          deployable api { platform: node, contexts: [T], port: 3000   serves: none
}
          deployable web { platform: web design: mantine, targets: api, ui: WebApp, port: 3001 }
        }
      `);
      expect(errors).toEqual([]);
    });

    it("rejects an unknown framework value on the ui declaration", async () => {
      // Framework now lives on the `ui` declaration (the deployable's
      // colon-less block-binding form was removed).  The grammar's
      // Framework enum rejects an unsupported value as a parse error.
      const { errors } = await parse(`
        system S {
          subdomain M { context T has handlers { } }
          ui WebApp { framework: blazor-wasm }
          deployable api { platform: node, contexts: [T], serves: none port: 3000 }
          deployable web {
            platform: web
            design: mantine
            targets: api
            ui: WebApp
            port: 3001
          }
        }
      `);
      expect(errors.length).toBeGreaterThan(0);
    });

    it("rejects a scaffold target that is not a declared module", async () => {
      const { errors } = await parse(`
        system S {
          subdomain M { context T has handlers { } }
          ui WebApp has scaffold(subdomains: [NotAModule]) {
          }
        }
      `);
      // Phase 4: error originates from the macro expander, which
      // uses the registered macro's arg kind ('Subdomain') in the message.
      expect(errors.some((e) => /unknown Subdomain 'NotAModule'/.test(e))).toBe(true);
    });

    it("rejects a scaffold target of the wrong kind (aggregate listed as module)", async () => {
      const { errors } = await parse(`
        system S {
          subdomain Sales {
            context Orders {
              aggregate Order is optimisticallyConcurrent { x: int }
            }
          }
          ui WebApp has scaffold(subdomains: [Order]) {
          }
        }
      
language Domain { term Order { plural: Orders } }
`);
      // Order is an Aggregate, not a Subdomain — the lookup against
      // the Subdomain inventory misses, surfacing as 'unknown Subdomain'.
      expect(errors.some((e) => /unknown Subdomain 'Order'/.test(e))).toBe(true);
    });

    it("silently dedupes the same target listed twice within one scaffold call", async () => {
      // The legacy directive raised an error here.  The macro
      // version treats duplicate ref-list elements as benign:
      // the second occurrence emits pages with names that already
      // exist, which the expander's override-by-name rule drops
      // silently.  Outcome is the same number of pages either way.
      const { errors, model } = await parse(`
        system S {
          subdomain Sales { context Orders { aggregate Order is optimisticallyConcurrent { x: int } } }
          ui WebApp has scaffold(aggregates: [Order, Order]) {
          }
        }
      
language Domain { term Order { plural: Orders } }
`);
      expect(errors).toEqual([]);
      // Sanity check: one List page (deduped), not two.
      const { isArea, isPage, isSystem, isUi } = await import(
        "../../../src/language/generated/ast.js"
      );
      type Page = import("../../../src/language/generated/ast.js").Page;
      type Node = import("langium").AstNode;
      const sys = (model.members ?? []).find(isSystem);
      const ui = (sys?.members ?? []).find(isUi);
      // Pages nest in the scaffold's per-aggregate `area`, so collect recursively.
      const collectPages = (members: readonly Node[]): Page[] =>
        (members ?? []).flatMap((m) =>
          isPage(m) ? [m] : isArea(m) ? collectPages(m.members) : [],
        );
      const orderListPages = collectPages(ui?.members ?? []).filter((p) => p.name === "List");
      expect(orderListPages.length).toBe(1);
    });

    it("accepts well-formed scaffold directives (modules / aggregates)", async () => {
      const { errors } = await parse(`
        system S {
          subdomain Sales {
            context Orders {
              aggregate Order is optimisticallyConcurrent { status: string }
            }
          }
          ui WebApp has scaffold(subdomains: [Sales], aggregates: [Order]) {
          }
        }
      
language Domain { term Order { plural: Orders } }
`);
      // Match expressions in body/etc. emit warnings; we only check
      // for the absence of errors here.
      expect(errors).toEqual([]);
    });

    it("rejects two pages with the same name in the same ui", async () => {
      const { errors } = await parse(`
        system S {
          ui WebApp {
            page X { route: "/x"  body: f() }
            page X { route: "/y"  body: g() }
          }
        }
      `);
      expect(errors.some((e) => /Duplicate page 'X' in ui 'WebApp'/.test(e))).toBe(true);
    });

    it("rejects more than one body / route / title / requires on a single page", async () => {
      const { errors } = await parse(`
        system S {
          ui WebApp {
            page X {
              route: "/a"
              route: "/b"
              body: f()
              body: g()
            }
          }
        }
      `);
      expect(
        errors.some(
          (e) =>
            /declares more than one 'route'/.test(e) || /declares more than one 'body'/.test(e),
        ),
      ).toBe(true);
    });

    it("rejects an empty 'match { }' expression", async () => {
      const { errors } = await parse(`
        system S {
          ui WebApp {
            page X { route: "/x"  body: match { } }
          }
        }
      `);
      expect(errors.some((e) => /Empty 'match \{ \}'/.test(e))).toBe(true);
    });

    it("warns on a non-exhaustive 'match' (no else arm)", async () => {
      const { errors, warnings } = await parse(`
        system S {
          ui WebApp {
            page X {
              route: "/x"
              state { step: int = 0 }
              body: match {
                step == 0 => f()
                step == 1 => g()
              }
            }
          }
        }
      `);
      expect(errors).toEqual([]);
      expect(warnings.some((w) => /no 'else' arm/.test(w))).toBe(true);
    });

    it("accepts an exhaustive 'match' with else", async () => {
      const { warnings } = await parse(`
        system S {
          ui WebApp {
            page X {
              route: "/x"
              state { step: int = 0 }
              body: match {
                step == 0 => f()
                else      => g()
              }
            }
          }
        }
      `);
      expect(warnings.some((w) => /no 'else' arm/.test(w))).toBe(false);
    });

    // Rule 14 — design-pack format must match the deployable's framework.
    // TSX packs (mantine/shadcn/mui/chakra) need a `react` framework;
    // HEEx packs (coreComponents) need `phoenixLiveView`.  Custom packs warn
    // (validator can't read pack.json); `design:` on a non-UI deployable
    // warns that the value will be dropped.
    it("rejects a heex pack on a react frontend", async () => {
      const { errors } = await parse(`
        system S {
          subdomain M { context T has handlers { } }
          ui WebApp { }
          deployable api { platform: node, contexts: [T], port: 3000   serves: none
}
          deployable web {
            platform: web
            targets: api
            ui: WebApp
            port: 3001
            design: coreComponents
          }
        }
      `);
      expect(
        errors.some((e) =>
          /Design pack 'coreComponents' is a heex pack but framework 'react' renders tsx/.test(e),
        ),
      ).toBe(true);
    });

    it("rejects a tsx pack on a phoenix fullstack deployable", async () => {
      const { errors } = await parse(`
        system S {
          subdomain M { context T has handlers { } }
          ui WebApp { }
          deployable fullstack {
            platform: elixir
            contexts: [T]
            ui: WebApp
            port: 4000
            design: shadcn
            serves: none
}
        }
      `);
      expect(
        errors.some((e) =>
          /Design pack 'shadcn' is a tsx pack but framework 'phoenixLiveView' renders heex/.test(e),
        ),
      ).toBe(true);
    });

    it("accepts a matching tsx pack on a react frontend", async () => {
      const { errors } = await parse(`
        system S {
          subdomain M { context T has handlers { } }
          ui WebApp { }
          deployable api { platform: node, contexts: [T], port: 3000   serves: none
}
          deployable web {
            platform: web
            targets: api
            ui: WebApp
            port: 3001
            design: shadcn
          }
        }
      `);
      expect(errors).toEqual([]);
    });

    it("warns (does not error) on a custom design pack path", async () => {
      const { errors, warnings } = await parse(`
        system S {
          subdomain M { context T has handlers { } }
          ui WebApp { }
          deployable api { platform: node, contexts: [T], port: 3000   serves: none
}
          deployable web {
            platform: web
            targets: api
            ui: WebApp
            port: 3001
            design: "./my-custom-pack"
          }
        }
      `);
      expect(errors).toEqual([]);
      expect(
        warnings.some((w) =>
          /Custom design pack '\.\/my-custom-pack'.*checked only when the CLI loads the pack/.test(
            w,
          ),
        ),
      ).toBe(true);
    });

    it('accepts a pinned built-in version (`design: "mantine@v9"`)', async () => {
      // Pack versioning: explicit pin works alongside
      // the bareword form.  Validates `parseBuiltinDesignRef` is
      // wired into Rule 14 — pinned form resolves to the same
      // {family, format} as the bareword.
      const { errors } = await parse(`
        system S {
          subdomain M { context T has handlers { } }
          ui WebApp { }
          deployable api { platform: node, contexts: [T], port: 3000   serves: none
}
          deployable web {
            platform: web
            targets: api
            ui: WebApp
            port: 3001
            design: "mantine@v9"
          }
        }
      `);
      expect(errors).toEqual([]);
    });

    it("rejects an unknown version of a known built-in family", async () => {
      // `mantine@v999` is a registered family but not a registered
      // version → distinctive error listing the available versions
      // for the family.  Catches typos and forward-references to
      // versions that haven't shipped yet.
      const { errors } = await parse(`
        system S {
          subdomain M { context T has handlers { } }
          ui WebApp { }
          deployable api { platform: node, contexts: [T], port: 3000   serves: none
}
          deployable web {
            platform: web
            targets: api
            ui: WebApp
            port: 3001
            design: "mantine@v999"
          }
        }
      `);
      expect(
        errors.some(
          (e) =>
            /no version 'v999' of pack family 'mantine'/.test(e) &&
            /Available: 'mantine@v9'/.test(e),
        ),
      ).toBe(true);
    });

    it("warns when 'design:' is set on a deployable with no UI mount", async () => {
      const { errors, warnings } = await parse(`
        system S {
          subdomain M { context T has handlers { } }
          deployable api {
            platform: node
            contexts: [T]
            port: 3000
            design: shadcn
            serves: none
}
        }
      `);
      expect(errors).toEqual([]);
      expect(
        warnings.some((w) =>
          /Design pack 'shadcn' set on deployable 'api'.*has no UI mount.*ignored/.test(w),
        ),
      ).toBe(true);
    });

    // Flutter self-hosts and has no `.hbs` pack pipeline, so `expectedPackFormatFor`
    // returns undefined for it and the Case-1a format cross-check has nothing to
    // compare against.  Before the dedicated arm, THIS source validated clean:
    // `design: mantine` — a tsx pack every other non-react framework rejects —
    // was accepted on a Flutter deployable and generated a byte-identical tree
    // to `design: shadcn` and to no `design:` at all.
    const flutterSource = (designLine: string) =>
      bindUiApis(`
      system S {
        subdomain M { context T has handlers { aggregate Item has crud { name: string } } }
        ui WebApp has scaffold(subdomains: [M]) { }
        storage primary { type: postgres }
        resource tState { for: T, kind: state, use: primary }
        deployable api { platform: node, contexts: [T], dataSources: [tState], serves: none port: 3000 }
        deployable mobile {
          platform: flutter
          targets: api
          ui: WebApp
          port: 3006
          ${designLine}
        }
      }
    
language Domain { term Item { plural: Items } }
`);

    it("warns that 'design:' on a Flutter deployable has no effect", async () => {
      const { errors, warnings } = await parse(flutterSource("design: mantine"));
      expect(errors).toEqual([]);
      expect(
        warnings.some((w) =>
          /Design 'mantine' on Flutter deployable 'mobile' has no effect.*no design-pack menu/.test(
            w,
          ),
        ),
        warnings.join("\n"),
      ).toBe(true);
    });

    it("warns for a Flutter 'design:' the format check would otherwise have matched", async () => {
      // Not just the wrong-format names: Flutter's slot is inert for EVERY pack
      // family, so a tsx pack that a react deployable accepts is still a no-op
      // here.  Pins the arm as "no menu", not "wrong menu entry".
      const { errors, warnings } = await parse(flutterSource('design: "mantine@v9"'));
      expect(errors).toEqual([]);
      expect(warnings.some((w) => /Flutter deployable 'mobile' has no effect/.test(w))).toBe(true);
    });

    it("stays silent on a Flutter deployable with no 'design:'", async () => {
      const { errors, warnings } = await parse(flutterSource(""));
      expect(errors).toEqual([]);
      expect(
        warnings.some((w) => /has no effect/.test(w)),
        warnings.join("\n"),
      ).toBe(false);
    });

    it("leaves a react deployable's design handling unchanged", async () => {
      // Negative control for the new arm: the react path must still ERROR on a
      // format mismatch and stay silent on a matching pack.
      const { errors: bad } = await parse(`
        system S {
          subdomain M { context T has handlers { } }
          ui WebApp { }
          deployable api { platform: node, contexts: [T], port: 3000   serves: none
}
          deployable web {
            platform: web
            targets: api
            ui: WebApp
            port: 3001
            design: coreComponents
          }
        }
      `);
      expect(bad.some((e) => /is a heex pack but framework 'react' renders tsx/.test(e))).toBe(
        true,
      );
      const { errors: good, warnings: goodWarnings } = await parse(`
        system S {
          subdomain M { context T has handlers { } }
          ui WebApp { }
          deployable api { platform: node, contexts: [T], port: 3000   serves: none
}
          deployable web {
            platform: web
            targets: api
            ui: WebApp
            port: 3001
            design: mantine
          }
        }
      `);
      expect(good).toEqual([]);
      expect(goodWarnings.some((w) => /has no effect/.test(w))).toBe(false);
    });
  });

  describe("type-position references (X id vs bare name)", () => {
    it("rejects a bare aggregate name in property position with a fixit pointing at 'X id'", async () => {
      const { errors } = await parse(`
        context T {
          aggregate Customer { name: string  derived display: string = name }
          aggregate Order { customer: Customer }
        }
      
language Domain { term Customer { plural: Customers } term Order { plural: Orders } }
`);
      expect(
        errors.some((e) =>
          /References across aggregate boundaries need an id link.*'Customer id'/.test(e),
        ),
        errors.join("\n"),
      ).toBe(true);
    });

    it("rejects a bare aggregate name in operation-parameter position", async () => {
      const { errors } = await parse(`
        context T {
          aggregate Customer { name: string  derived display: string = name }
          aggregate Order {
            customerId: string
            operation assignTo(c: Customer) { customerId := "x" }
          }
        }
      
language Domain { term Customer { plural: Customers } term Order { plural: Orders } }
`);
      expect(
        errors.some((e) => /'Customer id'/.test(e)),
        errors.join("\n"),
      ).toBe(true);
    });

    it("rejects a cross-aggregate entity-part reference (scope keeps it out of resolution)", async () => {
      // The scope provider restricts NamedType.target to same-aggregate
      // entity-parts; a cross-aggregate use surfaces as a "Could not
      // resolve reference" diagnostic.  The user's fixit is to spell
      // out the owner aggregate's id (`Order id`) — same as the message
      // emitted by the storage-position validator for any aggregate
      // ref that resolves.
      const { errors } = await parse(`
        context T {
          aggregate Order {
            entity OrderLine { qty: int }
            contains lines: OrderLine[]
          }
          aggregate Invoice {
            line: OrderLine
          }
        }
      
language Domain { term Order { plural: Orders } term OrderLine { plural: OrderLines } term Invoice { plural: Invoices } }
`);
      expect(
        errors.some((e) => /OrderLine/.test(e)),
        errors.join("\n"),
      ).toBe(true);
    });

    it("rejects an optional collection containment ('[]?' is redundant)", async () => {
      const { errors } = await parse(`
        context T {
          aggregate Order {
            entity OrderLine { qty: int }
            contains lines: OrderLine[]?
          }
        }
      
language Domain { term Order { plural: Orders } term OrderLine { plural: OrderLines } }
`);
      expect(
        errors.some((e) =>
          /Containment 'lines' is both a collection and optional.*drop the '\?'/.test(e),
        ),
        errors.join("\n"),
      ).toBe(true);
    });

    it("accepts a singular optional containment ('X?')", async () => {
      const { errors } = await parse(`
        context T {
          aggregate Order {
            entity Shipping { addr: string }
            contains shipping: Shipping?
          }
        }
      
language Domain { term Order { plural: Orders } term Shipping { plural: Shippings } }
`);
      expect(errors, errors.join("\n")).toEqual([]);
    });

    it("accepts a bare aggregate name in a find return type (queries return domain objects)", async () => {
      const { errors } = await parse(`
        context T {
          aggregate Customer { name: string  derived display: string = name }
          criterion CustomersByName(n: string) of Customer = this.name == n
        }
      
language Domain { term Customer { plural: Customers } }
`);
      expect(errors, errors.join("\n")).toEqual([]);
    });

    it("accepts an event name as a workflow create parameter type", async () => {
      // Transport types (`event` / payload) are offered in scope only in a
      // workflow `create` parameter, so `create(e: PaymentReceived)`
      // resolves where a bare event name elsewhere would not.
      const { errors } = await parse(`
        context T {
          aggregate Order { total: int }
          event PaymentReceived { order: Order id, amount: int }
          workflow Fulfillment {
            create(paid: PaymentReceived) by paid.order { let a = paid.amount }
          }
        }
      
language Domain { term Order { plural: Orders } term Fulfillment { plural: Fulfillments } }
`);
      expect(errors, errors.join("\n")).toEqual([]);
    });

    it("accepts a payload (command) name as a workflow create parameter type", async () => {
      const { errors } = await parse(`
        context T {
          aggregate Order { total: int }
          command SettleOrder { order: Order id, note: string }
          workflow Fulfillment {
            create(c: SettleOrder) { let n = c.note }
          }
        }
      
language Domain { term Order { plural: Orders } term Fulfillment { plural: Fulfillments } }
`);
      expect(errors, errors.join("\n")).toEqual([]);
    });

    it("keeps an event name out of scope in an aggregate field position", async () => {
      // Outside a workflow command param, a bare event name is not offered as
      // a type — it surfaces as an unresolved reference rather than silently
      // typing the field as the event's transport record.
      const { errors } = await parse(`
        context T {
          aggregate Order { total: int }
          event PaymentReceived { order: Order id, amount: int }
          aggregate Bad { x: PaymentReceived }
        }
      
language Domain { term Order { plural: Orders } term Bad { plural: Bads } }
`);
      expect(
        errors.some((e) => /PaymentReceived/.test(e)),
        errors.join("\n"),
      ).toBe(true);
    });

    it("keeps an event name out of the 'X id' slot ('PaymentReceived id' is meaningless)", async () => {
      const { errors } = await parse(`
        context T {
          aggregate Order { total: int }
          event PaymentReceived { order: Order id, amount: int }
          aggregate Bad { x: PaymentReceived id }
        }
      
language Domain { term Order { plural: Orders } term Bad { plural: Bads } }
`);
      expect(
        errors.some((e) => /PaymentReceived/.test(e)),
        errors.join("\n"),
      ).toBe(true);
    });
  });

  describe("slot type position", () => {
    it("admits `slot` on a component parameter", async () => {
      const { errors } = await parse(`
        system S {
          ui WebApp {
            component DetailCard(heading: slot, primaryAction: slot) {
              body: Stack { heading, primaryAction }
            }
          }
        }
      `);
      expect(errors, errors.join("\n")).toEqual([]);
    });

    it("rejects `slot` on an aggregate field", async () => {
      const { errors } = await parse(`
        context T {
          aggregate Order { thing: slot }
        }
      
language Domain { term Order { plural: Orders } }
`);
      expect(
        errors.some((e) => /'slot' is only valid on a component's parameter list/.test(e)),
        errors.join("\n"),
      ).toBe(true);
    });

    it("rejects `slot` on a value-object field", async () => {
      const { errors } = await parse(`
        context T {
          valueObject V { x: slot }
        }
      `);
      expect(
        errors.some((e) => /'slot' is only valid on a component's parameter list/.test(e)),
        errors.join("\n"),
      ).toBe(true);
    });

    it("rejects `slot` on an operation parameter", async () => {
      const { errors } = await parse(`
        context T {
          aggregate Order {
            status: string
            operation tag(label: slot) {
              status := "Tagged"
            }
          }
        }
      
language Domain { term Order { plural: Orders } }
`);
      expect(
        errors.some((e) => /'slot' is only valid on a component's parameter list/.test(e)),
        errors.join("\n"),
      ).toBe(true);
    });
  });

  // -------------------------------------------------------------------
  // DataSource declaration checks — kind ↔ storage.type compatibility
  // and per-knob compatibility.  See
  // src/language/validators/datasource.ts.
  // -------------------------------------------------------------------
  describe("resource configuration", () => {
    it("rejects kind: cache backed by a relational storage", async () => {
      const { errors } = await parse(`
        system S {
          subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
          storage pg { type: postgres }
          resource cCache { for: C, kind: cache, use: pg }
        }
      
language Domain { term A { plural: As } }
`);
      expect(
        errors.some((e) =>
          /resource 'cCache' kind 'cache' is incompatible with storage 'pg' of type 'postgres'/.test(
            e,
          ),
        ),
        errors.join("\n"),
      ).toBe(true);
    });

    // M-T4.8: `use:` accepts an `Api` as well as a `Storage`.  The pairing is
    // AST-level because the cross-ref is already resolved here — the address
    // derivation (which deployable serves it) is the IR-level half.
    it("accepts an api target on kind: api", async () => {
      const { errors } = await parse(`
        system S {
          subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
          api CApi has routes(of: M)
          storage pg { type: postgres }
          resource cState { for: C, kind: state, use: pg }
          resource cApi   { for: C, kind: api,   use: CApi }
          deployable d { platform: node contexts: [C] dataSources: [cState] serves: CApi port: 3000 }
        }
      
language Domain { term A { plural: As } }
`);
      expect(
        errors.some((e) => /cApi/.test(e)),
        errors.join("\n"),
      ).toBe(false);
    });

    it("rejects an api target on a non-api kind", async () => {
      const { errors } = await parse(`
        system S {
          subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
          api CApi has routes(of: M)
          resource cState { for: C, kind: state, use: CApi }
        }
      
language Domain { term A { plural: As } }
`);
      expect(
        errors.some((e) =>
          /resource 'cState' binds api 'CApi', which is only valid on kind: api/.test(e),
        ),
        errors.join("\n"),
      ).toBe(true);
    });

    it("rejects kind: state backed by a kv storage (redis)", async () => {
      const { errors } = await parse(`
        system S {
          subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
          storage r { type: redis }
          resource cState { for: C, kind: state, use: r }
        }
      
language Domain { term A { plural: As } }
`);
      expect(
        errors.some((e) =>
          /resource 'cState' kind 'state' is incompatible with storage 'r' of type 'redis'/.test(e),
        ),
        errors.join("\n"),
      ).toBe(true);
    });

    it("accepts kind: cache backed by redis", async () => {
      const { errors } = await parse(`
        system S {
          subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
          storage pg { type: postgres }
          storage r { type: redis }
          resource cState { for: C, kind: state, use: pg }
          resource cCache { for: C, kind: cache, use: r, ttl: 1m }
        }
      
language Domain { term A { plural: As } }
`);
      expect(errors.filter((e) => /dataSource/.test(e))).toEqual([]);
    });

    it("rejects 'ttl' on kind: state", async () => {
      const { errors } = await parse(`
        system S {
          subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
          storage pg { type: postgres }
          resource cState { for: C, kind: state, use: pg, ttl: 1m }
        }
      
language Domain { term A { plural: As } }
`);
      expect(
        errors.some((e) => /resource 'cState': 'ttl' is only meaningful on kind: cache/.test(e)),
        errors.join("\n"),
      ).toBe(true);
    });

    it("rejects 'keyPrefix' on a relational storage", async () => {
      const { errors } = await parse(`
        system S {
          subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
          storage pg { type: postgres }
          resource cState { for: C, kind: state, use: pg, keyPrefix: "x:" }
        }
      
language Domain { term A { plural: As } }
`);
      expect(
        errors.some((e) =>
          /resource 'cState': 'keyPrefix' is only meaningful on a key-value storage/.test(e),
        ),
        errors.join("\n"),
      ).toBe(true);
    });

    it("rejects 'schema' / 'tablePrefix' on a kv storage", async () => {
      const { errors } = await parse(`
        system S {
          subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
          storage r { type: redis }
          resource cCache {
            for: C, kind: cache, use: r,
            schema: "x", tablePrefix: "p_"
          }
        }
      
language Domain { term A { plural: As } }
`);
      expect(
        errors.some((e) => /'schema' is only meaningful on a relational storage/.test(e)),
        errors.join("\n"),
      ).toBe(true);
      expect(
        errors.some((e) => /'tablePrefix' is only meaningful on a relational storage/.test(e)),
        errors.join("\n"),
      ).toBe(true);
    });

    it("rejects 'isolationLevel' on kind: cache", async () => {
      const { errors } = await parse(`
        system S {
          subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
          storage r { type: redis }
          resource cCache {
            for: C, kind: cache, use: r,
            isolationLevel: serializable
          }
        }
      
language Domain { term A { plural: As } }
`);
      expect(
        errors.some((e) => /'isolationLevel' is not meaningful on kind: cache/.test(e)),
        errors.join("\n"),
      ).toBe(true);
    });

    it("rejects duplicate resource names within a system", async () => {
      const { errors } = await parse(`
        system S {
          subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
          storage pg { type: postgres }
          resource cState { for: C, kind: state, use: pg }
          resource cState { for: C, kind: state, use: pg }
        }
      
language Domain { term A { plural: As } }
`);
      expect(
        errors.some((e) => /Duplicate resource 'cState'/.test(e)),
        errors.join("\n"),
      ).toBe(true);
    });
  });
});

describe("Loom IR validation (post-lowering)", async () => {
  const { validateLoomModel } = await import("../../../src/ir/validate/validate.js");
  const { toLoomModel, parseString } = await import("../../_helpers/index.js");

  // Note: does NOT assert parse validity — these tests feed deliberately
  // invalid sources and assert on IR-level validateLoomModel diagnostics.
  async function loomFrom(src: string) {
    return toLoomModel((await parseString(src)).model);
  }

  it("rejects api.<unknown> in test e2e", async () => {
    const loom = await loomFrom(`
      system S {
        subdomain M { context T has handlers { aggregate Order is optimisticallyConcurrent { x: int } } }
        deployable api { platform: node, contexts: [T], port: 3000   serves: none
}
        test e2e "missing aggregate" against api {
          let _ = api.unknown.create({})
        }
      }
    
language Domain { term Order { plural: Orders } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some(
        (d) => d.severity === "error" && /unknown aggregate 'api\.unknown'/.test(d.message),
      ),
    ).toBe(true);
  });

  it("rejects api.<known>.<unknownVerb> in test e2e", async () => {
    const loom = await loomFrom(`
      system S {
        subdomain M { context T has handlers { aggregate Order is optimisticallyConcurrent { x: int } } }
        deployable api { platform: node, contexts: [T], port: 3000   serves: none
}
        test e2e "bad verb" against api {
          let _ = api.orders.frobnicate({})
        }
      }
    
language Domain { term Order { plural: Orders } }
`);
    const diags = validateLoomModel(loom);
    // The verb is still rejected — by the ROUTING answer, which is the one that
    // names the fix.  It used to be rejected TWICE (`loom.e2e-unknown-method`
    // from `test-checks.ts` as well), one mistake described twice with two
    // near-identical "available" lists; `test-checks.ts` now defers to this.
    expect(
      diags.some(
        (d) =>
          d.severity === "error" &&
          d.code === "loom.e2e-unrouted-verb" &&
          d.message.includes("api.orders.frobnicate"),
      ),
    ).toBe(true);
    expect(diags.filter((d) => d.code === "loom.e2e-unknown-method")).toEqual([]);
  });

  it("accepts well-formed api e2e tests with no diagnostics", async () => {
    const loom = await loomFrom(`
      system S {
        // \`has crud\` is what makes this well-formed, not decoration: the
        // body calls \`api.orders.create\`, and without a canonical create no
        // backend mounts \`POST /api/orders\` (\`loom.e2e-unrouted-verb\`).
        subdomain M { context T has handlers { aggregate Order has crud { customerId: string } } }
        storage pg { type: postgres }
        resource tState { for: T, kind: state, use: pg }
        deployable api {
          platform: node, contexts: [T], dataSources: [tState], port: 3000
        }
        test e2e "good" against api {
          let o = api.orders.create({ customerId: "c-1" })
          let read = api.orders.getById(o)
          let listed = api.orders.all({})
          expect read.customerId == "c-1"
        }
      }
    
language Domain { term Order { plural: Orders } }
`);
    const diags = validateLoomModel(loom);
    const errors = diags.filter((d) => d.severity === "error");
    expect(errors).toEqual([]);
  });

  it("rejects a mutation statement in a test e2e body", async () => {
    const loom = await loomFrom(`
      system S {
        subdomain M { context T has handlers { aggregate Order is optimisticallyConcurrent { x: int } } }
        deployable api { platform: node, contexts: [T], port: 3000   serves: none
}
        test e2e "mutating body" against api {
          x := 1
        }
      }
    
language Domain { term Order { plural: Orders } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some(
        (d) => d.severity === "error" && /not supported in an e2e test body/.test(d.message),
      ),
    ).toBe(true);
  });

  it("rejects find with non-queryable where (collection op)", async () => {
    const loom = await loomFrom(`
      context T {
        aggregate Order {
          customerId: string
          contains lines: OrderLine[]
          entity OrderLine { qty: int }
        }
        criterion OrdersBig of Order = this.lines.count > 0
        workflow w { create(x: string) { if let o = Order.find(OrdersBig) { } } }
      }
    
language Domain { term Order { plural: Orders } term OrderLine { plural: OrderLines } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some(
        (d) =>
          d.severity === "error" &&
          /condition is not queryable/.test(d.message) &&
          /collection projection '\.count'/.test(d.message),
      ),
      JSON.stringify(diags),
    ).toBe(true);
  });

  it("rejects find with non-queryable where (lambda)", async () => {
    const loom = await loomFrom(`
      context T {
        aggregate Order {
          customerId: string
          contains lines: OrderLine[]
          entity OrderLine { qty: int }
        }
        criterion OrdersAnyBig of Order = this.lines.any(l => l.qty > 5)
        workflow w { create(x: string) { if let o = Order.find(OrdersAnyBig) { } } }
      }
    
language Domain { term Order { plural: Orders } term OrderLine { plural: OrderLines } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some((d) => d.severity === "error" && /condition is not queryable/.test(d.message)),
      JSON.stringify(diags),
    ).toBe(true);
  });

  it("accepts queryable where clauses (binary, &&, refs)", async () => {
    const loom = await loomFrom(`
      context T {
        enum OrderStatus { Open, Closed }
        aggregate Order {
          customerId: string
          status: OrderStatus
        }
        criterion OrdersActiveForCustomer(c: string) of Order = this.customerId == c && this.status == Open
      }
    
language Domain { term Order { plural: Orders } }
`);
    const diags = validateLoomModel(loom).filter((d) => d.severity === "error");
    expect(diags).toEqual([]);
  });

  it("rejects mutating statements inside aggregate-level test blocks", async () => {
    // Aggregate `test "..." { ... }` blocks have no `this` aggregate
    // bound — `assign` / `add` / `remove` / `emit` / `precondition`
    // and private-operation `call` are all structurally nonsensical.
    // Earlier the generator emitted `// TODO: ...` comments into
    // generated test files; now the validator rejects them instead.
    const loom = await loomFrom(`
      context T {
        aggregate Order {
          status: int
          test "bad mutation" {
            status := 1
          }
        }
      }
    
language Domain { term Order { plural: Orders } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some(
        (d) =>
          d.severity === "error" &&
          /test 'bad mutation': 'status := \.\.\.' mutates state\./.test(d.message),
      ),
      JSON.stringify(diags),
    ).toBe(true);
  });

  it("accepts well-formed aggregate-level test blocks (let + expect only)", async () => {
    const loom = await loomFrom(`
      context T {
        valueObject Cost { amount: decimal, currency: string }
        aggregate Order {
          sku: string
          derived display: string = sku
          test "money builds" {
            let m = Cost { amount: 1.0, currency: "USD" }
            expect m.amount == 1.0
          }
        }
      }
    
language Domain { term Order { plural: Orders } }
`);
    const errors = validateLoomModel(loom).filter((d) => d.severity === "error");
    expect(errors, JSON.stringify(errors)).toEqual([]);
  });

  it("accepts a well-formed extern operation (precondition-only body)", async () => {
    const loom = await loomFrom(`
      context T {
        aggregate Order {
          sku: string
          derived display: string = sku
          operation confirm() extern {
            precondition sku.length > 0
          }
        }
      }
    
language Domain { term Order { plural: Orders } }
`);
    const errors = validateLoomModel(loom).filter((d) => d.severity === "error");
    expect(errors, JSON.stringify(errors)).toEqual([]);
  });

  it("rejects 'private operation X() extern' (no caller for the handler)", async () => {
    const loom = await loomFrom(`
      context T {
        aggregate Order {
          sku: string
          derived display: string = sku
          private operation foo() extern { precondition sku.length > 0 }
        }
      }
    
language Domain { term Order { plural: Orders } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some(
        (d) =>
          d.severity === "error" && /'extern' isn't valid on a private operation/.test(d.message),
      ),
      JSON.stringify(diags),
    ).toBe(true);
  });

  it("rejects mutating statements in an extern operation body", async () => {
    const loom = await loomFrom(`
      context T {
        aggregate Order {
          sku: string
          derived display: string = sku
          operation foo() extern {
            precondition sku.length > 0
            sku := "X"
          }
        }
      }
    
language Domain { term Order { plural: Orders } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some(
        (d) =>
          d.severity === "error" &&
          /an 'extern' body may only contain 'precondition' statements \(found 'assign'\)/.test(
            d.message,
          ),
      ),
      JSON.stringify(diags),
    ).toBe(true);
  });

  it("rejects X id referencing a non-mounted aggregate (react deployable)", async () => {
    const loom = await loomFrom(`
      system S {
        subdomain Customers { context C { aggregate Customer is optimisticallyConcurrent { name: string  derived display: string = name } } }
        subdomain Sales {
          context T has handlers {
            aggregate Order is optimisticallyConcurrent {
              customerId: Customer id
            }
          }
        }
        deployable api { platform: node, contexts: [T], port: 3000   serves: none
}
        deployable web { platform: web design: mantine, targets: api, port: 3001 }
      }
    
language Domain { term Customer { plural: Customers } term Order { plural: Orders } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some(
        (d) =>
          d.severity === "error" &&
          /references Customer id, but 'Customer' is in no context this deployable reads/.test(
            d.message,
          ),
      ),
      JSON.stringify(diags),
    ).toBe(true);
  });

  it("rejects X id targeting an aggregate without a 'derived display' (react deployable)", async () => {
    const loom = await loomFrom(`
      system S {
        subdomain M {
          context T has handlers {
            aggregate Customer is optimisticallyConcurrent { email: string }
            aggregate Order is optimisticallyConcurrent { customerId: Customer id }
          }
        }
        deployable api { platform: node, contexts: [T], port: 3000   serves: none
}
        deployable web { platform: web design: mantine, targets: api, port: 3001 }
      }
    
language Domain { term Customer { plural: Customers } term Order { plural: Orders } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some(
        (d) =>
          d.severity === "error" &&
          /references Customer id, but 'Customer' has no 'derived display'/.test(d.message),
      ),
      JSON.stringify(diags),
    ).toBe(true);
  });

  it("rejects where-clause referencing an unknown aggregate field", async () => {
    const loom = await loomFrom(`
      context T {
        aggregate Task { name: string  derived display: string = name }
        criterion TasksByUnknown(p: string) of Task = this.unknownField == p
        workflow w { create(x: string) { if let t = Task.find(TasksByUnknown(x)) { } } }
      }
    
language Domain { term Task { plural: Tasks } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some(
        (d) =>
          d.severity === "error" && /references unknown field 'this\.unknownField'/.test(d.message),
      ),
      JSON.stringify(diags),
    ).toBe(true);
  });

  it("rejects where-clause comparing two columns (no value side)", async () => {
    const loom = await loomFrom(`
      context T {
        aggregate Task { name: string, alt: string  derived display: string = name }
        criterion TasksBoth of Task = this.name == this.alt
        workflow w { create(x: string) { if let t = Task.find(TasksBoth) { } } }
      }
    
language Domain { term Task { plural: Tasks } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some(
        (d) =>
          d.severity === "error" &&
          /comparison between two columns \('this\.name' vs 'this\.alt'\)/.test(d.message),
      ),
      JSON.stringify(diags),
    ).toBe(true);
  });

  it("accepts X id when the target is mounted AND has a display field", async () => {
    const loom = await loomFrom(`
      system S {
        subdomain M {
          context T has handlers {
            aggregate Customer is optimisticallyConcurrent { name: string  derived display: string = name }
            aggregate Order is optimisticallyConcurrent { customerId: Customer id }
          }
        }
        storage pg { type: postgres }
        resource tState { for: T, kind: state, use: pg }
        deployable api {
          platform: node, contexts: [T], dataSources: [tState], port: 3000
          serves: none
}
        deployable web { platform: web design: mantine, targets: api, port: 3001 }
      }
    
language Domain { term Customer { plural: Customers } term Order { plural: Orders } }
`);
    const errors = validateLoomModel(loom).filter((d) => d.severity === "error");
    expect(errors, JSON.stringify(errors)).toEqual([]);
  });

  // -----------------------------------------------------------------------
  // Workflow validation
  // -----------------------------------------------------------------------

  it("accepts a well-formed workflow (factory + getById + op-call + emit)", async () => {
    const loom = await loomFrom(`
      context T {
        enum OrderStatus { Draft, Confirmed }
        aggregate Customer {
          name: string
          derived display: string = name
          creditLimit: decimal
          operation deductCredit(amount: decimal) {
            precondition amount > 0
            creditLimit := creditLimit - amount
          }
        }
        aggregate Order {
          customerId: Customer id
          status: OrderStatus
          placedAt: datetime
        }
        event OrderPlaced { order: Order id, at: datetime }
        command DeductCreditCustomer { id: Customer id  amount: decimal }
        commandHandler DeductCreditCustomer(cmd: DeductCreditCustomer) {
          let o = Customer.get(cmd.id)
          o.deductCredit(cmd.amount)
        }
        command CreateOrder { customerId: Customer id  status: OrderStatus  placedAt: datetime }
        commandHandler CreateOrder(cmd: CreateOrder): Order id {
          let o = Order.create(customerId: cmd.customerId, status: cmd.status, placedAt: cmd.placedAt)
          return o.id
        }

        workflow placeOrder {
      create(customerId: Customer id, amount: decimal, placedAt: datetime) {
          precondition amount > 0
          send DeductCreditCustomer { id: customerId, amount: amount }
          let order: Order id = send CreateOrder { customerId: customerId, status: Draft, placedAt: placedAt }
          emit OrderPlaced { order: order, at: placedAt }
        }
    }
      }
    
language Domain { term Customer { plural: Customers } term Order { plural: Orders } }
`);
    const errors = validateLoomModel(loom).filter((d) => d.severity === "error");
    expect(errors, JSON.stringify(errors)).toEqual([]);
  });

  it("accepts a transactional workflow", async () => {
    const loom = await loomFrom(`
      context T {
        aggregate Customer {
          name: string
          derived display: string = name
          creditLimit: decimal
          operation addCredit(amount: decimal) {
            precondition amount > 0
            creditLimit := creditLimit + amount
          }
        }
        command AddCreditCustomer { id: Customer id  amount: decimal }
        commandHandler AddCreditCustomer(cmd: AddCreditCustomer) {
          let o = Customer.get(cmd.id)
          o.addCredit(cmd.amount)
        }

        workflow topUp transactional {
      create(customerId: Customer id, amount: decimal) {
          precondition amount > 0
          send AddCreditCustomer { id: customerId, amount: amount }
        }
    }
      }
    
language Domain { term Customer { plural: Customers } }
`);
    const errors = validateLoomModel(loom).filter((d) => d.severity === "error");
    expect(errors, JSON.stringify(errors)).toEqual([]);
  });

  it("rejects calling a private op from a command handler", async () => {
    const loom = await loomFrom(`
      context T {
        aggregate Customer {
          name: string
          derived display: string = name
          private operation hush() { }
        }
        command HushCustomer { id: Customer id }
        commandHandler HushCustomer(cmd: HushCustomer) {
          let o = Customer.get(cmd.id)
          o.hush()
        }

        workflow w {
      create(customerId: Customer id) {
          send HushCustomer { id: customerId }
        }
    }
      }
    
language Domain { term Customer { plural: Customers } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some((d) => d.severity === "error" && /'Customer\.hush' is private/.test(d.message)),
      JSON.stringify(diags),
    ).toBe(true);
  });

  it("accepts a parameterless extern op-call from a workflow", async () => {
    const loom = await loomFrom(`
      context T {
        aggregate Customer {
          name: string
          derived display: string = name
          operation confirm() extern { precondition name.length > 0 }
        }
        command ConfirmCustomer { id: Customer id }
        commandHandler ConfirmCustomer(cmd: ConfirmCustomer) {
          let o = Customer.get(cmd.id)
          o.confirm()
        }

        workflow w {
      create(customerId: Customer id) {
          send ConfirmCustomer { id: customerId }
        }
    }
      }
    
language Domain { term Customer { plural: Customers } }
`);
    const errors = validateLoomModel(loom).filter((d) => d.severity === "error");
    expect(errors, JSON.stringify(errors)).toEqual([]);
  });

  it("accepts a parameterized extern op-call from a workflow (v13.2 lift)", async () => {
    const loom = await loomFrom(`
      context T {
        aggregate Customer {
          name: string
          derived display: string = name
          creditLimit: decimal
          operation deduct(amount: decimal) extern { precondition amount > 0 }
        }
        command DeductCustomer { id: Customer id  amount: decimal }
        commandHandler DeductCustomer(cmd: DeductCustomer) {
          let o = Customer.get(cmd.id)
          o.deduct(cmd.amount)
        }

        workflow w {
      create(customerId: Customer id, amount: decimal) {
          send DeductCustomer { id: customerId, amount: amount }
        }
    }
      }
    
language Domain { term Customer { plural: Customers } }
`);
    const errors = validateLoomModel(loom).filter((d) => d.severity === "error");
    expect(errors, JSON.stringify(errors)).toEqual([]);
  });

  it("rejects unknown repo method from a workflow", async () => {
    const loom = await loomFrom(`
      context T {
        aggregate Customer { name: string  derived display: string = name }
        workflow w {
      create(customerId: Customer id) {
          let c = Customers.byMagic(id)
        }
    }
      }
    
language Domain { term Customer { plural: Customers } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some(
        (d) =>
          d.severity === "error" &&
          /repository 'Customers' has no method 'byMagic'/.test(d.message),
      ),
      JSON.stringify(diags),
    ).toBe(true);
  });

  it("rejects Agg.create({...}) with missing required fields", async () => {
    const loom = await loomFrom(`
      context T {
        aggregate Customer {
          name: string
          derived display: string = name
          email: string
        }
        command CreateCustomer { name: string }
        commandHandler CreateCustomer(cmd: CreateCustomer): Customer id {
          let o = Customer.create(name: cmd.name)
          return o.id
        }

        workflow makeOne {
      create(name: string) {
          send CreateCustomer { name: name }
        }
    }
      }
    
language Domain { term Customer { plural: Customers } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some((d) => d.severity === "error" && /missing required field 'email'/.test(d.message)),
      JSON.stringify(diags),
    ).toBe(true);
  });

  it("does not require a managed field in a workflow create (the server stamps it)", async () => {
    // `managed` fields are server-populated, so the canonical create the
    // workflow invokes is parameterized by the *create-input* fields,
    // which drop managed/token/internal.  Omitting `openedAt` is valid
    // (gap fix — was wrongly reported as a missing required field).
    const loom = await loomFrom(`
      context T {
        aggregate Ticket {
          subject: string
          derived display: string = subject
          openedAt: datetime managed
        }
        command CreateTicket { subject: string }
        commandHandler CreateTicket(cmd: CreateTicket): Ticket id {
          let o = Ticket.create(subject: cmd.subject)
          return o.id
        }

        workflow open {
          create(subject: string) {
            send CreateTicket { subject: subject }
          }
        }
      }
    
language Domain { term Ticket { plural: Tickets } }
`);
    const errors = validateLoomModel(loom).filter((d) => d.severity === "error");
    expect(errors, JSON.stringify(errors)).toEqual([]);
  });

  it("rejects passing a managed field to a workflow create (not a create input)", async () => {
    // The flip side: a managed field is not a legal create argument either
    // (the backend create-call has no parameter for it), so providing one
    // is an unknown-field error rather than being silently accepted.
    const loom = await loomFrom(`
      context T {
        aggregate Ticket {
          subject: string
          derived display: string = subject
          openedAt: datetime managed
        }
        workflow open {
          create(subject: string) {
            let t = Ticket.create(subject: subject, openedAt: "2026-01-01T00:00:00Z")
          }
        }
      }
    
language Domain { term Ticket { plural: Tickets } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some((d) => d.severity === "error" && /has unknown field 'openedAt'/.test(d.message)),
      JSON.stringify(diags),
    ).toBe(true);
  });

  it("rejects a repo find returning an array (no iteration vocab in v1)", async () => {
    const loom = await loomFrom(`
      context T {
        aggregate Customer {
          name: string
          derived display: string = name
          tier: string
        }
        workflow w {
      create(tier: string) {
          let cs = Customer.all()
        }
    }
      }
    
language Domain { term Customer { plural: Customers } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some(
        (d) =>
          d.severity === "error" &&
          /reads the whole table, and a workflow reads a list only through a criterion/.test(
            d.message,
          ),
      ),
      JSON.stringify(diags),
    ).toBe(true);
  });

  it("rejects emit with unknown event from a workflow", async () => {
    const loom = await loomFrom(`
      context T {
        aggregate Customer { name: string  derived display: string = name }
        workflow w {
      create(customerId: Customer id) {
          emit Nope { x: id }
        }
    }
      }
    
language Domain { term Customer { plural: Customers } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some((d) => d.severity === "error" && /emit refers to unknown event/.test(d.message)),
      JSON.stringify(diags),
    ).toBe(true);
  });

  it("accepts every isolation level on a transactional workflow", async () => {
    for (const level of ["readUncommitted", "readCommitted", "repeatableRead", "serializable"]) {
      const loom = await loomFrom(`
        context T {
          aggregate Customer {
            name: string
            derived display: string = name
            creditLimit: decimal
            operation addCredit(amount: decimal) {
              precondition amount > 0
              creditLimit := creditLimit + amount
            }
          }
          command AddCreditCustomer { id: Customer id  amount: decimal }
          commandHandler AddCreditCustomer(cmd: AddCreditCustomer) {
            let o = Customer.get(cmd.id)
            o.addCredit(cmd.amount)
          }

          workflow w transactional(${level}) {
      create(customerId: Customer id, amount: decimal) {
            send AddCreditCustomer { id: customerId, amount: amount }
          }
    }
        }
      
language Domain { term Customer { plural: Customers } }
`);
      const errors = validateLoomModel(loom).filter((d) => d.severity === "error");
      expect(errors, `level=${level}: ${JSON.stringify(errors)}`).toEqual([]);
      // IR carries the level verbatim.
      expect(loom.contexts[0]!.workflows[0]!.isolation).toBe(level);
    }
  });

  it("rejects mutation forms (`:=`) inside a workflow body", async () => {
    const loom = await loomFrom(`
      context T {
        aggregate Customer {
          name: string
          derived display: string = name
        }
        workflow w {
      create(customerId: Customer id) {
          let c = Customer.get(id)
          c.name := "X"
        }
    }
      }
    
language Domain { term Customer { plural: Customers } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some(
        (d) => d.severity === "error" && /isn't a recognised workflow form/.test(d.message),
      ),
      JSON.stringify(diags),
    ).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // `requires` clauses
  // ---------------------------------------------------------------------------

  it("rejects a non-bool `requires` expression", async () => {
    const { errors } = await parse(`
      context T {
        aggregate Order {
          status: string
          operation cancel() requires "not-a-bool" {
            status := "cancelled"
          }
        }
      }
    
language Domain { term Order { plural: Orders } }
`);
    expect(errors.some((e) => /'requires' must be of type 'bool'/.test(e))).toBe(true);
  });

  it("accepts `requires` alongside `precondition` in operation bodies", async () => {
    const { errors } = await parse(`
      system Acme {
        roles { manager }
        user {
          id: string
          role: string
        }
        subdomain Sales {
          context Orders {
            aggregate Order is optimisticallyConcurrent {
              status: string
              operation cancel() requires currentUser.role == manager {
                precondition status != "cancelled"
                status := "cancelled"
              }
            }
          }
        }
      }
    
language Domain { term Order { plural: Orders } }
`);
    expect(errors).toEqual([]);
  });

  // ---------------------------------------------------------------------------
  // auth + currentUser plumbing
  // ---------------------------------------------------------------------------

  it("accepts an auth-required deployable when the system has a user block", async () => {
    const loom = await loomFrom(`
      system Acme {
        roles { manager }
        user {
          id: string
          role: string
        }
        subdomain M {
          context T has handlers {
            aggregate Order is optimisticallyConcurrent {
              customerId: string
              status: string
            }
          }
        }
        storage pg { type: postgres }
        resource tState { for: T, kind: state, use: pg }
        deployable api {
          platform: dotnet, contexts: [T], dataSources: [tState],
          port: 8080, auth: required
          serves: none
}
      }
    
language Domain { term Order { plural: Orders } }
`);
    const errors = validateLoomModel(loom).filter((d) => d.severity === "error");
    expect(errors).toEqual([]);
  });

  it("rejects auth: required when the system has no user block", async () => {
    const loom = await loomFrom(`
      system Acme {
        roles { manager }
        subdomain M { context T has handlers { aggregate Order is optimisticallyConcurrent { x: int } } }
        deployable api { platform: dotnet, contexts: [T], port: 8080, auth: required   serves: none
}
      }
    
language Domain { term Order { plural: Orders } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some(
        (d) =>
          d.severity === "error" &&
          /'auth: required' but system 'Acme' declares no 'user/.test(d.message),
      ),
      JSON.stringify(diags),
    ).toBe(true);
  });

  it("rejects duplicate user-block field names", async () => {
    // Property declarations under `user { ... }` are whitespace-
    // separated, not comma-separated — the grammar uses `fields+=Property*`.
    const loom = await loomFrom(`
      system Acme {
        roles { manager admin }
        user {
          id: string
          id: int
        }
        subdomain M { context T has handlers { aggregate Order is optimisticallyConcurrent { x: int } } }
      }
    
language Domain { term Order { plural: Orders } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some(
        (d) =>
          d.severity === "error" && /user block declares field 'id' more than once/.test(d.message),
      ),
      JSON.stringify(diags),
    ).toBe(true);
  });

  it("rejects currentUser inside an aggregate invariant", async () => {
    const loom = await loomFrom(`
      system Acme {
        roles { admin }
        user { id: string, role: string }
        subdomain M {
          context T has handlers {
            aggregate Order is optimisticallyConcurrent {
              status: string
              invariant currentUser.role == admin
            }
          }
        }
      }
    
language Domain { term Order { plural: Orders } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some(
        (d) =>
          d.severity === "error" &&
          /currentUser is only available in per-request handlers/.test(d.message),
      ),
      JSON.stringify(diags),
    ).toBe(true);
  });

  it("rejects currentUser inside a derived property", async () => {
    const loom = await loomFrom(`
      system Acme {
        roles { manager admin }
        user { id: string }
        subdomain M {
          context T has handlers {
            aggregate Order is optimisticallyConcurrent {
              x: string
              derived label: string = currentUser.id
            }
          }
        }
      }
    
language Domain { term Order { plural: Orders } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some(
        (d) =>
          d.severity === "error" &&
          /currentUser is only available in per-request handlers/.test(d.message),
      ),
      JSON.stringify(diags),
    ).toBe(true);
  });

  it("accepts currentUser inside an operation body's precondition", async () => {
    const loom = await loomFrom(`
      system Acme {
        roles { manager }
        user { id: string, role: string }
        subdomain M {
          context T has handlers {
            aggregate Order is optimisticallyConcurrent {
              status: string
              operation cancel() {
                precondition currentUser.role == manager
                status := "cancelled"
              }
            }
          }
        }
      }
    
language Domain { term Order { plural: Orders } }
`);
    const errors = validateLoomModel(loom).filter((d) => d.severity === "error");
    expect(errors, JSON.stringify(errors)).toEqual([]);
  });

  it("accepts currentUser inside a criterion a repository read runs", async () => {
    const loom = await loomFrom(`
      system Acme {
        roles { manager admin }
        user { id: string }
        subdomain M {
          context T has handlers {
            aggregate Order is optimisticallyConcurrent { customerId: string }
            criterion Mine of Order = customerId == currentUser.id
            queryHandler GetMine(): Order {
              if let x = Order.find(Mine) { return x } else { notFound "not_found" }
            }
          }
        }
      }
    
language Domain { term Order { plural: Orders } }
`);
    const errors = validateLoomModel(loom).filter((d) => d.severity === "error");
    expect(errors, JSON.stringify(errors)).toEqual([]);
  });

  it("lowers permissions.X to its '<module>.<name>' runtime string", async () => {
    const loom = await loomFrom(`
      system Acme {
        roles { manager admin }
        user {
          id: string
          permissions: string[]
        }
        subdomain Sales {
          permissions { ordersConfirm, ordersCancel }
          context Orders {
            aggregate Order is optimisticallyConcurrent {
              status: string
              operation cancel() {
                precondition currentUser.permissions.contains(permissions.ordersCancel)
                status := "cancelled"
              }
            }
          }
        }
      }
    
language Domain { term Order { plural: Orders } }
`);
    const errors = validateLoomModel(loom).filter((d) => d.severity === "error");
    expect(errors, JSON.stringify(errors)).toEqual([]);
    // Walk the operation IR and assert the permissions ref turned
    // into the runtime-string literal.  This is the contract every
    // backend renders against.
    const op = loom.systems[0]!.subdomains[0]!.contexts[0]!.aggregates[0]!.operations[0]!;
    const pre = op.statements.find((s) => s.kind === "precondition");
    const json = JSON.stringify(pre);
    expect(json).toContain('"value":"sales.ordersCancel"');
    // The module's permissions catalogue is exposed on the IR.
    const mod = loom.systems[0]!.subdomains[0]!;
    expect(mod.permissions.map((p) => p.runtimeString)).toEqual([
      "sales.ordersConfirm",
      "sales.ordersCancel",
    ]);
  });

  it("rejects permissions.<unknown> with a friendly diagnostic", async () => {
    const loom = await loomFrom(`
      system Acme {
        roles { manager admin }
        user {
          id: string
          permissions: string[]
        }
        subdomain Sales {
          permissions { ordersConfirm }
          context Orders {
            aggregate Order is optimisticallyConcurrent {
              status: string
              operation cancel() {
                precondition currentUser.permissions.contains(permissions.ordersDelete)
                status := "cancelled"
              }
            }
          }
        }
      }
    
language Domain { term Order { plural: Orders } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some(
        (d) =>
          d.severity === "error" &&
          /permissions\.ordersDelete: no permission named 'ordersDelete'/.test(d.message),
      ),
      JSON.stringify(diags),
    ).toBe(true);
  });

  it("rejects duplicate permission names within a module", async () => {
    const loom = await loomFrom(`
      system Acme {
        subdomain Sales {
          permissions {
            ordersConfirm,
            ordersConfirm
          }
          context T {
            aggregate Order is optimisticallyConcurrent { x: int }
          }
        }
      }
    
language Domain { term Order { plural: Orders } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some(
        (d) =>
          d.severity === "error" &&
          /permission 'ordersConfirm' is declared more than once/.test(d.message),
      ),
      JSON.stringify(diags),
    ).toBe(true);
  });

  it("rejects permissions.X from a context whose module has no permissions block", async () => {
    const loom = await loomFrom(`
      system Acme {
        roles { manager admin }
        user {
          id: string
          permissions: string[]
        }
        subdomain Sales {
          context Orders {
            aggregate Order is optimisticallyConcurrent {
              status: string
              operation cancel() {
                precondition currentUser.permissions.contains(permissions.anything)
                status := "cancelled"
              }
            }
          }
        }
      }
    
language Domain { term Order { plural: Orders } }
`);
    const diags = validateLoomModel(loom);
    expect(
      diags.some(
        (d) =>
          d.severity === "error" &&
          /permissions\.anything: no permission named 'anything'/.test(d.message),
      ),
      JSON.stringify(diags),
    ).toBe(true);
  });

  // -------------------------------------------------------------------
  // resource coverage — every backend deployable must declare a
  // matching resource per (hosted-context, persistenceStrategy→kind)
  // pair.  See validateDataSourceCoverage in src/ir/validate/validate.ts.
  // -------------------------------------------------------------------

  it("rejects a backend deployable that hosts a state-based aggregate without a kind:state dataSource", async () => {
    const loom = await loomFrom(`
      system S {
        subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
        storage pg { type: postgres }
        deployable api { platform: node, contexts: [C], port: 3000   serves: none
}
      }
    
language Domain { term A { plural: As } }
`);
    const errors = validateLoomModel(loom).filter((d) => d.severity === "error");
    expect(
      errors.some(
        (d) =>
          /Deployable 'api' hosts aggregate 'C\.A'/.test(d.message) &&
          /kind: state/.test(d.message),
      ),
      JSON.stringify(errors),
    ).toBe(true);
  });

  it("rejects a backend deployable that hosts an eventSourced aggregate without a kind:eventLog dataSource", async () => {
    const loom = await loomFrom(`
      system S {
        subdomain M { context C has handlers {
          aggregate Invoice persistedAs: eventLog { amount: int }
        } }
        storage pg { type: postgres }
        resource cState { for: C, kind: state, use: pg }
        deployable api {
          platform: node, contexts: [C], dataSources: [cState], port: 3000
          serves: none
}
      }
    
language Domain { term Invoice { plural: Invoices } }
`);
    const errors = validateLoomModel(loom).filter((d) => d.severity === "error");
    // The state binding doesn't cover the eventSourced aggregate.
    expect(
      errors.some(
        (d) =>
          /Deployable 'api' hosts aggregate 'C\.Invoice'/.test(d.message) &&
          /kind: eventLog/.test(d.message),
      ),
      JSON.stringify(errors),
    ).toBe(true);
  });

  it("accepts when every hosted (context, kind) has a matching dataSource", async () => {
    const loom = await loomFrom(`
      system S {
        subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
        storage pg { type: postgres }
        resource cState { for: C, kind: state, use: pg }
        deployable api {
          platform: node, contexts: [C], dataSources: [cState], port: 3000
          serves: none
}
      }
    
language Domain { term A { plural: As } }
`);
    const errors = validateLoomModel(loom).filter((d) => d.severity === "error");
    expect(errors, JSON.stringify(errors)).toEqual([]);
  });

  it("doesn't fire for frontend-only deployables (react / static)", async () => {
    const loom = await loomFrom(`
      system S {
        subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
        storage pg { type: postgres }
        resource cState { for: C, kind: state, use: pg }
        deployable api {
          platform: node, contexts: [C], dataSources: [cState], port: 3000
          serves: none
}
        deployable web { platform: web design: mantine, targets: api, port: 3001 }
      }
    
language Domain { term A { plural: As } }
`);
    const errors = validateLoomModel(loom).filter((d) => d.severity === "error");
    expect(errors, JSON.stringify(errors)).toEqual([]);
  });

  it("doesn't fire for empty contexts (no aggregates)", async () => {
    const loom = await loomFrom(`
      system S {
        subdomain M { context Empty has handlers { } }
        deployable api { platform: node, contexts: [Empty], port: 3000   serves: none
}
      }
    `);
    const errors = validateLoomModel(loom).filter((d) => d.severity === "error");
    expect(errors, JSON.stringify(errors)).toEqual([]);
  });

  // -------------------------------------------------------------------
  // Inverse of the coverage rule: a resource listed on a deployable
  // that doesn't match any aggregate in the hosted contexts is dead
  // config.  Emitted as a warning (not error) because it may stage a
  // binding for an aggregate the user is about to add.
  // -------------------------------------------------------------------

  it("warns on kind: eventLog binding when the context has only stateBased aggregates", async () => {
    const loom = await loomFrom(`
      system S {
        subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
        storage pg { type: postgres }
        resource cState { for: C, kind: state, use: pg }
        resource cLog   { for: C, kind: eventLog, use: pg }
        deployable api {
          platform: node, contexts: [C],
          dataSources: [cState, cLog], port: 3000
          serves: none
}
      }
    
language Domain { term A { plural: As } }
`);
    const warnings = validateLoomModel(loom).filter((d) => d.severity === "warning");
    expect(
      warnings.some(
        (d) =>
          /lists resource 'cLog' \(kind: eventLog\)/.test(d.message) &&
          /no aggregate is persistedAs: eventLog/.test(d.message),
      ),
      JSON.stringify(warnings),
    ).toBe(true);
  });

  it("warns on kind: state binding when every aggregate is eventSourced", async () => {
    const loom = await loomFrom(`
      system S {
        subdomain M { context C has handlers {
          aggregate A persistedAs: eventLog { x: int }
        } }
        storage pg { type: postgres }
        resource cState { for: C, kind: state, use: pg }
        resource cLog   { for: C, kind: eventLog, use: pg }
        deployable api {
          platform: node, contexts: [C],
          dataSources: [cState, cLog], port: 3000
          serves: none
}
      }
    
language Domain { term A { plural: As } }
`);
    const warnings = validateLoomModel(loom).filter((d) => d.severity === "warning");
    expect(
      warnings.some(
        (d) =>
          /lists resource 'cState' \(kind: state\)/.test(d.message) &&
          /every aggregate is persistedAs: eventLog/.test(d.message),
      ),
      JSON.stringify(warnings),
    ).toBe(true);
  });

  it("does NOT warn on kind: cache when an aggregate exists", async () => {
    const loom = await loomFrom(`
      system S {
        subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
        storage pg { type: postgres }
        storage r  { type: redis }
        resource cState   { for: C, kind: state, use: pg }
        resource cCache   { for: C, kind: cache, use: r }
        deployable api {
          platform: node, contexts: [C],
          dataSources: [cState, cCache], port: 3000, serves: none
        }
      }
    
language Domain { term A { plural: As } }
`);
    const warnings = validateLoomModel(loom).filter((d) => d.severity === "warning");
    expect(
      warnings.filter((d) => /lists dataSource/.test(d.message)),
      JSON.stringify(warnings),
    ).toEqual([]);
  });

  it("does NOT warn when every listed resource matches a hosted aggregate", async () => {
    const loom = await loomFrom(`
      system S {
        subdomain M { context C has handlers {
          aggregate A is optimisticallyConcurrent { x: int }
          aggregate B persistedAs: eventLog { y: int }
        } }
        storage pg { type: postgres }
        resource cState { for: C, kind: state, use: pg }
        resource cLog   { for: C, kind: eventLog, use: pg }
        deployable api {
          platform: node, contexts: [C],
          dataSources: [cState, cLog], port: 3000
          serves: none
}
      }
    
language Domain { term A { plural: As } term B { plural: Bs } }
`);
    // The advisory `Suggestions:` channel rides at warning severity but is not
    // a verdict on this model (neither `A` nor `B` is constructible — they are
    // here to be HOSTED, not created), so it is out of scope for a
    // dataSource-matching assertion.
    const warnings = validateLoomModel(loom).filter(
      (d) => d.severity === "warning" && !isAdvisoryCode(d.code),
    );
    expect(warnings, JSON.stringify(warnings)).toEqual([]);
  });

  // -------------------------------------------------------------------
  // Honest-note pass: knobs accepted by the AST validator but not yet
  // consumed by any emitter.  Today: ttl / every / retain /
  // readonly / keyPrefix.  These are refused at IR-validate time
  // (`loom.target-unsupported#resource-knob-unrealized`) so authors don't
  // believe a no-op value has effect.
  // -------------------------------------------------------------------

  it("accepts 'ttl' on a kind: cache dataSource where the backend caches (node)", async () => {
    const loom = await loomFrom(`
      system S {
        subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
        storage pg { type: postgres }
        storage r  { type: redis }
        resource cState { for: C, kind: state, use: pg }
        resource cCache { for: C, kind: cache, use: r, ttl: 1m }
        deployable api {
          platform: node, contexts: [C],
          dataSources: [cState, cCache], port: 3000
          serves: none
}
      }
    
language Domain { term A { plural: As } }
`);
    const errors = validateLoomModel(loom).filter((d) => d.code === "loom.target-unsupported");
    expect(errors, JSON.stringify(errors)).toEqual([]);
  });

  it("does NOT warn when 'isolationLevel' is set on a kind: state resource (now wired through resolveWorkflowIsolation)", async () => {
    const loom = await loomFrom(`
      system S {
        subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
        storage pg { type: postgres }
        resource cState {
          for: C, kind: state, use: pg,
          isolationLevel: serializable
        }
        deployable api {
          platform: node, contexts: [C],
          dataSources: [cState], port: 3000
          serves: none
}
      }
    
language Domain { term A { plural: As } }
`);
    const warnings = validateLoomModel(loom).filter((d) => d.severity === "warning");
    expect(
      warnings.filter((d) => /isolationLevel/.test(d.message)),
      JSON.stringify(warnings),
    ).toEqual([]);
  });

  it("accepts a wired kind: cache dataSource with keyPrefix on every backend", async () => {
    const loom = await loomFrom(`
      system S {
        subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
        storage pg { type: postgres }
        storage r  { type: redis }
        resource cState { for: C, kind: state, use: pg }
        resource cCache { for: C, kind: cache, use: r, keyPrefix: "x:" }
        deployable api {
          platform: python, contexts: [C],
          dataSources: [cState, cCache], port: 3000
          serves: none
}
      }
    
language Domain { term A { plural: As } }
`);
    const errors = validateLoomModel(loom).filter((d) => d.code === "loom.target-unsupported");
    expect(errors, JSON.stringify(errors)).toEqual([]);
  });

  it("does NOT warn when only 'schema' / 'tablePrefix' are set (both are wired)", async () => {
    const loom = await loomFrom(`
      system S {
        subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
        storage pg { type: postgres }
        resource cState {
          for: C, kind: state, use: pg,
          schema: "custom", tablePrefix: "p_"
        }
        deployable api {
          platform: node, contexts: [C],
          dataSources: [cState], port: 3000
          serves: none
}
      }
    
language Domain { term A { plural: As } }
`);
    const warnings = validateLoomModel(loom).filter((d) => d.severity === "warning");
    expect(
      warnings.filter((d) => /sets '/.test(d.message)),
      JSON.stringify(warnings),
    ).toEqual([]);
  });

  // -------------------------------------------------------------------
  // DSL extensions: matches / check / private invariant.
  // -------------------------------------------------------------------
  describe("DSL extensions", () => {
    it("accepts a valid `string.matches(literal)` invariant", async () => {
      const { errors } = await parse(`
        context T {
          aggregate A {
            email: string
            invariant email.matches("^[^@]+@.+$")
          }
        }
      
language Domain { term A { plural: As } }
`);
      expect(errors).toEqual([]);
    });

    it("rejects a `matches` argument that is not a string literal", async () => {
      const { errors } = await parse(`
        context T {
          aggregate A {
            email: string
            pattern: string
            invariant email.matches(pattern)
          }
        }
      
language Domain { term A { plural: As } }
`);
      expect(errors.some((e) => /'matches' argument must be a string literal/.test(e))).toBe(true);
    });

    it("rejects a `matches` pattern that doesn't compile as a regex", async () => {
      const { errors } = await parse(`
        context T {
          aggregate A {
            email: string
            invariant email.matches("[invalid")
          }
        }
      
language Domain { term A { plural: As } }
`);
      expect(errors.some((e) => /not a valid regular expression/.test(e))).toBe(true);
    });

    it("accepts a property with a bool `check` clause", async () => {
      const { errors } = await parse(`
        context T {
          aggregate A {
            email: string check email.length <= 120
            derived display: string = email
          }
        }
      
language Domain { term A { plural: As } }
`);
      expect(errors).toEqual([]);
    });

    it("rejects a property `check` clause that doesn't type to bool", async () => {
      const { errors } = await parse(`
        context T {
          aggregate A {
            n: int check n + 1
          }
        }
      
language Domain { term A { plural: As } }
`);
      expect(errors.some((e) => /Property check on 'n'/.test(e) && /bool/.test(e))).toBe(true);
    });

    it("accepts `private invariant` (server-only opt-out)", async () => {
      const { errors } = await parse(`
        context T {
          aggregate A {
            email: string
            private invariant email.matches("^[^@]+@.+$")
          }
        }
      
language Domain { term A { plural: As } }
`);
      expect(errors).toEqual([]);
    });
  });

  describe("traceability", () => {
    it("accepts a well-formed requirement / solution / testCase", async () => {
      const { errors } = await parse(`
        requirement US-001 { type: UserStory  title: "Login"  status: InProgress  priority: 1 }
        requirement AC-001 parent US-001 { type: AcceptanceCriteria  title: "Valid creds" }
        system S {
          subdomain M { context C has handlers { aggregate A { operation go() {} } } }
        }
        solution SOL-001 for US-001 { title: "x"  entitles [ M.C.A.go ] }
        testCase TC-001 verifies AC-001 { title: "t"  covers [ M.C.A.go ] }
      
language Domain { term A { plural: As } }
`);
      expect(errors).toEqual([]);
    });

    it("flags missing required type/title, unknown keys, and bad enum values", async () => {
      const { errors } = await parse(`
        requirement R1 { status: Nope }
        requirement R2 { type: Bogus  title: 5  foo: 1 }
      `);
      expect(errors.some((e) => /missing the required 'type'/.test(e))).toBe(true);
      expect(errors.some((e) => /missing the required 'title'/.test(e))).toBe(true);
      expect(errors.some((e) => /status must be one of/.test(e))).toBe(true);
      expect(errors.some((e) => /type must be one of/.test(e))).toBe(true);
      expect(errors.some((e) => /title must be a string literal/.test(e))).toBe(true);
      expect(errors.some((e) => /Unknown requirement property 'foo'/.test(e))).toBe(true);
    });

    it("flags a cyclic parent chain", async () => {
      const { errors } = await parse(`
        requirement A parent B { type: UserStory  title: "a" }
        requirement B parent A { type: UserStory  title: "b" }
      `);
      expect(errors.some((e) => /cyclic parent chain/.test(e))).toBe(true);
    });

    it("rejects an unresolved code reference", async () => {
      const { errors } = await parse(`
        requirement US-001 { type: UserStory  title: "x" }
        system S { subdomain M { context C has handlers { aggregate A { operation go() {} } } } }
        solution SOL-001 for US-001 { entitles [ M.C.A.missing ] }
      
language Domain { term A { plural: As } }
`);
      expect(errors.some((e) => /missing/.test(e))).toBe(true);
    });
  });
});
