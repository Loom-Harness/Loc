// ---------------------------------------------------------------------------
// Java backend — domain-layer emission (slice S3 of
// https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/java-backend-implementation.md): ids, enums, value objects,
// events, aggregate roots + parts.  The same fixture compiles under
// `mvn compile` in the opt-in LOOM_JAVA_BUILD suite; these unit tests pin
// the emitted Java shape.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { javaFile } from "../../_helpers/java-layout.js";

const SRC = `
system Shop {
  subdomain Sales {
    context Orders {
      enum Status { pending, confirmed, shipped }
      valueobject Address {
        city: string
        zip: string
        invariant zip.length > 0
      }
      event OrderConfirmed { order: Order id, at: datetime }
      aggregate Order {
        code: string
        status: Status
        shipTo: Address
        notes: string?
        total: money
        placedAt: datetime
        contains lineItems: LineItem[]

        entity LineItem {
          sku: string
          qty: int
          price: money
          invariant qty > 0
        }

        derived itemCount: int = lineItems.count
        derived lineTotal: money = lineItems.sum(i => i.price)
        invariant code.length > 0
        function isMutable(): bool = status == pending

        operation confirm() {
          precondition isMutable()
          precondition lineItems.count > 0
          status := confirmed
          emit OrderConfirmed { order: id, at: now() }
        }

        operation addItem(sku: string, qty: int, price: money) {
          precondition qty > 0
          lineItems += LineItem { sku: sku, qty: qty, price: price }
        }
      }
      repository Orders for Order { }
    }
  }
  api OrdersApi from Sales
  storage primary { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primary }
  deployable shopApi {
    platform: java
    contexts: [Orders]
    dataSources: [ordersState]
    serves: OrdersApi
    port: 8081
  }
}
`;

const ROOT = "shop_api/src/main/java/com/loom/shopapi";

async function javaFiles(): Promise<Map<string, string>> {
  return generateSystemFiles(SRC);
}

describe("java generator — domain layer (S3)", () => {
  it("emits the typed id record with a newId factory", async () => {
    const id = javaFile((await javaFiles()), `${ROOT}/domain/ids/OrderId.java`)!;
    expect(id).toContain("public record OrderId(UUID value) implements Serializable {");
    expect(id).toContain("import com.fasterxml.uuid.Generators;");
    expect(id).toContain("return new OrderId(Generators.timeBasedEpochGenerator().generate());");
  });

  it("emits enums with DSL-cased constants (wire parity)", async () => {
    const status = javaFile((await javaFiles()), `${ROOT}/domain/enums/Status.java`)!;
    expect(status).toContain("public enum Status {");
    expect(status).toContain("    pending,");
    expect(status).toContain("    shipped");
  });

  it("emits value objects as records running invariants in the compact constructor", async () => {
    const vo = javaFile((await javaFiles()), `${ROOT}/domain/valueobjects/Address.java`)!;
    expect(vo).toContain("@ValueObject");
    expect(vo).toContain("public record Address(String city, String zip) {");
    // Compact-constructor scope: bare params, not `this.` (unassignable there).
    expect(vo).toContain(
      // M-T5.1 — a DomainException subclass the advice answers with an errors[] entry.
      'if (!(((int) zip.codePoints().count()) > 0)) throw new ValueObjectInvariantException("Address", "Invalid value", "field.rule");',
    );
  });

  it("emits events as records implementing the DomainEvent marker", async () => {
    const ev = javaFile((await javaFiles()), `${ROOT}/domain/events/OrderConfirmed.java`)!;
    expect(ev).toContain("@org.jmolecules.event.annotation.DomainEvent");
    expect(ev).toContain(
      "public record OrderConfirmed(OrderId order, Instant at) implements DomainEvent {",
    );
  });

  it("emits the aggregate root with fields, accessors, derived, and the create factory", async () => {
    const order = javaFile((await javaFiles()), `${ROOT}/features/orders/Order.java`)!;
    expect(order).toContain("@org.jmolecules.ddd.annotation.AggregateRoot");
    expect(order).toContain("public class Order {");
    expect(order).toContain("    OrderId id;");
    expect(order).toContain("    List<LineItem> lineItems = new ArrayList<>();");
    expect(order).toContain(
      "    private final transient List<DomainEvent> _domainEvents = new ArrayList<>();",
    );
    // Record-style accessors; collection accessors defensive-copy.
    expect(order).toContain("public OrderId id() {");
    expect(order).toContain("return List.copyOf(lineItems);");
    // Derived: typed-sum reduction resolved from the part's declared field type.
    expect(order).toContain(
      "return this.lineItems.stream().map(i -> i.price()).reduce(BigDecimal.ZERO, BigDecimal::add);",
    );
    // Public create factory mints the id then asserts invariants.
    expect(order).toContain(
      "public static Order create(String code, Status status, Address shipTo, String notes, BigDecimal total, Instant placedAt) {",
    );
    expect(order).toContain("e.id = OrderId.newId();");
    expect(order).toContain("e._assertInvariants();");
  });

  it("renders operation bodies: preconditions, assignment, emit in declared event order", async () => {
    const order = javaFile((await javaFiles()), `${ROOT}/features/orders/Order.java`)!;
    expect(order).toContain(
      'if (!(this.isMutable())) throw new DomainException("Business rule violated", DomainException.Kind.PRECONDITION);',
    );
    expect(order).toContain("this.status = Status.confirmed;");
    expect(order).toContain("this._domainEvents.add(new OrderConfirmed(this.id, Instant.now()));");
    // Mutating ops re-assert invariants on exit.
    expect(order).toContain("this._assertInvariants();");
  });

  it("emits parts with parentId + the positional _create factory the `new <Part>` arm targets", async () => {
    const files = await javaFiles();
    const item = javaFile(files, `${ROOT}/features/orders/LineItem.java`)!;
    expect(item).toContain("@org.jmolecules.ddd.annotation.Entity");
    expect(item).toContain("    OrderId parentId;");
    expect(item).toContain(
      "public static LineItem _create(OrderId parentId, String sku, int qty, BigDecimal price) {",
    );
    expect(item).toContain("p.id = LineItemId.newId();");
    // The aggregate's addItem routes through it.
    const order = javaFile(files, `${ROOT}/features/orders/Order.java`)!;
    expect(order).toContain("this.lineItems.add(LineItem._create(this.id, sku, qty, price));");
  });

  it("emits shared exception types in the kernel and no package markers", async () => {
    const files = await javaFiles();
    expect(javaFile(files, `${ROOT}/domain/common/DomainException.java`)).toContain(
      "public class DomainException extends RuntimeException {",
    );
    expect(javaFile(files, `${ROOT}/domain/common/ForbiddenException.java`)).toContain(
      "public class ForbiddenException extends RuntimeException {",
    );
    // Imports name each type, so no `_Namespace` marker is emitted to anchor a
    // wildcard import.
    expect([...files.keys()].some((k) => k.endsWith("/_Namespace.java"))).toBe(false);
  });
});
