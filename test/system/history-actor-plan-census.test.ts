// Census: how a history entry's actor is resolved is decided once, in
// `src/ir/plan/history-actor.ts` — which surfaces resolve, the three kinds,
// the pseudonym's spelling, the statuses that name an actor.  An emitter that
// spells a kind, the pseudonym's prefix or key, or re-asks whether a system has
// a membership to resolve against has re-derived the decision: it reads the
// plan.
//
// A generated project is the boundary the proof sits at: the emitted module
// holds the kinds and the pseudonym spelling the plan names, a tenancy without a
// membership emits the pseudonym arm alone, and a system without tenancy emits
// no module and no call.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  HISTORY_ACTOR_KINDS,
  HISTORY_ACTOR_MEMBER_STATUSES,
  HISTORY_PSEUDONYM,
} from "../../src/ir/plan/history-actor.js";
import { expectReach } from "../_helpers/census-reach.js";
import { generateSystemFiles } from "../_helpers/generate.js";

const ROOT = path.resolve(__dirname, "../..");

/** Files allowed to spell the plan's wire vocabulary, each with why. */
const SPELLERS: Record<string, string> = {
  "src/ir/plan/history-actor.ts": "the fact itself",
  "src/ir/plan/index.ts": "the plan barrel",
  "src/generator/typescript/emit/history-actors.ts": "the node renderer of the fact",
  "src/generator/_persistence/history-actor-sql.ts": "the statuses the lookup reads",
};

const VOCABULARY = new RegExp(
  [
    HISTORY_PSEUDONYM.keyEnv,
    "HISTORY_ACTOR_KINDS",
    "HISTORY_PSEUDONYM",
    "HISTORY_ACTOR_MEMBER_STATUSES",
    `["'\`]${HISTORY_PSEUDONYM.prefix}["'\`]`,
  ].join("|"),
);

function sources(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) return e.name === "generated" ? [] : sources(rel);
    return e.name.endsWith(".ts") ? [rel] : [];
  });
}

const MODEL = (membership: boolean) => `
system S {
  user { id: string  tenantId: string  email: string?  emailVerified: bool?  permissions: string[] }
  subdomain M {
    tenancy using Org${membership ? " { membership using Member(manage: membersManage, profileReaders: Readers) }" : ""}
    permissions { membersManage }
    sensitivity { pii }
    context C has handlers {
      aggregate Org has crud { name: string }
      ${
        membership
          ? `policy Readers(): bool = currentUser.email != null
      aggregate Member is tenantOwned { }`
          : ""
      }
      aggregate Note is changeAudited, tenantOwned has crud { body: string }
      policy { write Org requires currentUser.tenantId == "root" }
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  api A has routes(of: M)
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 auth: required tenant: user.tenantId }
}
`;

describe("history-actor plan census", () => {
  const files = sources("src");

  it("reaches the source tree", () => {
    expectReach("source files", files.length, 500);
  });

  it("only the plan and its renderers spell the resolution vocabulary", () => {
    const offenders = files.filter(
      (f) => !(f in SPELLERS) && VOCABULARY.test(fs.readFileSync(path.join(ROOT, f), "utf8")),
    );
    expect(offenders, "read src/ir/plan/history-actor.ts").toEqual([]);
  });

  it("every sanctioned file still exists", () => {
    expect(Object.keys(SPELLERS).filter((f) => !fs.existsSync(path.join(ROOT, f)))).toEqual([]);
  });

  it("the node emitters read the plan", () => {
    for (const f of [
      "src/platform/hono/shared/emit.ts",
      "src/platform/hono/shared/adapters/layered-style.ts",
    ]) {
      expect(fs.readFileSync(path.join(ROOT, f), "utf8")).toMatch(/\bhistoryActorsOn\(/);
    }
    expect(
      fs.readFileSync(path.join(ROOT, "src/platform/hono/shared/routes-builder.ts"), "utf8"),
    ).toMatch(/\bresolvesHistoryActors\(/);
  });

  it("the emitted module holds the plan's kinds and pseudonym spelling", async () => {
    const out = await generateSystemFiles(MODEL(true));
    const mod = [...out].find(([p]) => p.endsWith("audit/actors.store.ts"))?.[1] ?? "";
    expect(mod).toContain(`kind: ${JSON.stringify(HISTORY_ACTOR_KINDS.pseudonym)}`);
    expect(mod).toContain(`kind: ${JSON.stringify(HISTORY_ACTOR_KINDS.member)}`);
    expect(mod).toContain(`kind: ${JSON.stringify(HISTORY_ACTOR_KINDS.unknown)}`);
    expect(mod).toContain(HISTORY_PSEUDONYM.keyEnv);
    expect(mod).toContain(`.slice(0, ${HISTORY_PSEUDONYM.hexChars})`);
    for (const s of HISTORY_ACTOR_MEMBER_STATUSES) expect(mod).toContain(`'${s}'`);
    const routes = [...out].find(([p]) => p.endsWith("/note.routes.ts"))?.[1] ?? "";
    expect(routes).toContain("resolveHistoryActors(");
  });

  it("a tenancy with no membership emits the pseudonym arm alone", async () => {
    const out = await generateSystemFiles(MODEL(false));
    const mod = [...out].find(([p]) => p.endsWith("audit/actors.store.ts"))?.[1] ?? "";
    expect(mod).toContain(`kind: ${JSON.stringify(HISTORY_ACTOR_KINDS.pseudonym)}`);
    for (const k of ["member", "service", "unknown"] as const)
      expect(mod).not.toContain(`kind: ${JSON.stringify(HISTORY_ACTOR_KINDS[k])}`);
    const routes = [...out].find(([p]) => p.endsWith("/note.routes.ts"))?.[1] ?? "";
    expect(routes).toContain("resolveHistoryActors(");
  });

  it("a system with no tenancy emits neither the module nor the call", async () => {
    const out = await generateSystemFiles(
      MODEL(false)
        .replace("tenancy using Org", "")
        .replace(
          "aggregate Note is changeAudited, tenantOwned has crud",
          "aggregate Note is changeAudited has crud",
        )
        .replace(" tenant: user.tenantId", ""),
    );
    expect([...out.keys()].filter((p) => p.endsWith("audit/actors.store.ts"))).toEqual([]);
    const routes = [...out].find(([p]) => p.endsWith("/note.routes.ts"))?.[1] ?? "";
    expect(routes).toContain("export async function readNoteHistory");
    expect(routes).not.toContain("resolveHistoryActors");
  });
});
