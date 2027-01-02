// ---------------------------------------------------------------------------
// `Timeline(of: <entries>)` — the entity audit trail, cross-frontend render gate.
//
// Consumes the `AuditEntry[]` a backend serves at `GET /<agg>/{id}/history`
// (docs/audit.md).  Native `<ol>`/`<li>`/`<time>`/`<dl>` on every frontend —
// no design-pack component, no client state — so this asserts the markup
// through the real generators rather than an emitter unit.
//
// The HEEx arm is the one that matters most: Phoenix serves the history
// endpoint too, so a LiveView page without a Timeline would be a silent
// degradation.  It is implemented, not waived.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { designClauseFor, platformSource } from "../../fixtures/corpus/backends.js";

/** A hand-written page rendering the trail.  The entries are bound as page
 *  state rather than fetched, so this gate exercises the PRIMITIVE without also
 *  depending on the API-client `history()` method (which is a separate piece —
 *  the frontend clients iterate `finds`, and `historyFind` sits beside it). */
const selfHosted = (frontend: string): boolean =>
  frontend === "elixir" || frontend === "feliz" || frontend === "flutter";

const timelineSystem = (frontend: string): string => `
  system TimelineDemo {
    subdomain Ordering {
      context Ordering has handlers {
        aggregate Order is changeAudited has crud {
          reference: string
          quantity: int
          derived display: string = reference
        }
      }
    }
    ui Web {
      ${selfHosted(frontend) ? "" : `framework: ${frontend}`}
      area Ordering {
        page History {
          route: "/history"
          state { entries: string[] }
          body: Stack {
            Timeline { of: entries, testid: "order-history" }
          }
        }
      }
    }
    storage primary { type: postgres }
    resource orderingState { for: Ordering, kind: state, use: primary }
    deployable api {
      platform: ${platformSource(frontend === "elixir" ? "elixir" : "node")}, contexts: [Ordering], resources: [orderingState], port: 3000
      ${frontend === "elixir" ? "ui: Web" : ""}, serves: none
    }
    ${
      frontend === "elixir"
        ? // Phoenix SELF-HOSTS its ui: it owns the contexts directly and
          // `targets:` is a validator error on it (the same spa-vs-self split
          // `render-degradation.test.ts` documents).
          ""
        : `deployable web { platform: ${selfHosted(frontend) ? frontend : "web"}${designClauseFor(frontend)}, targets: api, ui: Web, port: 3001 }`
    }
  }
`;

const allFiles = (files: Map<string, string>): string => {
  let all = "";
  for (const content of files.values()) all += `\n${content}`;
  return all;
};

describe("Timeline — ordered-list markup on every JSX frontend", () => {
  it.each([
    ["react", "app-timeline"],
    ["vue", "app-timeline"],
    ["svelte", "app-timeline"],
    ["angular", "app-timeline"],
  ])("%s renders an <ol> of entries", async (frontend, cls) => {
    const out = allFiles(await generateSystemFiles(timelineSystem(frontend)));
    expect(out).toContain(cls);
    // A timeline IS an ordered list — the semantics come from the element, not
    // from ARIA bolted onto a <div>.
    expect(out).toMatch(/<ol[^>]*app-timeline/);
    expect(out).toContain("app-timeline-entry");
    // Each entry surfaces what changed, when, and (when recorded) by whom.
    expect(out).toContain("app-timeline-changes");
    expect(out).toContain("app-timeline-actor");
    expect(out).toContain("order-history");
  });

  it("guards the in-flight list on react — the query has not resolved on first render", async () => {
    const out = allFiles(await generateSystemFiles(timelineSystem("react")));
    // An unguarded `.map` throws before the response lands.
    expect(out).toMatch(/<Timeline entries=\{\([^}]*\?\? \[\]\)\}/);
  });

  it("keys entries by auditId and changes by field", async () => {
    const out = allFiles(await generateSystemFiles(timelineSystem("react")));
    expect(out).toContain("key={entry.auditId}");
    expect(out).toContain("key={change.field}");
  });

  it("renders an entry header even when its changes list is empty", async () => {
    const out = allFiles(await generateSystemFiles(timelineSystem("react")));
    // A command that touched only diff-excluded fields still happened, and
    // "someone ran it at 14:02" is information.  So the `changes` <dl> is
    // conditional, the <li> is not.
    expect(out).toContain("if (shown.length === 0) return null;");
    expect(out).toMatch(/<li[^>]*app-timeline-entry/);
  });
});
