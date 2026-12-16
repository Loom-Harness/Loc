// ---------------------------------------------------------------------------
// Elixir / Phoenix (vanilla Ecto) backend — first-boot seeding (M-T6.37,
// database-seeding.md).
//
// `priv/repo/seeds.exs` was a LAYOUT SLOT with no emitter behind it, so every
// `seed` block on `platform: elixir` was silently dropped: the project compiled
// green and the tables started empty while node/.NET/java/python all seeded at
// boot.  These tests pin the four things that gap cost:
//
//   1. a `<Ctx>.Seeds` module EXISTS and carries a row per declared seed row;
//   2. domain rows go through the aggregate's repository `insert/1`
//      (D-SEED-PATH — the changeset runs the invariants), NOT a raw INSERT;
//   3. `raw` rows ARE a direct INSERT and it is SCHEMA-QUALIFIED (the #2517
//      qualifier bug — Phoenix tables live in a per-context Postgres schema,
//      not on the search_path);
//   4. it is actually INVOKED at boot (the gap's real shape: an emitted-but-
//      uncalled seeder is exactly as silent as no seeder at all).
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const SEEDED = `system SeedSys {
  subdomain D {
    context Catalog with scaffoldHandlers {
      enum Tier { Free, Pro }
      aggregate Part with crudish {
        name: string
        size: int
        tier: Tier
        invariant size >= 0
      }
      repository Parts for Part { }
      seed default {
        Part { name: "Alpha", size: 1, tier: Free }
        Part { name: "Beta", size: 2, tier: Pro }
      }
      seed demo { Part { name: "Gamma", size: 3, tier: Pro } }
      seed wired raw {
        Part { id: "33333333-3333-3333-3333-333333333333", name: "Anchor", size: 4, tier: Free }
      }
    }
  }
  api A with scaffoldApi(of: D)
  storage primary { type: postgres }
  resource st { for: Catalog, kind: state, use: primary }
  deployable api1 { platform: elixir design: coreComponents, contexts: [Catalog], dataSources: [st], serves: A, port: 8081 }
}`;

const SEEDS = "api1/lib/api1/catalog/seeds.ex";

describe("elixir/vanilla generator — first-boot seeding", () => {
  // Ledger G2667-D6: the seeder committed per row and wrote the completion
  // marker LAST, so a crash mid-dataset left rows behind with NO marker and the
  // next boot re-seeded them on top.  Python's seeder was already one commit.
  it("commits each dataset's rows and its ship-once marker in ONE transaction", async () => {
    const seeds = (await generateSystemFiles(SEEDED)).get(SEEDS)!;
    for (const ds of ["default", "demo", "wired"]) {
      // The whole dataset body — every row AND `mark_seeded` — lives inside one
      // `Repo.transaction`, so a mid-dataset raise rolls the rows back with it.
      const body = seeds.slice(
        seeds.indexOf(`defp seed_${ds}(requested) do`),
        seeds.indexOf(`defp seed_${ds}(requested) do`) + 800,
      );
      const txStart = body.indexOf("Repo.transaction(fn ->");
      const txEnd = body.indexOf("        end)");
      expect(txStart, `seed_${ds} opens no transaction`).toBeGreaterThan(-1);
      expect(body.indexOf(`mark_seeded("Catalog/${ds}")`)).toBeGreaterThan(txStart);
      expect(body.indexOf(`mark_seeded("Catalog/${ds}")`)).toBeLessThan(txEnd);
    }
    // The two `default` rows are inside the same transaction as its marker —
    // the partial-apply window the per-row commit left open.
    const dflt = seeds.slice(
      seeds.indexOf("defp seed_default(requested) do"),
      seeds.indexOf("defp seed_demo(requested) do"),
    );
    const tx = dflt.indexOf("Repo.transaction(fn ->");
    expect(dflt.indexOf(`PartRepository.insert(%{name: "Alpha"`)).toBeGreaterThan(tx);
    expect(dflt.indexOf(`PartRepository.insert(%{name: "Beta"`)).toBeGreaterThan(tx);
  });

  it("event-sourced: appends the creation event through the context facade's create_<agg>/1 (M-T6.52)", async () => {
    // `owner` is the create action's ONLY param; `balance` is a real
    // aggregate FIELD folded by the applier, not a create param.  The OLD
    // emitter silently DROPPED this row from the dataset (no `insert/1` seam
    // exists on an event-sourced aggregate's repository) while still
    // committing the dataset's ship-once marker — so it could never be
    // applied on ANY later boot, with zero diagnostics.
    const ES = `system EsSeed {
      subdomain Bank { context Bank with scaffoldHandlers {
        event Opened { account: Account id, owner: string }
        aggregate Account persistedAs: eventLog {
          owner: string
          balance: int
          create open(owner: string) { emit Opened { account: id, owner: owner } }
          apply(e: Opened) { owner := e.owner  balance := 0 }
        }
        repository Accounts for Account { }
        seed default { Account { owner: "seeded-alice" } }
      } }
      api A with scaffoldApi(of: Bank)
      storage primary { type: postgres }
      resource bankLog { for: Bank, kind: eventLog, use: primary }
      deployable api1 { platform: elixir design: coreComponents, contexts: [Bank], dataSources: [bankLog], serves: A, port: 8081 }
    }`;
    const files = await generateSystemFiles(ES);
    const seeds = files.get("api1/lib/api1/bank/seeds.ex")!;
    expect(seeds).toBeDefined();
    // Calls the SAME command seam an ordinary create request uses — the
    // context facade's create_account/1 — never a repository insert/1
    // (which an event-sourced aggregate's repository does not expose).
    expect(seeds).toContain(
      `insert!("default", "Account", Api1.Bank.create_account(%{"owner" => "seeded-alice"}))`,
    );
    expect(seeds).not.toContain("AccountRepository.insert(");
    // No unused repository alias for an aggregate the domain path never
    // touches through its repository (mix compile --warnings-as-errors).
    expect(seeds).not.toContain("alias Api1.Bank.AccountRepository");
  });
});
