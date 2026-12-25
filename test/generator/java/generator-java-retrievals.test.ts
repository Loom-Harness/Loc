// ---------------------------------------------------------------------------
// Java backend — retrievals + reified criteria: the `<Agg>Criteria`
// Specification factories (java is the first backend consuming
// CriterionIR directly), the repository retrieval surface (reified →
// JpaSpecificationExecutor delegation with Sort; composed → @Query JPQL
// with order by), and the workflow `Repo.run` / `for` loop arms.
// Boot-verified end-to-end against Postgres via
// test/e2e/fixtures/java-build/retrieval.ddd.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { javaFile } from "../../_helpers/java-layout.js";

const SRC = `
system RetrievalShop {
  subdomain Sales {
    context Crm has handlers {
      aggregate Customer is optimisticallyConcurrent {
        active: bool
        region: string
        name: string
        score: int
        operation deactivate() { active := false }
      }

      event RegionDeactivated { region: string, at: datetime }

      criterion ActiveCustomer of Customer = active
      criterion InRegion(rgn: string) of Customer = region == rgn
      criterion HighScore(min: int) of Customer = score >= min

      retrieval ByRegion(rgn: string) of Customer {
        where InRegion(rgn)
        sort:  [name asc]
      }
      retrieval ActiveHighScorers(min: int) of Customer {
        where ActiveCustomer && HighScore(min)
        sort:  [score desc, name asc]
      }

      workflow deactivateRegion {
        create(rgn: string) {
          let matched = Customer.all(ByRegion(rgn))
          for c in matched {
            send DeactivateCustomerCommand { id: c.id }
          }
          emit RegionDeactivated { region: rgn, at: now() }
        }
      }

      workflow deactivateTopOfRegion {
        create(rgn: string) {
          let top = Customer.all(ByRegion(rgn), page: { offset: 1, limit: 5 })
          for c in top {
            send DeactivateCustomerCommand { id: c.id }
          }
        }
      }
    }
  }
  api CrmApi has routes(of: Sales)
  storage primary { type: postgres }
  resource crmState { for: Crm, kind: state, use: primary }
  deployable crmApi {
    platform: java
    contexts: [Crm]
    dataSources: [crmState]
    serves: CrmApi
    port: 8081
  }
}
`;

const ROOT = "crm_api/src/main/java/com/loom/crmapi";

async function files(): Promise<Map<string, string>> {
  return generateSystemFiles(SRC);
}

describe("java generator — retrieval repository surface", () => {
  it("reified retrieval (exact criterion ref) rides JpaSpecificationExecutor + Sort", async () => {
    const files_ = await files();
    const jpa = javaFile(files_, `${ROOT}/features/customers/CustomerJpaRepository.java`)!;
    expect(jpa).toContain(
      "extends JpaRepository<Customer, CustomerId>, JpaSpecificationExecutor<Customer>",
    );
    const impl = javaFile(files_, `${ROOT}/features/customers/CustomerRepositoryImpl.java`)!;
    expect(impl).toContain(
      'var result = jpa.findAll(CustomerCriteria.inRegion(rgn).and((root, query, cb) -> { query.orderBy(java.util.List.of(cb.asc(((org.hibernate.query.criteria.HibernateCriteriaBuilder) cb).collate(root.get("name").as(String.class), "ucs_basic")), cb.asc(root.get("id")))); return null; }), Sort.unsorted());',
    );
    expect(impl).toContain("import com.loom.crmapi.crm.domain.CustomerCriteria;");
  });
});

describe("java generator — paged Repo.run (offset/limit overloads)", () => {
  it("reified paged run rides findAll(spec, OffsetLimitPageRequest).getContent()", async () => {
    const impl = javaFile(await files(), `${ROOT}/features/customers/CustomerRepositoryImpl.java`)!;
    expect(impl).toContain(
      'var result = jpa.findAll(CustomerCriteria.inRegion(rgn).and((root, query, cb) -> { query.orderBy(java.util.List.of(cb.asc(((org.hibernate.query.criteria.HibernateCriteriaBuilder) cb).collate(root.get("name").as(String.class), "ucs_basic")), cb.asc(root.get("id")))); return null; }), new OffsetLimitPageRequest(offset, limit, Sort.unsorted())).getContent();',
    );
    expect(impl).toContain("import com.loom.crmapi.platform.persistence.OffsetLimitPageRequest;");
  });
});

describe("java generator — workflow Repo.run + for loop", () => {
  it("workflow-level emit constructs the event record (declared field order), logs and PUBLISHES it after the saves", async () => {
    const wf = javaFile(await files(), `${ROOT}/application/workflows/CrmWorkflows.java`)!;
    // M-T4.3 item 6: collected, then published once the saves ran — inside the
    // service's @Transactional, so the AFTER_COMMIT reactors see it post-commit.
    expect(wf).toContain("events.add(new RegionDeactivated(rgn, Instant.now()));");
    expect(wf).toContain(
      '                StructuredLog.event("event_dispatched", "info", "event_type", event.getClass().getSimpleName());\n                eventPublisher.publishEvent(event);',
    );
    expect(wf).toContain("import com.loom.crmapi.platform.config.StructuredLog;");
    expect(wf).toContain("import com.loom.crmapi.crm.domain.RegionDeactivated;");
  });
});
