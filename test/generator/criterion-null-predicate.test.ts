// F-039 — `== null` / `!= null` in a criterion is a null TEST, not a comparison.
//
//     criterion OpenSteps()   of Stage = answeredAt == null
//     criterion ClosedSteps() of Stage = answeredAt != null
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
import { generateSystemFiles } from "../_helpers/generate.js";
import { withPlurals } from "../_helpers/plurals.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const SOURCE = (platform: string) => `
  system NullFilter {
    subdomain S {
      context C has handlers {
        aggregate Stage has crud {
          label: string
          answeredAt: datetime?
          derived display: string = label
        }
        criterion OpenSteps() of Stage = answeredAt == null
        criterion ClosedSteps() of Stage = answeredAt != null
        retrieval PendingSteps() of Stage { where OpenSteps() sort: [label asc] }
        retrieval DoneSteps() of Stage { where ClosedSteps() sort: [label asc] }
      }
    }
    storage primary { type: postgres }
    resource st { for: C, kind: state, use: primary }
    deployable api { platform: ${platformSource(platform)} contexts: [C] dataSources: [st] port: 3000  serves: none }
  }
`;

describe("F-039 — a null test in a criterion", () => {
  it("node: emits drizzle `isNull` / `isNotNull`, never `eq(col, null)`", async () => {
    const files = await generateSystemFiles(withPlurals(SOURCE("node")));
    const repo = files.get("api/c/stage.repository.ts")!;

    expect(repo).toContain("const openStepsCriterion = () => isNull(schema.stages.answeredAt);");
    expect(repo).toContain(
      "const closedStepsCriterion = () => isNotNull(schema.stages.answeredAt);",
    );
    // The TS2769 / silent-empty-set spellings.
    expect(repo).not.toContain("eq(schema.stages.answeredAt, null)");
    expect(repo).not.toContain("ne(schema.stages.answeredAt, null)");
    // The operators have to be imported, or the fix trades one compile error
    // for another.
    expect(repo).toMatch(/import \{[^}]*\bisNull\b[^}]*\} from "drizzle-orm";/);
    expect(repo).toMatch(/import \{[^}]*\bisNotNull\b[^}]*\} from "drizzle-orm";/);
  });

  it("node: an ordinary comparison against a VALUE still lowers to `eq`", async () => {
    const files = await generateSystemFiles(
      withPlurals(`
      system Ord {
        subdomain S {
          context C has handlers {
            aggregate Stage is optimisticallyConcurrent, has crud {
              label: string
              derived display: string = label
            }
            criterion Named() of Stage = label == "x"
            retrieval NamedSteps() of Stage { where Named() sort: [label asc] }
          }
        }
        storage primary { type: postgres }
        resource st { for: C, kind: state, use: primary }
        deployable api { platform: node contexts: [C] dataSources: [st] port: 3000   serves: none
}
      }
    `),
    );
    const repo = files.get("api/c/stage.repository.ts")!;
    expect(repo).toContain('eq(schema.stages.label, "x")');
  });
});
