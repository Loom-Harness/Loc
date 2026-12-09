// F-039 — `== null` / `!= null` in a criterion is a null TEST, not a comparison.
//
//     criterion OpenSteps()   of Step = answeredAt == null
//     criterion ClosedSteps() of Step = answeredAt != null
//
// is the canonical "still open" / "already answered" filter.  The node backend
// lowered it through the ordinary comparison arm — `eq(col, null)` /
// `ne(col, null)` — which is wrong twice:
//
//   1. drizzle types `eq` as `(column, value)` with no `null` in the value
//      union, so the emitted repository does not compile (TS2769, "Argument of
//      type 'null' is not assignable to parameter of type 'SQLWrapper | Date'").
//   2. more seriously, SQL `col = NULL` evaluates to UNKNOWN, never TRUE.  On a
//      driver that accepts the bind, the criterion silently matches NOTHING —
//      a filter that quietly returns the empty set, which is worse than a
//      build error because nothing reports it.
//
// The other four backends were already right, each in its own spelling, and
// this suite pins all five together so the node fix cannot regress alone.

import { describe, expect, it } from "vitest";
import { dotnetFile } from "../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { javaFile } from "../_helpers/java-layout.js";
import { pyFile } from "../_helpers/python-layout.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const SOURCE = (platform: string) => `
  system NullFilter {
    subdomain S {
      context C {
        aggregate Step with crudish {
          label: string
          answeredAt: datetime?
          derived display: string = label
        }
        repository Steps for Step { }
        criterion OpenSteps() of Step = answeredAt == null
        criterion ClosedSteps() of Step = answeredAt != null
        retrieval PendingSteps() of Step { where: OpenSteps() sort: [label asc] }
        retrieval DoneSteps() of Step { where: ClosedSteps() sort: [label asc] }
      }
    }
    storage primary { type: postgres }
    resource st { for: C, kind: state, use: primary }
    deployable api { platform: ${platformSource(platform)} contexts: [C] dataSources: [st] port: 3000 }
  }
`;

describe("F-039 — a null test in a criterion", () => {
  it("node: emits drizzle `isNull` / `isNotNull`, never `eq(col, null)`", async () => {
    const files = await generateSystemFiles(SOURCE("node"));
    const repo = files.get("api/c/step.repository.ts")!;

    expect(repo).toContain("const openStepsCriterion = () => isNull(schema.steps.answeredAt);");
    expect(repo).toContain(
      "const closedStepsCriterion = () => isNotNull(schema.steps.answeredAt);",
    );
    // The TS2769 / silent-empty-set spellings.
    expect(repo).not.toContain("eq(schema.steps.answeredAt, null)");
    expect(repo).not.toContain("ne(schema.steps.answeredAt, null)");
    // The operators have to be imported, or the fix trades one compile error
    // for another.
    expect(repo).toMatch(/import \{[^}]*\bisNull\b[^}]*\} from "drizzle-orm";/);
    expect(repo).toMatch(/import \{[^}]*\bisNotNull\b[^}]*\} from "drizzle-orm";/);
  });

  it("node: an ordinary comparison against a VALUE still lowers to `eq`", async () => {
    const files = await generateSystemFiles(`
      system Ord {
        subdomain S {
          context C {
            aggregate Step with crudish {
              label: string
              derived display: string = label
            }
            repository Steps for Step { }
            criterion Named() of Step = label == "x"
            retrieval NamedSteps() of Step { where: Named() sort: [label asc] }
          }
        }
        storage primary { type: postgres }
        resource st { for: C, kind: state, use: primary }
        deployable api { platform: node contexts: [C] dataSources: [st] port: 3000 }
      }
    `);
    const repo = files.get("api/c/step.repository.ts")!;
    expect(repo).toContain('eq(schema.steps.label, "x")');
  });

  it("java: JPA `cb.isNull` / `cb.isNotNull`", async () => {
    const files = await generateSystemFiles(SOURCE("java"));
    const criteria = javaFile(
      files,
      "api/src/main/java/com/loom/api/domain/criteria/StepCriteria.java",
    )!;
    expect(criteria).toContain('cb.isNull(root.<Instant>get("answeredAt"))');
    expect(criteria).toContain('cb.isNotNull(root.<Instant>get("answeredAt"))');
  });

  it("elixir: Ecto `is_nil` / `not is_nil`", async () => {
    const files = await generateSystemFiles(SOURCE("elixir"));
    const open = files.get("api/lib/api/c/retrievals/pending_steps.ex")!;
    const closed = files.get("api/lib/api/c/retrievals/done_steps.ex")!;
    expect(open).toContain("where: is_nil(record.answered_at)");
    expect(closed).toContain("where: not is_nil(record.answered_at)");
  });

  it("python: SQLAlchemy's `.is_(None)` / `.is_not(None)` (which render IS [NOT] NULL)", async () => {
    const files = await generateSystemFiles(SOURCE("python"));
    const repo = pyFile(files, "api/app/db/repositories/step_repository.py")!;
    // `.is_(None)`, not `== None`: both build `IS NULL` (SQLAlchemy overloads
    // `__eq__` on a column), but the explicit method needs no E711 waiver and
    // cannot be mistaken for the `is None` that would compare the COLUMN
    // OBJECT and yield a constant `False`.  This assertion previously expected
    // the `== None` spelling; `main` moved to the explicit one.
    expect(repo).toContain("StepRow.answered_at.is_(None)");
    expect(repo).toContain("StepRow.answered_at.is_not(None)");
  });

  it("dotnet: `== null` inside the EF expression tree (translated to IS NULL)", async () => {
    const files = await generateSystemFiles(SOURCE("dotnet"));
    const open = dotnetFile(files, "api/Domain/Criteria/OpenStepsCriterion.cs")!;
    const closed = dotnetFile(files, "api/Domain/Criteria/ClosedStepsCriterion.cs")!;
    expect(open).toContain("candidate => candidate.AnsweredAt == null");
    expect(closed).toContain("candidate => candidate.AnsweredAt != null");
  });
});
