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
    context Crm {
      aggregate Customer {
        active: bool
        region: string
        name: string
        score: int
        operation deactivate() { active := false }
      }
      repository Customers for Customer { }

      event RegionDeactivated { region: string, at: datetime }

      criterion ActiveCustomer of Customer = active
      criterion InRegion(rgn: string) of Customer = region == rgn
      criterion HighScore(min: int) of Customer = score >= min

      retrieval ByRegion(rgn: string) of Customer {
        where: InRegion(rgn)
        sort:  [name asc]
      }
      retrieval ActiveHighScorers(min: int) of Customer {
        where: ActiveCustomer && HighScore(min)
        sort:  [score desc, name asc]
      }

      workflow deactivateRegion {
        create(rgn: string) {
          let matched = Customers.all(ByRegion(rgn))
          for c in matched {
            c.deactivate()
          }
          emit RegionDeactivated { region: rgn, at: now() }
        }
      }

      workflow deactivateTopOfRegion {
        create(rgn: string) {
          let top = Customers.all(ByRegion(rgn), page: { offset: 1, limit: 5 })
          for c in top {
            c.deactivate()
          }
        }
      }
    }
  }
  api CrmApi from Sales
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

describe("java generator — reified criteria (Specification factories)", () => {
  it("emits one <Agg>Criteria class with a static Specification factory per criterion", async () => {
    const crit = javaFile((await files()), `${ROOT}/domain/criteria/CustomerCriteria.java`)!;
    expect(crit).toContain("public final class CustomerCriteria {");
    expect(crit).toContain("import org.springframework.data.jpa.domain.Specification;");
    expect(crit).toContain("    public static Specification<Customer> ActiveCustomer() {");
    expect(crit).toContain("    public static Specification<Customer> InRegion(String rgn) {");
    expect(crit).toContain("    public static Specification<Customer> HighScore(int min) {");
  });

  it("renders predicate bodies through CriteriaBuilder with typed root.get witnesses", async () => {
    const crit = javaFile((await files()), `${ROOT}/domain/criteria/CustomerCriteria.java`)!;
    expect(crit).toContain('(root, query, cb) -> cb.isTrue(root.<Boolean>get("active"))');
    expect(crit).toContain('(root, query, cb) -> cb.equal(root.<String>get("region"), rgn)');
    expect(crit).toContain(
      '(root, query, cb) -> cb.greaterThanOrEqualTo(root.<Integer>get("score"), min)',
    );
  });
});

describe("java generator — retrieval repository surface", () => {
  it("adds a run<Retrieval> method per retrieval to the domain port", async () => {
    const port = javaFile((await files()), `${ROOT}/features/customers/CustomerRepository.java`)!;
    expect(port).toContain("    List<Customer> runByRegion(String rgn);");
    expect(port).toContain("    List<Customer> runActiveHighScorers(int min);");
  });

  it("reified retrieval (exact criterion ref) rides JpaSpecificationExecutor + Sort", async () => {
    const files_ = await files();
    const jpa = javaFile(files_, `${ROOT}/features/customers/CustomerJpaRepository.java`)!;
    expect(jpa).toContain(
      "extends JpaRepository<Customer, CustomerId>, JpaSpecificationExecutor<Customer>",
    );
    const impl = javaFile(files_, `${ROOT}/features/customers/CustomerRepositoryImpl.java`)!;
    expect(impl).toContain(
      'var result = jpa.findAll(CustomerCriteria.InRegion(rgn).and((root, query, cb) -> { query.orderBy(java.util.List.of(cb.asc(((org.hibernate.query.criteria.HibernateCriteriaBuilder) cb).collate(root.get("name").as(String.class), "ucs_basic")), cb.asc(root.get("id")))); return null; }), Sort.unsorted());',
    );
    expect(impl).toContain("import com.loom.crmapi.domain.criteria.CustomerCriteria;");
  });

  it("composed retrieval falls back to a @Query JPQL with order by", async () => {
    const jpa = javaFile((await files()), `${ROOT}/features/customers/CustomerJpaRepository.java`)!;
    expect(jpa).toContain(
      '@Query("select e from Customer e where e.active and e.score >= :min order by e.score desc, collate(e.name as ucs_basic) asc, e.id asc")',
    );
    expect(jpa).toContain(
      '    List<Customer> runActiveHighScorers(@Param("min") int min, Pageable pageable);',
    );
  });
});

describe("java generator — paged Repo.run (offset/limit overloads)", () => {
  it("adds an `(…, Integer offset, Integer limit)` overload per retrieval to the port", async () => {
    const port = javaFile((await files()), `${ROOT}/features/customers/CustomerRepository.java`)!;
    expect(port).toContain(
      "    List<Customer> runByRegion(String rgn, Integer offset, Integer limit);",
    );
    expect(port).toContain(
      "    List<Customer> runActiveHighScorers(int min, Integer offset, Integer limit);",
    );
  });

  it("reified paged run rides findAll(spec, OffsetLimitPageRequest).getContent()", async () => {
    const impl = javaFile((await files()), `${ROOT}/features/customers/CustomerRepositoryImpl.java`)!;
    expect(impl).toContain(
      'var result = jpa.findAll(CustomerCriteria.InRegion(rgn).and((root, query, cb) -> { query.orderBy(java.util.List.of(cb.asc(((org.hibernate.query.criteria.HibernateCriteriaBuilder) cb).collate(root.get("name").as(String.class), "ucs_basic")), cb.asc(root.get("id")))); return null; }), new OffsetLimitPageRequest(offset, limit, Sort.unsorted())).getContent();',
    );
    expect(impl).toContain(
      "import com.loom.crmapi.platform.persistence.OffsetLimitPageRequest;",
    );
  });

  it("JPQL retrieval takes a trailing Pageable; bare run passes Pageable.unpaged()", async () => {
    const files_ = await files();
    const jpa = javaFile(files_, `${ROOT}/features/customers/CustomerJpaRepository.java`)!;
    expect(jpa).toContain(
      'List<Customer> runActiveHighScorers(@Param("min") int min, Pageable pageable);',
    );
    const impl = javaFile(files_, `${ROOT}/features/customers/CustomerRepositoryImpl.java`)!;
    expect(impl).toContain("var result = jpa.runActiveHighScorers(min, Pageable.unpaged());");
    expect(impl).toContain(
      "var result = jpa.runActiveHighScorers(min, new OffsetLimitPageRequest(offset, limit, Sort.unsorted()));",
    );
  });

  it("emits the OffsetLimitPageRequest Pageable once per project", async () => {
    const pageable = (await files()).get(
      `${ROOT}/infrastructure/persistence/OffsetLimitPageRequest.java`,
    )!;
    expect(pageable).toContain("public final class OffsetLimitPageRequest implements Pageable {");
    expect(pageable).toContain("this.limit = limit == null ? Integer.MAX_VALUE : limit;");
  });
});

describe("java generator — workflow Repo.run + for loop", () => {
  it("lowers repo-run to the port retrieval call and for-each to an enhanced for with saves", async () => {
    const wf = javaFile((await files()), `${ROOT}/application/workflows/CrmWorkflows.java`)!;
    expect(wf).toContain("        var matched = customersRepository.runByRegion(rgn);");
    expect(wf).toContain("        for (var c : matched) {");
    expect(wf).toContain("            c.deactivate();");
    expect(wf).toContain("            customersRepository.save(c);");
  });

  it("lowers a paged repo-run to the offset/limit overload", async () => {
    const wf = javaFile((await files()), `${ROOT}/application/workflows/CrmWorkflows.java`)!;
    expect(wf).toContain("        var top = customersRepository.runByRegion(rgn, 1, 5);");
  });

  it("workflow-level emit constructs the event record (declared field order), logs and PUBLISHES it after the saves", async () => {
    const wf = javaFile((await files()), `${ROOT}/application/workflows/CrmWorkflows.java`)!;
    // M-T4.3 item 6: collected, then published once the saves ran — inside the
    // service's @Transactional, so the AFTER_COMMIT reactors see it post-commit.
    expect(wf).toContain("__events.add(new RegionDeactivated(rgn, Instant.now()));");
    expect(wf).toContain(
      '                CatalogLog.event("event_dispatched", "info", "event_type", __ev.getClass().getSimpleName());\n                eventPublisher.publishEvent(__ev);',
    );
    expect(wf).toContain("import com.loom.crmapi.platform.config.CatalogLog;");
    expect(wf).toContain("import com.loom.crmapi.domain.events.RegionDeactivated;");
  });
});
