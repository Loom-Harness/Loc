// The pass that turns the emitters' reserved spellings into words, on small
// C# sources: where a word is free it is used, where the model already uses it
// the emitted name moves and the model's name does not.

import { describe, expect, it } from "vitest";
import {
  renameCsBindings,
  spellCsLocals,
  spellCsMembers,
  spellCsSqlParams,
  underscoredModelNames,
} from "../../../src/generator/dotnet/cs-names.js";

const method = (params: string, body: string): string =>
  `class A\n{\n    void Run(${params})\n    {\n        ${body}\n    }\n}\n`;

describe("spellCsLocals", () => {
  it("spells a reserved local as its word", () => {
    expect(spellCsLocals(method("", "var __pending = 1; Use(__pending);"))).toBe(
      method("", "var pendingEvents = 1; Use(pendingEvents);"),
    );
  });

  it("moves off a parameter that uses the word", () => {
    expect(spellCsLocals(method("int query", "var __q = query;"))).toBe(
      method("int query", "var query2 = query;"),
    );
  });

  it("moves off a name of an enclosing or a nested block (CS0136)", () => {
    expect(spellCsLocals(method("", "var row = 1; if (x) { var __r = row; }"))).toBe(
      method("", "var row = 1; if (x) { var row2 = row; }"),
    );
    expect(spellCsLocals(method("", "var __r = 1; if (x) { var row = 2; }"))).toBe(
      method("", "var row2 = 1; if (x) { var row = 2; }"),
    );
  });

  it("keeps SQL placeholders, strings, and names the model wrote", () => {
    const placeholder = method("", 'Query("@__take", new { __take = size });');
    expect(spellCsLocals(placeholder)).toBe(placeholder);
    const modelled = method("int __code", "Use(__code);");
    expect(spellCsLocals(modelled, underscoredModelNames({ name: "__code" }))).toBe(modelled);
  });
});

describe("spellCsMembers", () => {
  it("chooses one word for the project, and the next when a file uses it", () => {
    const wallet = "class Wallet { class __State { } static Wallet _Create(__State s) => null; }";
    const reader = "class Reader { object Read() => Wallet._Create(new Wallet.__State()); }";
    expect([
      ...spellCsMembers(
        new Map([
          ["Wallet.cs", wallet],
          ["Reader.cs", reader],
        ]),
      ).values(),
    ]).toEqual([
      "class Wallet { class State { } static Wallet Restore(State s) => null; }",
      "class Reader { object Read() => Wallet.Restore(new Wallet.State()); }",
    ]);
    expect(
      spellCsMembers(
        new Map([
          ["Wallet.cs", wallet],
          ["Order.cs", "class Order { string State { get; } }"],
        ]),
      ).get("Wallet.cs"),
    ).toBe("class Wallet { class StoredState { } static Wallet Restore(StoredState s) => null; }");
  });
});

describe("spellCsSqlParams", () => {
  it("names the caller's parameters alike in every file that spells the SQL", () => {
    const out = spellCsSqlParams(
      new Map([
        ["Scope.cs", 'const string Where = "tenant_id = @__cu_tenantId";'],
        [
          "Notes.cs",
          'Run("id = @__cu_tenantId__uuid AND @__pt_RoleIsAgent__02d781c0", new { __cu_tenantId = a, __cu_tenantId__uuid = b, __pt_RoleIsAgent__02d781c0 = c });',
        ],
      ]),
    );
    expect(out.get("Scope.cs")).toBe('const string Where = "tenant_id = @currentUserTenantId";');
    expect(out.get("Notes.cs")).toBe(
      'Run("id = @currentUserTenantIdGuid AND @currentUserRoleIsAgent", new { currentUserTenantId = a, currentUserTenantIdGuid = b, currentUserRoleIsAgent = c });',
    );
  });

  it("numbers past a name the project uses in any case, and never merges two tests", () => {
    // The row's own `CurrentUserId` and the caller's id are one placeholder to
    // Npgsql, so a shared word would filter by the wrong value.
    const clash =
      'Run("owner = @__cu_id AND x = @currentuserid", new { currentuserid, __cu_id = u.Id });';
    expect(spellCsSqlParams(new Map([["A.cs", clash]])).get("A.cs")).toBe(
      'Run("owner = @currentUserId2 AND x = @currentuserid", new { currentuserid, currentUserId2 = u.Id });',
    );
    const two = "@__pt_RoleIsAgent__00000001 @__pt_RoleIsAGENT__00000002";
    expect(spellCsSqlParams(new Map([["B.cs", two]])).get("B.cs")).toBe(
      "@currentUserRoleIsAgent2 @currentUserRoleIsAGENT",
    );
  });
});

describe("renameCsBindings", () => {
  it("renames a binding, never a member read through a receiver", () => {
    expect(
      renameCsBindings(method("Order aggregate", "Use(aggregate, x.aggregate);"), {
        aggregate: "order",
      }),
    ).toBe(method("Order order", "Use(order, x.aggregate);"));
  });
});
