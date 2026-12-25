// Gate for D-DOCUMENT-AXIS (docs/decisions).
// Saving-shape capability validator (D-DOCUMENT-AXIS).  An aggregate's
// effective `shape: …` must be one the hosting backend can emit today:
// .NET / Hono / elixir (vanilla) do all three (relational / embedded /
// document).  The check turns an unsupported combination into a hard error
// instead of silently emitting relational.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

async function shapeErrors(source: string): Promise<string[]> {
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter(
      (d) =>
        d.severity === "error" && d.message.includes("can only") && d.message.includes("shape("),
    )
    .map((d) => d.message);
}

function sys(platform: string, shape: string): string {
  const layout = shape ? `, shape: { Cart: ${shape} }` : "";
  return `
system Shop {
  subdomain Sales {
    context Shop {
      aggregate Cart { total: int }
    }
  }
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg${layout} }
  deployable api { platform: ${platformSource(platform)}, contexts: [Shop], dataSources: [shopState], port: 4000, serves: none }
}
`;
}

describe("saving-shape capability validation", () => {
  it("accepts shape: document / shape: embedded on a dotnet deployable", async () => {
    expect(await shapeErrors(sys("dotnet", "document"))).toEqual([]);
    expect(await shapeErrors(sys("dotnet", "embedded"))).toEqual([]);
  });

  it("accepts shape: document / shape: embedded on a hono deployable", async () => {
    expect(await shapeErrors(sys("node", "document"))).toEqual([]);
    expect(await shapeErrors(sys("node", "embedded"))).toEqual([]);
  });

  it("accepts shape: document on an elixir (vanilla) deployable (DEBT-07)", async () => {
    const src = `
system Shop {
  subdomain Sales {
    context Shop has handlers {
      aggregate Cart is optimisticallyConcurrent, has crud { total: int }
    }
  }
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg, shape: { Cart: document } }
  deployable api { platform: elixir design: coreComponents, contexts: [Shop], dataSources: [shopState], port: 4000, serves: none
}
}
`;
    expect(await shapeErrors(src)).toEqual([]);
  });

  it("accepts shape: embedded on an elixir (vanilla) deployable (embeds_many)", async () => {
    expect(await shapeErrors(sys("elixir", "embedded"))).toEqual([]);
  });

  it("accepts the default (relational) shape on every backend, incl. elixir", async () => {
    expect(await shapeErrors(sys("elixir", ""))).toEqual([]);
    expect(await shapeErrors(sys("elixir", "relational"))).toEqual([]);
  });
});

describe("vanilla shape: document scalar find/op scope (DEBT-07)", () => {
  async function docScopeErrors(source: string): Promise<string[]> {
    const { model } = await parseString(source, { validate: false });
    return validateLoomModel(enrichLoomModel(lowerModel(model)))
      .filter((d) => d.severity === "error" && d.code === "loom.vanilla-document-unsupported")
      .map((d) => d.message);
  }

  it("accepts a scalar custom find on a vanilla document aggregate", async () => {
    const src = `
system Shop {
  subdomain Sales {
    context Shop has handlers {
      aggregate Cart is optimisticallyConcurrent, has crud {
        reference: string
      }
      criterion CartsByReference(reference: string) of Cart = this.reference == reference
    }
  }
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg, shape: { Cart: document } }
  deployable api { platform: elixir design: coreComponents, contexts: [Shop], dataSources: [shopState], port: 4000, serves: none
}
}
`;
    expect(await docScopeErrors(src)).toEqual([]);
  });

  it("accepts a scalar named operation on a vanilla document aggregate", async () => {
    const src = `
system Shop {
  subdomain Sales {
    context Shop has handlers {
      aggregate Cart is optimisticallyConcurrent, has crud {
        total: int
        operation bump() { total := total + 1 }
      }
    }
  }
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg, shape: { Cart: document } }
  deployable api { platform: elixir design: coreComponents, contexts: [Shop], dataSources: [shopState], port: 4000, serves: none
}
}
`;
    expect(await docScopeErrors(src)).toEqual([]);
  });

  it("accepts a RETURNING operation on a vanilla document aggregate", async () => {
    const src = `
system Shop {
  subdomain Sales {
    context Shop has handlers {
      error TooMany { message: string }
      aggregate Cart is optimisticallyConcurrent, has crud {
        total: int
        operation bump(): Cart or TooMany {
          precondition total < 10
          total := total + 1
        }
      }
    }
  }
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg, shape: { Cart: document } }
  deployable api { platform: elixir design: coreComponents, contexts: [Shop], dataSources: [shopState], port: 4000, serves: none
}
}
`;
    expect(await docScopeErrors(src)).toEqual([]);
  });

  it("accepts a value-object-subfield read + function call on a vanilla document aggregate", async () => {
    const src = `
system Shop {
  subdomain Sales {
    context Shop has handlers {
      valueObject Cost { amount: int  currency: string }
      aggregate Cart is optimisticallyConcurrent, has crud {
        price: Cost
        total: int
        function affordable(): bool = price.amount < 100
        operation discount() {
          precondition affordable()
          total := total - price.amount
        }
      }
      criterion CartsPricey of Cart = this.price.amount > 100
    }
  }
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg, shape: { Cart: document } }
  deployable api { platform: elixir design: coreComponents, contexts: [Shop], dataSources: [shopState], port: 4000, serves: none
}
}
`;
    expect(await docScopeErrors(src)).toEqual([]);
  });

  it("accepts a CONTAINMENT mutation (`lines += Part{…}`) on a vanilla document aggregate (Route A)", async () => {
    const src = `
system Shop {
  subdomain Sales {
    context Shop has handlers {
      aggregate Order is optimisticallyConcurrent, has crud {
        reference: string
        contains lines: OrderLine[]
        entity OrderLine { sku: string  qty: int }
        operation addLine(sku: string, qty: int) {
          lines += OrderLine { sku: sku, qty: qty }
        }
      }
    }
  }
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg, shape: { Order: document } }
  deployable api { platform: elixir design: coreComponents, contexts: [Shop], dataSources: [shopState], port: 4000, serves: none
}
}
`;
    expect(await docScopeErrors(src)).toEqual([]);
  });

  it("accepts an AUDITED named operation on a vanilla document aggregate (Route A slice 4e)", async () => {
    const src = `
system Shop {
  subdomain Sales {
    context Shop has handlers {
      aggregate Cart is changeAudited, optimisticallyConcurrent, has crud {
        total: int
        operation bump() { total := total + 1 }
      }
    }
  }
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg, shape: { Cart: document } }
  deployable api { platform: elixir design: coreComponents, contexts: [Shop], dataSources: [shopState], port: 4000, serves: none
}
}
`;
    expect(await docScopeErrors(src)).toEqual([]);
  });

  it("accepts an AUDITED RETURNING operation on a vanilla document aggregate (Route A slice 4f)", async () => {
    // Now that returning ops persist (#1774), an audited returning op records its
    // audit row inside the persist transaction — no longer gated.
    const src = `
system Shop {
  subdomain Sales {
    context Shop has handlers {
      error TooMany { }
      aggregate Cart is changeAudited, optimisticallyConcurrent, has crud {
        total: int
        operation bump(): Cart or TooMany {
          precondition total < 10
          total := total + 1
        }
      }
    }
  }
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg, shape: { Cart: document } }
  deployable api { platform: elixir design: coreComponents, contexts: [Shop], dataSources: [shopState], port: 4000, serves: none
}
}
`;
    expect(await docScopeErrors(src)).toEqual([]);
  });

  it("accepts collection READS over the aggregate's own containment / scalar array", async () => {
    // Route A made a document containment a real `embeds_many` on the
    // `<Agg>.Data` embed and a scalar array an `{:array, _}` field, so by the
    // time an op body runs both are ordinary Elixir lists and the shared
    // collection-op renderers work verbatim (`Enum.sum(Enum.map(record.lines,
    // fn l -> l.qty end))`).  The gate refused every collection method until
    // long after that became true.
    const src = `
system Shop {
  subdomain Sales {
    context Shop has handlers {
      aggregate Order is optimisticallyConcurrent, has crud {
        total: int
        tags: string[]
        contains lines: OrderLine[]
        entity OrderLine { sku: string  qty: int }
        operation retotal() { total := lines.sum(l => l.qty) }
        operation recount() { total := lines.count }
        operation bulk() {
          precondition lines.any(l => l.qty > 10)
          precondition tags.contains("bulk")
          total := total + 1
        }
      }
    }
  }
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg, shape: { Order: document } }
  deployable api { platform: elixir design: coreComponents, contexts: [Shop], dataSources: [shopState], port: 4000, serves: none
}
}
`;
    expect(await docScopeErrors(src)).toEqual([]);
  });

  it("still rejects a collection op over a REFERENCE collection (`X id[]`)", async () => {
    // The narrowing above admits IN-MEMORY lists only.  A reference collection
    // is resolved through a `many_to_many` join table on the relational path,
    // and a jsonb blob has no join to resolve — so this stays a coded refusal
    // rather than a mis-emit against ids that were never dereferenced.
    const src = `
system Shop {
  subdomain Sales {
    context Shop has handlers {
      aggregate Tag is optimisticallyConcurrent, has crud { label: string }
      aggregate Order is optimisticallyConcurrent, has crud {
        total: int
        tagIds: Tag id[]
        operation count() { total := tagIds.count }
        operation weigh() { total := tagIds.filter(t => t != null).count }
      }
    }
  }
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg, shape: { Tag: relational, Order: document } }
  deployable api { platform: elixir design: coreComponents, contexts: [Shop], dataSources: [shopState], port: 4000, serves: none
}
}
`;
    const errs = await docScopeErrors(src);
    expect(errs.length).toBe(1);
    expect(errs[0]).toContain("weigh");
  });

  it("ACCEPTS a derived read in a document operation body (M-T6.35, wave C2 2a)", async () => {
    // This used to assert the opposite.  A `derived` has no stored `data` key,
    // which is what the refusal was reasoning from — but the emitter never
    // needed one: `render-expr.ts`'s `this-derived` arm INLINES the derived's
    // defining expression, because an Elixir struct carries no computed field
    // either (#1765).  So the read is emittable exactly when the referenced
    // derived's OWN expression is, which is what the gate now asks.
    const src = `
system Shop {
  subdomain Sales {
    context Shop has handlers {
      aggregate Cart is optimisticallyConcurrent, has crud {
        total: int
        derived doubled: int = total * 2
        operation sync() { total := doubled }
      }
    }
  }
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg, shape: { Cart: document } }
  deployable api { platform: elixir design: coreComponents, contexts: [Shop], dataSources: [shopState], port: 4000, serves: none
}
}
`;
    expect(await docScopeErrors(src)).toEqual([]);
  });

  it("accepts a PAGED custom find on a vanilla document aggregate (Route A slice 4c)", async () => {
    const src = `
system Shop {
  subdomain Sales {
    context Shop has handlers {
      aggregate Cart is optimisticallyConcurrent, has crud {
        reference: string
      }
      criterion CartsByRef(reference: string) of Cart = this.reference == reference
    }
  }
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg, shape: { Cart: document } }
  deployable api { platform: elixir design: coreComponents, contexts: [Shop], dataSources: [shopState], port: 4000, serves: none
}
}
`;
    expect(await docScopeErrors(src)).toEqual([]);
  });

  it("accepts a UNION-returning custom find on a vanilla document aggregate (Route A slice 4d)", async () => {
    const src = `
system Shop {
  subdomain Sales {
    context Shop has handlers {
      error NotFound { }
      aggregate Cart is optimisticallyConcurrent, has crud {
        reference: string
      }
      criterion CartsByRef(reference: string) of Cart = this.reference == reference
    }
  }
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg, shape: { Cart: document } }
  deployable api { platform: elixir design: coreComponents, contexts: [Shop], dataSources: [shopState], port: 4000, serves: none
}
}
`;
    expect(await docScopeErrors(src)).toEqual([]);
  });

  it("accepts a CRUD-only vanilla document aggregate", async () => {
    const src = `
system Shop {
  subdomain Sales {
    context Shop has handlers {
      aggregate Cart is optimisticallyConcurrent, has crud { reference: string }
    }
  }
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg, shape: { Cart: document } }
  deployable api { platform: elixir design: coreComponents, contexts: [Shop], dataSources: [shopState], port: 4000, serves: none
}
}
`;
    expect(await docScopeErrors(src)).toEqual([]);
  });

  // M-T6.35 / M-T6.2 §12 (wave C2 packet 2a) — the residue's "derived read"
  // clause.  A `derived` has no stored `data` key, which is why the gate
  // refused it; but `render-expr.ts` INLINES a `this-derived` read (an Elixir
  // struct carries no computed field either — #1765), so the read is emittable
  // exactly when the referenced derived's OWN expression is.  Both directions
  // are pinned, because "accept everything" would be the same silent hole with
  // the opposite sign.
  const docDerived = (body: string): string => `
system Shop {
  subdomain Sales {
    context Shop {
      aggregate Cart has crud {
        qty: int
        unitPrice: int
${body}
      }
    }
  }
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg, shape: { Cart: document } }
  deployable api { platform: elixir design: coreComponents, contexts: [Shop], dataSources: [shopState], port: 4000, serves: none }
}
`;

  it("accepts a document op guard reading a derived CHAIN — the read inlines", async () => {
    const src = docDerived(`        derived subtotal: int = qty * unitPrice
        derived doubled: int = subtotal + subtotal
        operation bump() {
          precondition doubled >= 0
          qty := qty + 1
        }`);
    expect(await docScopeErrors(src)).toEqual([]);
  });

  it("still refuses a document op reading a derived whose OWN body is unsupported", async () => {
    // A value-object METHOD call needs the loaded VO struct the jsonb blob
    // stores as a bare map, so `docExprUnsupported` refuses it — and therefore
    // the derived that calls it, and the op that reads THAT derived, stay
    // refused rather than inlining an expression the emitter cannot render.
    // Without the recursion this is exactly where "accept every derived" would
    // become the same silent hole with the opposite sign.
    const src = `
system Shop {
  subdomain Sales {
    context Shop has handlers {
      valueObject Cost {
        amount: int
        currency: string
        function caption(): string = currency
      }
      aggregate Cart is optimisticallyConcurrent, has crud {
        qty: int
        price: Cost
        derived tag: string = price.caption()
        derived shout: string = tag + "!"
        operation bump() {
          precondition shout != ""
          qty := qty + 1
        }
      }
    }
  }
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg, shape: { Cart: document } }
  deployable api { platform: elixir design: coreComponents, contexts: [Shop], dataSources: [shopState], port: 4000, serves: none
}
}
`;
    const errs = await docScopeErrors(src);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toContain("bump");
  });
});
