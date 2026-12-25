// M-T4.8 slice 4 — the Python/FastAPI typed in-system api client.
//
// Sibling of `test/generator/typescript/api-client.test.ts`; same contract,
// Python idiom.  The properties pinned here are the ones that would silently
// break the "cannot drift from the callee" guarantee, plus the three defects
// the real toolchain (`uv sync` + ruff + `mypy --strict`) caught that no
// vitest-tier assertion would have:
//
//   1. httpx imported but never declared as a dependency,
//   2. a foreign aggregate id branded but never IMPORTED (Python names each
//      import explicitly; Hono namespace-imports `* as Ids` and so was blind),
//   3. multi-arg operation bodies serializing only the first argument.

import { describe, expect, it } from "vitest";
import { resourceEnvUrlVar } from "../../../src/util/resource-env.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { pyFile, pyHas } from "../../_helpers/python-layout.js";

async function emit(src: string) {
  return generateSystemFiles(src);
}

/** `create(orderId: <T>)` — the param type is the knob: `Order id` is the
 *  canonical cross-service shape, `string` the plain one. */
function system(paramType: string): string {
  return `
system Acme {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, has crud { code: string  status: string }
    }
  }
  subdomain Fulfilment {
    context Shipping {
      response ShipmentResponse { orderCode: string  status: string  rowVersion: int }
      aggregate Shipment is optimisticallyConcurrent, has crud { orderCode: string  status: string }
      command CreateShipment { orderCode: string  status: string }
      commandHandler CreateShipment(cmd: CreateShipment): Shipment id {
        let o = Shipment.create(orderCode: cmd.orderCode, status: cmd.status)
        return o.id
      }

      workflow fulfil {
        create(orderId: ${paramType}) {
          let o = orders.getOrderById(orderId)
          send CreateShipment { orderCode: o.code, status: "Pending" }
        }
      }
    }
  }
  api OrdersApi has routes(of: Sales)
  storage primary { type: postgres }
  resource ordersState   { for: Orders,   kind: state, use: primary }
  resource shippingState { for: Shipping, kind: state, use: primary }
  resource orders        { for: Shipping, kind: api,   use: OrdersApi }
  deployable ordersSvc {
    platform: node   contexts: [Orders]   dataSources: [ordersState] serves: OrdersApi port: 3000
  }
  deployable shippingSvc {
    platform: python contexts: [Shipping] dataSources: [shippingState, orders] port: 3001
    serves: none
}
}

language Domain { term Order { plural: Orders } term Shipment { plural: Shipments } }
`;
}

async function client(paramType = "string"): Promise<string> {
  const files = await emit(system(paramType));
  return pyFile(files, "shipping_svc/app/resources/api_clients.py") ?? "";
}

/** A callee whose aggregate carries an OPTIONAL `File` field (F7).  The field
 *  crosses into the CALLER as a `FileRef` annotation in the response model —
 *  a name the caller neither spelled once nor imported.  The object-store
 *  wiring is the callee's (`loom.file-field-needs-object-storage` demands it);
 *  the caller binds none, which is exactly the case that used to leave
 *  `app/domain/file_ref.py` unemitted. */
function fileSystem(): string {
  return `
system Acme {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, has crud { code: string  status: string  spec: File? }
    }
  }
  subdomain Fulfilment {
    context Shipping {
      aggregate Shipment is optimisticallyConcurrent, has crud { orderCode: string  status: string }
      command CreateShipment { orderCode: string  status: string }
      commandHandler CreateShipment(cmd: CreateShipment): Shipment id {
        let o = Shipment.create(orderCode: cmd.orderCode, status: cmd.status)
        return o.id
      }

      workflow fulfil {
        create(orderId: string) {
          let o = orders.getOrderById(orderId)
          send CreateShipment { orderCode: o.code, status: "Pending" }
        }
      }
      response ShipmentResponse { orderCode: string, status: string, rowVersion: int }
    }
  }
  api OrdersApi has routes(of: Sales)
  storage primary { type: postgres }
  storage blobs   { type: localDisk }
  resource ordersState   { for: Orders,   kind: state, use: primary }
  resource ordersFiles   { for: Orders,   kind: objectStore, use: blobs }
  resource shippingState { for: Shipping, kind: state, use: primary }
  resource orders        { for: Shipping, kind: api,   use: OrdersApi }
  deployable ordersSvc {
    platform: node   contexts: [Orders]   dataSources: [ordersState, ordersFiles] serves: OrdersApi port: 3000
  }
  deployable shippingSvc {
    platform: python contexts: [Shipping] dataSources: [shippingState, orders] port: 3001
    serves: none
}
}

language Domain { term Order { plural: Orders } term Shipment { plural: Shipments } }
`;
}

describe("Python typed in-system api client", () => {
  it("reads its base URL from the same env seam compose injects", async () => {
    expect(await client()).toContain(`os.environ.get("${resourceEnvUrlVar("orders")}"`);
  });

  it("emits the callee's ABSOLUTE path, quoting path params", async () => {
    const src = await client();
    // `/api/...`, not the callee's router-relative fragment.
    expect(src).toContain('f"/api/orders/{quote(str(id), safe="")}"');
  });

  it("validates the response with a pydantic model of the callee's wire shape", async () => {
    const src = await client();
    expect(src).toContain("class OrderResponse(BaseModel):");
    expect(src).toMatch(/class OrderResponse\(BaseModel\):[\s\S]*code: str/);
    expect(src).toMatch(
      // A bare `int`, NOT the routes' `Int32`: the api client has its own type
      // table and emits standalone models with no `wire_models` import. The
      // int4 bound is the SERVER's to enforce; a client-side copy would buy
      // nothing and drag the alias into a module that imports nothing else.
      /class OrderResponse\(BaseModel\):[\s\S]*\brow_version: int/,
    );
    // The callee answers in wire names: a multi-word field validates through
    // its camel alias (without it, every response fails with
    // `row_version Field required`).
    expect(src).toContain('row_version: int = Field(alias="rowVersion")');
    expect(src).toContain("from pydantic import BaseModel, Field");
    // The pydantic twin of zod's `.parse` — a real runtime check, not a cast.
    expect(src).toContain("return OrderResponse.model_validate(response.json())");
  });

  it("sends EVERY body argument of a multi-arg operation", async () => {
    const src = await client();
    expect(src).toContain('json={"code": code, "status": status}');
    expect(src).toContain("async def orders_update_order(id: str, code: str, status: str)");
  });

  it("raises a status-carrying error rather than collapsing failures", async () => {
    const src = await client();
    expect(src).toContain("class RemoteCallError(Exception):");
    expect(src).toContain('raise RemoteCallError("orders", "getOrderById", response.status_code)');
  });

  it("declares httpx, which the sourceType adapter never reaches for an api binding", async () => {
    // An api-bound resource has no `storage`, so the restApi ResourceAdapter —
    // which is where `httpx` is normally declared — is skipped by design.
    // Without this the emitted client imports a package the project does not
    // depend on and `mypy --strict` fails on the missing stub.
    const files = await emit(system("string"));
    expect(files.get("shipping_svc/pyproject.toml") ?? "").toContain("httpx");
  });

  it("wires the call site and its import into the workflow routes", async () => {
    const files = await emit(system("string"));
    const routes = pyFile(files, "shipping_svc/app/http/workflow_routes.py") ?? "";
    expect(routes).toContain(
      "from app.platform.resources.api_clients import orders_get_order_by_id",
    );
    expect(routes).toContain("(await orders_get_order_by_id(order_id))");
  });

  it("IMPORTS a foreign aggregate id, not just brands it", async () => {
    // Two halves, and emitting the brand is only the first.  Python names each
    // import explicitly, so a branded-but-unimported `OrderId` still fails
    // `mypy` / ruff F821 on the canonical `create(orderId: Order id)` shape.
    const files = await emit(system("Orders.Order id"));
    expect(pyFile(files, "shipping_svc/app/domain/ids.py") ?? "").toContain(
      'OrderId = NewType("OrderId"',
    );
    expect(pyFile(files, "shipping_svc/app/http/workflow_routes.py") ?? "").toContain(
      "from app.kernel.ids import OrderId",
    );
  });

  it("exposes ONLY the operations the SERVING deployable mounts", async () => {
    // `api OrdersApi has routes(of: Sales)` names a SUBDOMAIN, and `ordersSvc` hosts its
    // only context, Orders, so it mounts only the Order routes.  Emitting client functions for the Shipping operations
    // would compile clean and 404 at runtime, which is the precise failure this
    // feature exists to prevent.  Scoping is `servedContextsFor`, shared by all
    // five backends because each previously had its own wrong copy.
    const src = await client();
    expect(src).not.toMatch(/Shipment/);
  });

  it("spells an optional `File` field's annotation ONCE (F7)", async () => {
    // Optionality arrives on two channels — `WireField.optional` AND an
    // `optional`-wrapped `TypeIR` that `renderPyType` already suffixes — and
    // the model used to apply both: `spec: FileRef | None | None`, which
    // pydantic cannot build.  Asserting the ABSENCE of the doubled suffix is
    // the half that can see a regression; a `toContain` on the good spelling
    // matches the bad one too.
    const files = await emit(fileSystem());
    const src = pyFile(files, "shipping_svc/app/resources/api_clients.py") ?? "";
    expect(src).toContain("    spec: FileRef | None\n");
    expect(src).not.toContain("| None | None");
  });

  it("IMPORTS FileRef, and emits the module the import resolves to (F7)", async () => {
    // `FileRef` is an undefined name at import time without both halves: the
    // `from app.kernel.file_ref import FileRef` line, and the module itself —
    // which was previously emitted only when a LOCAL aggregate declared a File
    // field, and this caller declares none.
    const files = await emit(fileSystem());
    const src = pyFile(files, "shipping_svc/app/resources/api_clients.py") ?? "";
    expect(src).toContain("from app.kernel.file_ref import FileRef");
    expect(pyFile(files, "shipping_svc/app/domain/file_ref.py") ?? "").toContain(
      "class FileRef(TypedDict):",
    );
  });

  it("does NOT give the caller /files routes it has no object store for (F7)", async () => {
    // The shared TypedDict is all the caller needs.  Mounting the upload
    // endpoints would need an objectStore dataSource it never binds.
    const files = await emit(fileSystem());
    expect(pyHas(files, "shipping_svc/app/http/files_routes.py")).toBe(false);
    expect(files.get("shipping_svc/pyproject.toml") ?? "").not.toContain("python-multipart");
  });

  it("leaves a File-free client's imports untouched", async () => {
    // The import rides a predicate over what the module actually wrote, so a
    // client with no File-typed wire field stays byte-identical.
    expect(await client()).not.toContain("file_ref");
  });

  it("emits no client module for a deployable that binds no api", async () => {
    const files = await emit(system("string"));
    expect(pyHas(files, "orders_svc/app/resources/api_clients.py")).toBe(false);
  });
});
