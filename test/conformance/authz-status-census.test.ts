// M-T9.25 round 2, probe 2 — the 401/403 AUTHORIZATION-status arm census.
//
// Sweeps 1–4 of this mission censused the 4xx/5xx *domain* arms (422, 404, 409,
// the override ladder).  They all deferred the two AUTHENTICATION/AUTHORIZATION
// rungs — 401 (no credentials) and 403 (authenticated but unauthorized) —
// their runtime half is the behavioural tier's authorization pass.  The
// SOURCE-LEVEL emission census this file is does not need runtime at all — it reads the two arms out
// of generated output and asserts the five backends agree, the same shape as the
// sibling suites.
//
// The METHOD is the one this mission has earned four times: read GENERATED
// OUTPUT, never grep emitters, and assert PER FILE (a whole-output `toContain`
// went green against half-broken code in every sibling suite's history).  Every
// site below is a (file, regex-capturing-the-status-or-string) pair read off a
// real `generate system` emission.
//
// WHAT THE CENSUS FOUND — the arm family had never been censused, and it split:
//
//   * The 403 arm AGREES five-way — status 403, title "Forbidden", type
//     "about:blank", `application/problem+json`, and (for an OPERATION `requires`
//     gate) the identical detail "Forbidden: currentUser.level > 2".  This is the
//     positive census below (SITES_403 + OP_DETAIL).
//
//   * The 401 arm is a PROBLEM DOCUMENT ON NONE of the five, and diverges in two
//     shapes — JSON `{"error":"unauthorized"}` (node/python/elixir) vs plain-text
//     `unauthorized` (java/dotnet) — with `WWW-Authenticate` (an RFC 9110 §15.5.2
//     MUST) emitted NOWHERE.  This is the worst-shaped divergence a census can
//     find: the arm has no envelope to agree ON.  It is the subject of in-flight
//     #2500 (the runtime-boot fix), so it is pinned here as a RATCHETING WAIVER
//     rather than re-fixed — closing it must delete the waiver and move the arm
//     into SITES, the repo's no-stale-allowlist rule (WAIVER_401 below).
//
//   * The 403 DETAIL on a READ gate (`policy { read … requires … }`) names the
//     read it refuses, "Forbidden: find <read>", on all five — the by-id read
//     is "Forbidden: find byId".  The audit-history read is the derived read
//     `history`, so it carries "Forbidden: find history" on all five.

import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";
import { gateSites, type VariantId } from "../ir/authz-emitted-census.js";

/** One aggregate with BOTH an operation `requires` gate and a policy read gate
 *  (`policy { read Item requires … }`), under `auth: required`, so all three
 *  authz arms are emitted:
 *
 *    operation bump() requires …  → the 403 arm on a WRITE
 *    the by-id read (read gate)   → the 403 arm on a READ
 *    auth: required               → the 401 arm on every route
 *
 *  The context is fixed to `S` so elixir's domain module is a stable `s.ex`. */
const SOURCE = (platform: string) => `
system Census {
  user { id: string  level: int }
  auth { provider: keycloak  enforcement: opt }
  subdomain S {
    context S has handlers {
      aggregate Item has crud {
        name: string
        qty: int
        operation bump() requires currentUser.level > 2 {
          qty := qty + 1
        }
      }
      policy { read Item requires currentUser.level > 2 }
    }
  }
  api A has routes(of: S)
  storage pg { type: postgres }
  resource st { for: S, kind: state, use: pg }
  deployable api {
    platform: ${platformSource(platform)}
    contexts: [S]
    dataSources: [st]
    serves: A
    port: 8080
    auth: required
  }
}

language Domain { term Item { plural: Items } }
`;

const PLATFORMS = ["node", "dotnet", "java", "python", "elixir"] as const;
type Platform = (typeof PLATFORMS)[number];

/** Generated once per platform — the whole suite runs five system emissions. */
const emitted = new Map<Platform, Promise<Map<string, string>>>();
function emit(platform: Platform): Promise<Map<string, string>> {
  let p = emitted.get(platform);
  if (!p) {
    p = generateSystemFiles(SOURCE(platform));
    emitted.set(platform, p);
  }
  return p;
}

/** The ONE emitted file whose path ends with `suffix`.  Throws on a miss or an
 *  ambiguous match rather than returning undefined: a site whose file moved is a
 *  census that stopped covering it, which must FAIL, not silently skip. */
async function fileOf(platform: Platform, suffix: string): Promise<string> {
  const files = await emit(platform);
  const keys = dotnetPaths(files, suffix);
  expect(keys, `${platform}: expected exactly one emitted file ending "${suffix}"`).toHaveLength(1);
  return files.get(keys[0]!)!;
}

// ---------------------------------------------------------------------------
// POSITIVE — the 403 arm.  It agrees on all five, and this is the census that
// asserts it: status + title read off the Forbidden→problem producer arm, plus
// the envelope markers (`about:blank`, `application/problem+json`) that make it
// an RFC 7807 document and not a bare 403.
// ---------------------------------------------------------------------------

type Producer403 = {
  /** The file the Forbidden→problem producer arm lives in. */
  file: string;
  /** Capture group 1 = the emitted status.  Anchored on the Forbidden
   *  discriminator (exception class / handler) so a regex that matched the bare
   *  number could not tell a moved arm from a vanished one. */
  statusAt: RegExp;
  /** The router that must call into `file`, when the arm lives in a shared module. */
  mountedIn?: { file: string; call: string };
  /** A call `file` must make for its arm to reach `envelopeFile`. */
  producer?: string;
  /** The file carrying the shared 7807 envelope (may be the same file). */
  envelopeFile: string;
  /** Substrings that must appear in `envelopeFile` — the `type` and the
   *  content type that make the 403 a problem document. */
  envelope: string[];
};

const SITES_403: Record<Platform, Producer403> = {
  node: {
    file: "platform/error-answers.ts",
    mountedIn: { file: "/item.routes.ts", call: "answerErrors(" },
    statusAt: /err instanceof ForbiddenError\)[\s\S]{0,400}?return problem\((\d+), "Forbidden"/,
    // The local `problem` helper hands the arm to the kit's one refusal door,
    // which writes the envelope.
    producer: "=> answerProblem(c, status,",
    envelopeFile: "platform/wire.ts",
    envelope: ['type = "about:blank"', '"content-type": "application/problem+json"'],
  },
  python: {
    file: "http/problem.py",
    statusAt:
      /exception_handler\(ForbiddenError\)[\s\S]{0,300}?problem\(request, (\d+), "Forbidden"/,
    envelopeFile: "http/problem.py",
    envelope: ['"type": "about:blank"', 'media_type="application/problem+json"'],
  },
  dotnet: {
    file: "Api/DomainExceptionFilter.cs",
    statusAt: /is ForbiddenException[\s\S]{0,300}?Problem\(context, (\d+), "Forbidden"/,
    envelopeFile: "Api/DomainExceptionFilter.cs",
    envelope: ['Type = "about:blank"', 'ContentTypes = { "application/problem+json" }'],
  },
  java: {
    file: "/ApiExceptionAdvice.java",
    statusAt:
      /ExceptionHandler\(ForbiddenException\.class\)[\s\S]{0,300}?problem\((\d+), "Forbidden"/,
    envelopeFile: "/ApiExceptionAdvice.java",
    envelope: ['setProperty("type", "about:blank")', "MediaType.APPLICATION_PROBLEM_JSON"],
  },
  elixir: {
    // Phoenix passes the status to the shared responder, so the 403 + title live
    // at the CALL site (the controller) and the envelope in problem_details.ex.
    file: "/item_controller.ex",
    statusAt: /problem_response\(conn, (\d+), "Forbidden"/,
    envelopeFile: "api_web/platform/problem_details.ex",
    envelope: ['type: "about:blank"', 'put_resp_content_type("application/problem+json")'],
  },
};

/** The OPERATION `requires` gate's 403 detail.  This one AGREES five-way — the
 *  detail is the guard predicate, "Forbidden: currentUser.level > 2", on every
 *  backend.  Anchored on the full literal so it cannot slide onto the FIND
 *  guard's (divergent) string, which is the whole point of asserting them apart. */
const OP_DETAIL: Record<Platform, { file: string; at: RegExp }> = {
  node: {
    file: "/s/item.gates.ts",
    at: /ForbiddenError\("(Forbidden: currentUser\.level > 2)"\)/,
  },
  python: {
    file: "a/items.py",
    at: /ForbiddenError\("(Forbidden: currentUser\.level > 2)"\)/,
  },
  dotnet: {
    file: "Commands/BumpHandler.cs",
    at: /ForbiddenException\("(Forbidden: currentUser\.level > 2)"\)/,
  },
  java: {
    file: "/ItemService.java",
    at: /ForbiddenException\("(Forbidden: currentUser\.level > 2)"\)/,
  },
  // The domain context module `s.ex` carries the guard tuple.
  elixir: { file: "lib/api/s.ex", at: /\{:forbidden, "(Forbidden: currentUser\.level > 2)"\}/ },
};

describe("M-T9.25 round 2, probe 2 — the 403 arm agrees on all five backends", () => {
  for (const platform of PLATFORMS) {
    describe(platform, () => {
      it("the Forbidden→problem producer answers 403 as an RFC 7807 document", async () => {
        const spec = SITES_403[platform];
        const m = spec.statusAt.exec(await fileOf(platform, spec.file));
        expect(
          m,
          `${platform}: no Forbidden→problem arm found — the fixture stopped covering it`,
        ).not.toBeNull();
        expect(Number(m![1]), `${platform}: the Forbidden arm does not answer 403`).toBe(403);

        if (spec.mountedIn) {
          expect(await fileOf(platform, spec.mountedIn.file)).toContain(spec.mountedIn.call);
        }
        if (spec.producer) {
          expect(await fileOf(platform, spec.file)).toContain(spec.producer);
        }

        const env = await fileOf(platform, spec.envelopeFile);
        for (const marker of spec.envelope) {
          expect(
            env,
            `${platform}: the 403 producer is missing the 7807 marker ${marker} — it is a bare 403, not a problem document`,
          ).toContain(marker);
        }
      });
    });
  }

  it("cross-backend: the 403 title is the SAME word on all five", async () => {
    // The producer regexes above each already require `"Forbidden"` immediately
    // after the status; this asserts it as one cross-backend fact so a future
    // backend that titled it "Access Denied" would be named here, not hidden in
    // one platform's arm.
    const titles = await Promise.all(
      PLATFORMS.map(async (p) => {
        const spec = SITES_403[p];
        const src = await fileOf(p, spec.file);
        return [p, spec.statusAt.test(src) ? "Forbidden" : "<no 403 arm>"] as const;
      }),
    );
    expect(Object.fromEntries(titles)).toEqual({
      node: "Forbidden",
      dotnet: "Forbidden",
      java: "Forbidden",
      python: "Forbidden",
      elixir: "Forbidden",
    });
  });

  it("cross-backend: the OPERATION `requires` 403 detail is byte-identical on all five", async () => {
    const details = await Promise.all(
      PLATFORMS.map(async (p) => {
        const spec = OP_DETAIL[p];
        const m = spec.at.exec(await fileOf(p, spec.file));
        return [p, m ? m[1] : "<no operation-gate detail found>"] as const;
      }),
    );
    const expected = "Forbidden: currentUser.level > 2";
    expect(
      Object.fromEntries(details),
      "an operation `requires` gate's 403 detail diverged — it is the guard predicate on every backend",
    ).toEqual({
      node: expected,
      dotnet: expected,
      java: expected,
      python: expected,
      elixir: expected,
    });
  });
});

// ---------------------------------------------------------------------------
// RATCHETING WAIVERS — divergences this census FOUND and deliberately did not
// fix.  Each asserts the divergence STILL EXISTS, so closing one fails here
// until its waiver is deleted in the same PR (the no-stale-allowlist rule).  A
// waiver is a reviewed decision with a reason, never a skip.
// ---------------------------------------------------------------------------

/** The 401 arm — POSITIVE census since #2500 (which retired the bare-401
 *  waiver this block replaced): every backend answers 401 as an RFC 7807
 *  problem document AND carries the WWW-Authenticate Bearer challenge that
 *  RFC 9110 §15.5.2 makes a MUST.  Pinned per backend at the emission site so
 *  a regression on any one arm names the backend. */
const SITES_401: Record<Platform, { authFile: string; mustContain: string[] }> = {
  node: {
    authFile: "platform/auth/middleware.ts",
    mustContain: [
      'title: "Unauthorized"',
      `"www-authenticate": 'Bearer realm="api", error="invalid_token"'`,
    ],
  },
  python: {
    authFile: "host/auth_middleware.py",
    mustContain: [
      '"title": "Unauthorized"',
      `headers={"WWW-Authenticate": 'Bearer realm="api", error="invalid_token"'}`,
    ],
  },
  elixir: {
    authFile: "api_web/platform/auth.ex",
    mustContain: [
      'title: "Unauthorized"',
      'put_resp_header("www-authenticate", ~s(Bearer realm="api", error="invalid_token"))',
    ],
  },
  java: {
    authFile: "/UserFilter.java",
    mustContain: [
      '\\"title\\":\\"Unauthorized\\"',
      'response.setHeader("WWW-Authenticate", "Bearer realm=\\"api\\", error=\\"invalid_token\\"");',
    ],
  },
  dotnet: {
    authFile: "Auth/UserMiddleware.cs",
    mustContain: [
      'Title = "Unauthorized"',
      'ctx.Response.Headers.WWWAuthenticate = "Bearer realm=\\"api\\", error=\\"invalid_token\\"";',
    ],
  },
};

describe("M-T9.25 round 2, probe 2 — the 401 arm is a problem document on ALL FIVE (positive census, #2500)", () => {
  for (const platform of PLATFORMS) {
    it(`${platform}: the 401 is RFC 7807 and carries the Bearer challenge`, async () => {
      const src = await fileOf(platform, SITES_401[platform].authFile);
      for (const needle of SITES_401[platform].mustContain) {
        expect(src, `${platform}: the 401 arm regressed at its emission site`).toContain(needle);
      }
    });
  }
});

/** The 403 DETAIL on a read gate: every backend threads the read's name into
 *  "Forbidden: find byId" for the by-id read.  Anchored on the full literal so
 *  it cannot slide onto the OPERATION guard's string, mirroring OP_DETAIL. */
const FIND_DETAIL: Record<Platform, { file: string; at: RegExp }> = {
  node: {
    file: "/s/dispatch.ts",
    at: /ForbiddenError\("(Forbidden: find byId)"\)/,
  },
  python: {
    file: "a/items.py",
    at: /ForbiddenError\("(Forbidden: find byId)"\)/,
  },
  dotnet: {
    file: "Queries/GetItemByIdHandler.cs",
    at: /ForbiddenException\("(Forbidden: find byId)"\)/,
  },
  java: {
    file: "/ItemsController.java",
    at: /ForbiddenException\("(Forbidden: find byId)"\)/,
  },
  elixir: {
    file: "/item_controller.ex",
    at: /"Forbidden", "(Forbidden: find byId)"/,
  },
};

describe("M-T9.25 round 2, probe 2 — the read-gate 403 detail agrees five-way", () => {
  it("cross-backend: the by-id read gate's 403 detail is byte-identical on all five", async () => {
    const details = await Promise.all(
      PLATFORMS.map(async (p) => {
        const spec = FIND_DETAIL[p];
        const m = spec.at.exec(await fileOf(p, spec.file));
        return [p, m ? m[1] : "<no find-gate detail found>"] as const;
      }),
    );
    const expected = "Forbidden: find byId";
    expect(
      Object.fromEntries(details),
      "a read gate's 403 detail diverged — it threads the read's name on every backend",
    ).toEqual({
      node: expected,
      dotnet: expected,
      java: expected,
      python: expected,
      elixir: expected,
    });
  });
});

// ---------------------------------------------------------------------------
// The AUDIT-HISTORY read gate's 403 detail.
//
// An `audited` aggregate's history read inherits its list read's gate
// (`docs/audit.md`), and the history read is a find named `history` — so its
// refusal carries the same `Forbidden: find <name>` label every other read gate
// does, five-way.  The booted witness is the `audit-history-guarded` wire golden
// (its authz ladder records the history 403 body); this is the source-level twin
// that fails in seconds.
// ---------------------------------------------------------------------------

const HISTORY_SOURCE = (platform: string) => `
system Census {
  user { id: string  level: int }
  auth { provider: keycloak  enforcement: opt }
  subdomain S {
    context S has handlers {
      aggregate Item is changeAudited has crud {
        name: string
      }
      policy { read Item requires currentUser.level > 2 }
    }
  }
  api A has routes(of: S)
  storage pg { type: postgres }
  resource st { for: S, kind: state, use: pg }
  deployable api {
    platform: ${platformSource(platform)}
    contexts: [S]
    dataSources: [st]
    serves: A
    port: 8080
    auth: required
  }
}

language Domain { term Item { plural: Items } }
`;

describe("the audit-history 403 detail agrees across the five backends", () => {
  it("each backend's history-gate detail is the read-gate label `Forbidden: find history`", async () => {
    const got: Record<string, string[]> = {};
    for (const platform of PLATFORMS) {
      const files = await generateSystemFiles(HISTORY_SOURCE(platform));
      // Node checks the row's gate and the trail's, one after the other.
      const sites = gateSites(platform as VariantId, files).filter((s) =>
        s.context.includes("history"),
      );
      got[platform] = [...new Set(sites.map((s) => s.detail))];
    }
    const expected = ["Forbidden: find history"];
    expect(got).toEqual({
      node: expected,
      dotnet: expected,
      java: expected,
      python: expected,
      elixir: expected,
    });
  });
});
