// Defaulted aggregate → parameterized create (canonical-create gate).
//
// A `with crudish` aggregate gets a canonical create parameterized by its
// create-input fields.  An explicit `= default` (`count = 0`,
// `label = "untitled"`) makes the field an *optional* create input — the
// default is applied at the wire boundary when the client omits it, so the
// field drops out of the request's required-set.  Each backend renders the
// default in its native slot: Hono zod `.default(…)`, .NET record `= …`,
// Phoenix Ecto `field ... default: ...`.
//
// The DOMAIN FACTORY applies it too, and that is the primary site: a default is
// a construction rule, so an omittable create input is optional on the factory
// and materializes its declared value there.  An in-process caller — a seed, a
// unit test, a sibling aggregate — can therefore omit it, which is what makes
// `test "an omitted default is applied at construction"` a real assertion
// rather than one the test emitter pre-satisfied by filling the argument.
//
// REST-create gate (symmetric with DELETE): the auto-derived `POST /<coll>`
// endpoint + request DTO + create command now require an EXPLICIT canonical
// `create` (`emitsRestCreate` → `canonicalCreate != null`), NOT mere
// `isConstructible`.  A bare constructible aggregate (no `create`, no
// `crudish`) still gets the DOMAIN factory (`Agg.create(...)` that seeds/tests
// call) but NO REST create surface — this file's fixtures therefore carry
// `with crudish` so the wire-level default assertions have a create route to
// land on.

import { describe, expect, it } from "vitest";
import { hasCreate, isConstructible } from "../../src/ir/enrich/wire-projection.js";
import { allAggregates } from "../../src/ir/types/loom-ir.js";
import { canonicalCreate, emitsRestCreate } from "../../src/ir/util/canonical-lifecycle.js";
import { buildLoomModel, generateSystemFiles } from "../_helpers/index.js";

const FIXTURE = `
system Demo {
  subdomain Shop {
    context Catalog {
      aggregate Counter with crudish {
        count: int = 0
        label: string = "untitled"
        operation bump() { count := count + 1 }
      }
      repository Counters for Counter { }
    }
  }
  api ShopApi from Shop
  storage primarySql { type: postgres }
  resource catalogState { for: Catalog, kind: state, use: primarySql }
  deployable honoApi    { platform: node           contexts: [Catalog] dataSources: [catalogState] serves: ShopApi port: 3000 }
  deployable dotnetApi  { platform: dotnet         contexts: [Catalog] dataSources: [catalogState] serves: ShopApi port: 8080 }
  deployable phoenixApi { platform: elixir contexts: [Catalog] dataSources: [catalogState] serves: ShopApi port: 4000 }
}
`;

// A BARE constructible aggregate — no `create`, no `crudish`.  Constructible
// (vacuous invariant set), so the DOMAIN factory is emitted, but it exposes NO
// REST create surface under the canonical-create gate.
const BARE_FIXTURE = `
system Demo {
  subdomain Shop {
    context Catalog {
      aggregate Counter {
        count: int = 0
        label: string = "untitled"
        operation bump() { count := count + 1 }
      }
      repository Counters for Counter { }
    }
  }
  api ShopApi from Shop
  storage primarySql { type: postgres }
  resource catalogState { for: Catalog, kind: state, use: primarySql }
  deployable honoApi    { platform: node           contexts: [Catalog] dataSources: [catalogState] serves: ShopApi port: 3000 }
}
`;

function findFile(files: Map<string, string>, pattern: RegExp): string | undefined {
  for (const [k, v] of files) if (pattern.test(k)) return v;
  return undefined;
}

describe("defaulted aggregate — parameterized create (invariant gate)", () => {
  it("crudish aggregate has a canonical create + REST create surface", async () => {
    const loom = await buildLoomModel(FIXTURE);
    const counter = allAggregates(loom).find((a) => a.name === "Counter")!;
    expect(canonicalCreate(counter) ?? null).not.toBe(null);
    expect(isConstructible(counter)).toBe(true);
    expect(hasCreate(counter)).toBe(true);
    expect(emitsRestCreate(counter)).toBe(true);
  });

  it("a bare constructible aggregate keeps the domain factory but exposes NO REST create", async () => {
    const loom = await buildLoomModel(BARE_FIXTURE);
    const counter = allAggregates(loom).find((a) => a.name === "Counter")!;
    // Constructible (no blocking invariant) — the domain `create(...)` factory
    // seeds/tests call is still emitted…
    expect(canonicalCreate(counter) ?? null).toBe(null);
    expect(isConstructible(counter)).toBe(true);
    expect(hasCreate(counter)).toBe(true);
    // …but the auto-derived REST create endpoint is gated on an explicit
    // canonical create, so it is suppressed.
    expect(emitsRestCreate(counter)).toBe(false);

    const files = await generateSystemFiles(BARE_FIXTURE);
    // No create request schema and no create-route factory call anywhere on the
    // http surface — wire records, the api router, the scaffolded handlers (the
    // only POST that remains is the `bump` operation endpoint, not a create).
    const http = [...files].filter(([p]) => p.startsWith("hono_api/http/"));
    expect(http.map(([p]) => p)).toContain("hono_api/http/catalog-dispatch.ts");
    for (const [, body] of http) {
      expect(body).not.toMatch(/CreateCounterRequest/);
      expect(body).not.toMatch(/Counter\.create\(/);
    }
    // The domain factory is still emitted for seeds/tests.
    const domain = findFile(files, /domain\/counter\.ts$/i)!;
    expect(domain).toMatch(/static create\(/);
  });

  it("Hono: defaulted fields become optional create input via zod `.default(…)`", async () => {
    const files = await generateSystemFiles(FIXTURE);
    const routes = findFile(files, /counter\.routes\.ts$/i)!;
    // Non-empty request schema carrying count + label (not the old `z.object({})`).
    expect(routes).toMatch(
      /CreateCounterRequest = z\.object\(\{[\s\S]*?count:[\s\S]*?label:[\s\S]*?\}\)\.openapi/,
    );
    // Each `= default` rides onto the wire as a zod `.default(…)`, so the
    // client may omit the field — it is no longer a required input.
    // The int32 bound + published format sit between the base type and the
    // default (F11), so the assertion pins the two ends rather than the whole
    // chain — what matters here is that the DEFAULT is still applied.
    expect(routes).toMatch(/count:\s*z\.number\(\)\.int\(\)[^\n]*\.default\(0\)/);
    expect(routes).toMatch(
      /label:\s*z\.string\(\)\.refine\(\(s: string\) => !s\.includes\("\\u0000"\)\)\.default\("untitled"\)/,
    );
    // The route still names every field — the wire has a value for each — and
    // the scaffolded create handler hands each one to the factory.
    const api = findFile(files, /hono_api\/http\/shopApi-routes\.ts$/)!;
    expect(api).toMatch(/const cmd = \{ count: body\.count, label: body\.label \};/);
    const dispatch = findFile(files, /hono_api\/http\/catalog-dispatch\.ts$/)!;
    expect(dispatch).toMatch(/Counter\.create\(\{ count: cmd\.count, label: cmd\.label \}\)/);
    // The DOMAIN factory now owns the default too: an omittable input is `?` and
    // materializes its declared value, so `Counter.create({})` is legal in-process
    // (a seed, a unit test, another aggregate) and applies 0 / "untitled".
    const domain = findFile(files, /domain\/counter\.ts$/i)!;
    expect(domain).toMatch(
      /static create\(input: \{ count\?: number; label\?: string \}\): Counter/,
    );
    expect(domain).toMatch(/count: input\.count \?\? 0/);
    expect(domain).toMatch(/label: input\.label \?\? "untitled"/);
  });

  it(".NET: defaulted fields become optional request params via record defaults", async () => {
    const files = await generateSystemFiles(FIXTURE);
    const dto = findFile(files, /Counters\/Requests\/CounterRequests\.cs$/)!;
    // Each `= default` becomes a record default value (dropping `[Required]`),
    // so STJ applies it when the field is omitted from the request.
    expect(dto).toMatch(
      /record CreateCounterRequest\(\s*int Count = 0,\s*\[NoNulChar\] string Label = "untitled"\s*\)/,
    );
    // The DOMAIN factory owns the default too — omittable params are nullable
    // with `= null` and the body applies the declared value, so an in-process
    // caller (seed, unit test, sibling aggregate) may omit them.
    const domain = findFile(files, /Domain\/Counters\/Counter\.cs$/)!;
    expect(domain).toMatch(
      /public static Counter Create\(int\? count = null, string\? label = null\)/,
    );
    expect(domain).toMatch(/e\.Count = count \?\? 0;/);
    expect(domain).toMatch(/e\.Label = label \?\? "untitled";/);
  });

  it("Phoenix: defaulted fields carry an Ecto `default:` so they are optional input", async () => {
    const files = await generateSystemFiles(FIXTURE);
    const schema = findFile(files, /counter\.ex$/i)!;
    // Ecto applies the schema default when the field is omitted from the
    // changeset, so it drops from the required-set — mirroring the Hono/.NET
    // wire shape.
    expect(schema).toMatch(/field :count, :integer, default: 0/);
    expect(schema).toMatch(/field :label, :string, default: "untitled"/);
  });
});

// B14: a `bool = true` create default must reach the wire.  The previous
// behaviour dropped EVERY bool default at the wire boundary and let each
// backend's hardcoded bool rule apply `.default(false)`, so an omitted
// `enabled` arrived `false` even though the source declared `= true`.  A
// `bool = false` masks the bug (it agrees with the hardcoded false), so this
// fixture asserts on `= true` (and a bare bool, which must STAY `false`).
const BOOL_FIXTURE = `
system Flags {
  subdomain D {
    context Settings {
      aggregate Toggle {
        label: string
        enabled: bool = true
        plain: bool
        create(label: string, enabled: bool, plain: bool) {
          label := label
          enabled := enabled
          plain := plain
        }
      }
      repository Toggles for Toggle { }
    }
  }
  api SettingsApi from D
  storage primarySql { type: postgres }
  resource settingsState { for: Settings, kind: state, use: primarySql }
  deployable honoApi   { platform: node   contexts: [Settings] dataSources: [settingsState] serves: SettingsApi port: 3000 }
  deployable dotnetApi { platform: dotnet contexts: [Settings] dataSources: [settingsState] serves: SettingsApi port: 8080 }
}
`;

describe("bool create default reaches the wire (B14)", () => {
  it("Hono: `bool = true` emits `.default(true)`, a bare bool stays `.default(false)`", async () => {
    const files = await generateSystemFiles(BOOL_FIXTURE);
    const routes = findFile(files, /toggle\.routes\.ts$/i)!;
    // UNCOERCED `z.boolean()`: `z.coerce.boolean()` is `Boolean(input)`, so it
    // accepts an omitted key as `false` — an implicit wire default that made the
    // update slot violate RS-26 and dropped the field from the served spec's
    // `required[]` (zod-to-openapi reads `isOptional()`).  JSON carries real
    // booleans, so a body has nothing to coerce; only query params keep it.
    expect(routes).toMatch(/enabled:\s*z\.boolean\(\)\.default\(true\)/);
    // No stale `.default(false)` slipped in front of the real default.
    expect(routes).not.toMatch(/enabled:\s*z\.boolean\(\)\.default\(false\)/);
    expect(routes).toMatch(/plain:\s*z\.boolean\(\)\.default\(false\)/);
    // (The update slot — where the coercion did the damage — is gated by
    // `test/conformance/create-input-default-parity.test.ts` against the
    // `field-defaults` corpus fixture; this aggregate declares no `update`.)
  });

  it(".NET: `bool = true` becomes a record default, sorted after required params", async () => {
    const files = await generateSystemFiles(BOOL_FIXTURE);
    const dto = findFile(files, /Toggles\/Requests\/ToggleRequests\.cs$/)!;
    // The defaulted param must trail the required ones (C# CS1737), and carry
    // the declared `= true` — not a silent `false`.
    expect(dto).toMatch(/bool Enabled = true/);
    expect(dto).not.toMatch(/bool Enabled = false/);
    // Optional (defaulted) param comes last; `Label`/`Plain` precede it.
    expect(dto).toMatch(
      /record CreateToggleRequest\([\s\S]*string Label[\s\S]*bool Plain[\s\S]*bool Enabled = true\)/,
    );
  });
});

const MONEY_FIXTURE = `
system Shop {
  subdomain D {
    context Carts {
      aggregate Cart with crudish {
        label: string
        total: money = 0.00
      }
      repository CartRepo for Cart { }
    }
  }
  api CartApi from D
  storage primarySql { type: postgres }
  resource cartState { for: Carts, kind: state, use: primarySql }
  deployable dotnetApi { platform: dotnet contexts: [Carts] dataSources: [cartState] serves: CartApi port: 8080 }
}
`;

describe("money create default on the .NET request record", () => {
  it("is a nullable wire string coalesced to the decimal default, never `string = 0.00m`", async () => {
    const files = await generateSystemFiles(MONEY_FIXTURE);
    const dto = findFile(files, /Carts\/Requests\/CartRequests\.cs$/)!;
    expect(dto).toMatch(/string\? Total = null/);
    expect(dto).not.toMatch(/Total = 0\.00m/);
    // `api CartApi from D` — the create route lives on the api controller.
    const ctrl = findFile(files, /Api\/CartApiRoutesController\.cs$/)!;
    expect(ctrl).toMatch(/request\.Total is null \? 0\.00m :/);
  });
});
