// A2 string batch of the scalar-intrinsic catalogue (https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/stdlib.md)
// on the Java/Spring backend — in-memory rendering in derived bodies,
// JPQL rendering for the queryable rows (toUpper/toLower) in a
// criterion position (the paged `queryHandler`'s `@Query`), and the Criteria/Specification path for a
// reified criterion.  Catalogue rows in src/util/intrinsics.ts; Java
// snippets in render-expr.ts (JAVA_INTRINSIC_RENDERERS), render-jpql.ts
// (JPQL_INTRINSIC_SQL), render-criteria.ts (JAVA_CRITERIA_INTRINSICS).
// Sibling of the trim pilot (intrinsic-trim.test.ts).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { parseString } from "../../_helpers/parse.js";
import { javaFile } from "../../_helpers/java-layout.js";

const SRC = `
system Shop {
  subdomain Sales {
    context Catalog {
      aggregate Product {
        name: string
        derived slug: string = name.trim().toLower()
      }
      repository Products for Product { }
      criterion ProductsByNameCi(q: string) of Product = this.name.toLower() == q
      queryHandler ListByNameCi(q: string): Product paged {
        let r = Products.all(ProductsByNameCi(q))
        return r
      }
    }
  }
  api CatalogApi from Sales
  storage primary { type: postgres }
  resource catalogState { for: Catalog, kind: state, use: primary }
  deployable shopApi {
    platform: java
    contexts: [Catalog]
    dataSources: [catalogState]
    serves: CatalogApi
    port: 8081
  }
}
`;

const ROOT = "shop_api/src/main/java/com/loom/shopapi";

describe("java generator — string intrinsics batch (stdlib A2)", () => {
  it("parses + validates cleanly (chained trim().toLower(), queryable where)", async () => {
    const { errors } = await parseString(SRC);
    expect(errors).toEqual([]);
  });

  it("renders a chained trim().toLower() in-memory in the derived body", async () => {
    const files = await generateSystemFiles(SRC);
    const domain = javaFile(files, `${ROOT}/features/products/Product.java`)!;
    expect(domain).toContain("this.name.trim().toLowerCase(java.util.Locale.ROOT)");
  });

  it("renders toLower as JPQL lower() in the paged criterion read (column side)", async () => {
    const files = await generateSystemFiles(SRC);
    const jpa = javaFile(files, `${ROOT}/features/products/ProductJpaRepository.java`)!;
    expect(jpa).toContain('@Query("select e from Product e where lower(e.name) = :q")');
  });

  it("renders toUpper as JPQL upper() (value side too — works on parameters)", async () => {
    const src = SRC.replace(
      "of Product = this.name.toLower() == q",
      "of Product = this.name.toUpper() == q.toUpper()",
    );
    const { errors } = await parseString(src);
    expect(errors).toEqual([]);
    const files = await generateSystemFiles(src);
    const jpa = javaFile(files, `${ROOT}/features/products/ProductJpaRepository.java`)!;
    expect(jpa).toContain('@Query("select e from Product e where upper(e.name) = upper(:q)")');
  });

  it("renders toLower in a reified criterion Specification via cb.lower", async () => {
    const src = SRC.replace(
      "repository Products for Product {",
      `criterion NamedCi(q: string) of Product = name.toLower() == q
      repository Products for Product {`,
    );
    const { errors } = await parseString(src);
    expect(errors).toEqual([]);
    const files = await generateSystemFiles(src);
    const crit = javaFile(files, `${ROOT}/domain/criteria/ProductCriteria.java`)!;
    expect(crit).toContain('cb.equal(cb.lower(root.<String>get("name")), q)');
  });
});
