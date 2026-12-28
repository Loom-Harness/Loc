// RS-3 · No persistence-internal columns leak to the wire — cross-backend, static.
//
// The response body a backend serves must be exactly its `wireShape` — never
// framework/storage bookkeeping the ORM adds under the hood. The canonical
// offender is auto-stamped timestamps: the Elixir backend adds
// `timestamps(type: :utc_datetime)` to every Ecto schema, so `inserted_at` /
// `updated_at` are real DB columns that must NOT appear in the JSON.
//
// This is the exact §14 regression (#1628): the vanilla serializer used
// `Map.from_struct(record)`, which dragged the Ecto timestamps into the wire
// body. The fix routes serialization through a `wireShape`-driven map. The bug
// compiled green and passed the structural OpenAPI parity diff (the leaked keys
// simply weren't in the spec being compared) — a T0 static gate against the
// emitted wire-serialization site is what catches it per-PR.
//
// Anchored to each backend's RESPONSE site, NOT the DB schema: the guarantee
// is that no framework bookkeeping reaches the wire. The leak signature is deliberately the framework-timestamp tokens
// (`inserted_at`/`updated_at` + their camel wire forms) — NOT `createdAt`,
// which is a legal *declared* field and also collides with .NET's
// `CreatedAtAction` routing helper.

import { describe, expect, it } from "vitest";
import { anyFile } from "../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

/** A plain aggregate — no declared timestamp field. */
function system(platform: string): string {
  return `
system S {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order { code: string  region: string }
    }
  }
  api OrdersApi has routes(of: Sales)
  storage pg { type: postgres }
  resource s { for: Orders, kind: state, use: pg }
  deployable d {
    platform: ${platformSource(platform)}
    contexts: [Orders]
    dataSources: [s]
    serves: OrdersApi
    port: 4000
  }
}
language Domain { term Order { plural: Orders } }
`;
}

type Backend = {
  platform: string;
  /** The emitted files that fix the wire response body. */
  files: readonly string[];
  /** Must appear: a declared wire field, proving we're at the wire site (not a
   *  vacuous pass if the file/serializer moved). */
  present: RegExp;
};

const BACKENDS: Backend[] = [
  {
    // The serializer, and the schema the routes declare.
    platform: "node",
    files: ["d/orders/order.wire.ts", "d/orders-api/order.routes.ts"],
    present: /code/,
  },
  { platform: "python", files: ["d/app/orders_api/orders.py"], present: /code/ },
  {
    platform: "dotnet",
    files: ["d/Application/Orders/Responses/OrderResponses.cs"],
    present: /\bCode\b/,
  },
  {
    platform: "java",
    files: ["d/src/main/java/com/loom/d/features/orders/OrderResponse.java"],
    present: /code/i,
  },
  {
    // The §14 site: `defp serialize(record)` builds the wire map explicitly.
    platform: "elixir",
    files: ["d/lib/d_web/orders_api/order_controller.ex"],
    present: /"code"/,
  },
];

/** The framework-timestamp leak signature (Ecto `timestamps()` + camel wire
 *  forms). Not `createdAt`/`created_at` — a declared temporal field is legal. */
const LEAK = /inserted_at|updated_at|insertedAt|updatedAt/;

describe("RS-3 · no persistence-internal columns leak to the wire (static, all backends)", () => {
  for (const b of BACKENDS) {
    it(`${b.platform}: wire response carries only declared fields`, async () => {
      const files = await generateSystemFiles(system(b.platform));
      for (const file of b.files) {
        const src = anyFile(files, file);
        expect(src, `expected ${file} in the generated ${b.platform} project`).toBeDefined();
        expect(src, `${b.platform}: wire site ${file} missing declared field`).toMatch(b.present);
        expect(
          LEAK.test(src ?? ""),
          `${b.platform}: framework timestamp leaked into the wire response (${file}) — RS-3 regression, cf §14/#1628`,
        ).toBe(false);
      }
    });
  }
});
