// ---------------------------------------------------------------------------
// Java backend — persistence emission (slice S4 of
// https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/java-backend-implementation.md): JPA annotations bound to the
// MigrationsIR-derived schema, the repository triple (domain port /
// Spring Data interface with @Query JPQL / impl), Flyway migration files,
// and the single-containment fail-fast gate.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { buildLoomModel } from "../../_helpers/ir.js";
import { javaFile } from "../../_helpers/java-layout.js";

const SRC = `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      enum Status { pending, confirmed }
      valueObject Address {
        city: string
        zip: string
      }
      aggregate Order is optimisticallyConcurrent {
        code: string
        status: Status
        shipTo: Address
        total: money
        customer: Customer id
        tagIds: Tag id[]
        contains lineItems: LineItem[]
        entity LineItem {
          sku: string
          qty: int
        }
      }
      aggregate Customer is optimisticallyConcurrent { name: string }
      aggregate Tag is optimisticallyConcurrent { label: string }
      criterion OrdersByCode(code: string) of Order = this.code == code
      query ListByCode { code: string }
      queryHandler ListByCode(q: ListByCode): Order paged {
        let r = Order.all(OrdersByCode(q.code))
        return r
      }
      criterion OrdersConfirmed of Order = this.status == confirmed
      query ListConfirmed { }
      queryHandler ListConfirmed(q: ListConfirmed): Order paged {
        let r = Order.all(OrdersConfirmed())
        return r
      }
      criterion OrdersInCity(city: string) of Order = this.shipTo.city == city
      query ListInCity { city: string }
      queryHandler ListInCity(q: ListInCity): Order paged {
        let r = Order.all(OrdersInCity(q.city))
        return r
      }
    }
  }
  api OrdersApi has routes(of: Sales)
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

async function files(): Promise<Map<string, string>> {
  return generateSystemFiles(SRC);
}

describe("java generator — repository triple (S4)", () => {
  it("Spring Data interface renders the paged criterion reads as @Query JPQL", async () => {
    const jpa = javaFile(await files(), `${ROOT}/features/orders/OrderJpaRepository.java`)!;
    expect(jpa).toContain(
      // A criterion is reified as a Specification, so the interface also
      // extends the Specification executor.
      "public interface OrderJpaRepository extends JpaRepository<Order, OrderId>, JpaSpecificationExecutor<Order> {",
    );
    expect(jpa).toContain('@Query("select e from Order e where e.code = :code")');
    // Enum literal — fully qualified, as JPQL requires.
    expect(jpa).toContain(
      '@Query("select e from Order e where e.status = com.loom.shopapi.orders.domain.Status.confirmed")',
    );
    // VO sub-column navigates the embedded path.
    expect(jpa).toContain('@Query("select e from Order e where e.shipTo.city = :city")');
    expect(jpa).toContain(
      'Page<Order> pageOrdersByCode(@Param("code") String code, Pageable pageable);',
    );
  });
});

describe("java validator — single-containment gate (S4)", () => {
  it("accepts a root-declared non-collection containment (mapped since the @OneToOne slice)", async () => {
    const loom = await buildLoomModel(`
      system S {
        subdomain Core {
          context People has handlers {
            aggregate Person is optimisticallyConcurrent {
              name: string
              contains profile: Profile
              entity Profile { bio: string }
            }
          }
        }
        api PeopleApi has routes(of: Core)
        storage primary { type: postgres }
        resource peopleState { for: People, kind: state, use: primary }
        deployable api {
          platform: java
          contexts: [People]
          dataSources: [peopleState]
          serves: PeopleApi
          port: 8081
        }
      }
    `);
    const diags = validateLoomModel(loom);
    expect(diags.some((d) => d.code === "loom.java-single-containment-unsupported")).toBe(false);
  });
});
