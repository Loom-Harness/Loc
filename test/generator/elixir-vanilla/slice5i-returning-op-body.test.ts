import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { uncheckedInt } from "../../_helpers/unchecked-int.js";

// ---------------------------------------------------------------------------
// T2.c tail — returning-op body statements on the elixir vanilla foundation
// (exception-less.md "Two-regime split" + success-path serialisation).  Beyond
// the return-only path (slice5c), a returning op may carry guards, mutations,
// and event emits in its body:
//   - `precondition` / `requires` → hoisted into a leading `with ensure(...)`
//     guard chain so an expected denial returns a typed tuple
//     (`{:error, {:precondition_failed, detail}}` → 422 / `{:error, {:forbidden, detail}}` → 403),
//     NOT a `raise(ArgumentError, …)` (which the fallback handler turned into a
//     500).  Mirrors the vanilla workflow / ES-command guard shape.
//   - `assign field := value`    → struct-update the threaded `record`,
//   - `emit Event { … }`         → Phoenix.PubSub broadcast,
//   - fall-through success        → `{:ok, %{…wireShape…}}` (wire-ready map).
// ---------------------------------------------------------------------------

const source = `
system L {
  subdomain Core {
    context Stock {
      error NotFound { resource: string }
      event Adjusted { sku: string, delta: int }
      aggregate Item with crudish {
        sku: string
        quantity: int
        operation adjust(delta: int): Item or NotFound {
          precondition delta != 0
          requires quantity + delta >= 0
          quantity := quantity + delta
          emit Adjusted { sku: sku, delta: delta }
        }
      }
      repository Items for Item { }
    }
  }
  api A from Core
  storage pg { type: postgres }
  resource st { for: Stock, kind: state, use: pg }
  deployable api {
    platform: elixir
    design: coreComponents
    contexts: [Stock]
    dataSources: [st]
    serves: A
    port: 4000
  }
}
`;

describe("vanilla — T2.c returning-op body statements", () => {
  const files = () => generateSystemFiles(source);
  const get = (m: Map<string, string>, suffix: string) =>
    m.get([...m.keys()].find((k) => k.endsWith(suffix))!)!;

  it("hoists precondition/requires into a `with ensure(...)` denial chain (NOT a raise)", async () => {
    const ctx = get(await files(), "lib/api/stock.ex");
    // A param-only `precondition` denies on the wire-validation 422
    // (`:validation_failed`, node's refine default — RS-43); `requires` denies
    // 403 (`:forbidden`).  The guards run BEFORE the mutation/persist.
    expect(ctx).toContain(
      'with :ok <- ensure(delta != 0, {:validation_failed, [%{pointer: "/delta", message: "Business rule violated", code: "problem.domain-floor"}]})',
    );
    expect(uncheckedInt(ctx)).toContain(
      ":ok <- ensure(record.quantity + delta >= 0, {:forbidden, ",
    );
    // The old raise form is gone — an expected denial is no longer a 500.
    expect(ctx).not.toContain("raise(ArgumentError");
    // The `ensure/2` helper is emitted for the state op that now needs it.
    expect(ctx).toContain("defp ensure(true, _reason), do: :ok");
    expect(ctx).toContain("defp ensure(false, reason), do: {:error, reason}");
  });

  it("renders `assign` as a struct-update on the threaded record", async () => {
    const ctx = get(await files(), "lib/api/stock.ex");
    expect(uncheckedInt(ctx)).toContain("record = %{record | quantity: record.quantity + delta}");
  });

  it("hoists `emit` past the persist — broadcast fires AFTER persist_change commits (S5a)", async () => {
    const ctx = get(await files(), "lib/api/stock.ex");
    // The event struct is bound + broadcast inside the {:ok, saved} branch.
    expect(ctx).toContain(
      "loom_event_0 = %Api.Stock.Events.Adjusted{sku: record.sku, delta: delta}",
    );
    expect(ctx).toContain("Api.PostCommit.broadcast(loom_event_0)");
    // Ordering: persist_change comes BEFORE the broadcast (no phantom event on a
    // failed write).
    const persistAt = ctx.indexOf("ItemRepository.persist_change(changeset)");
    const bcastAt = ctx.indexOf("Api.PostCommit.broadcast(loom_event_0)");
    expect(persistAt).toBeGreaterThan(-1);
    expect(persistAt).toBeLessThan(bcastAt);
    // No saga in this context → no Dispatcher routing (broadcast-only).
    expect(ctx).not.toContain("Stock.Dispatcher.dispatch");
  });

  it("returns the wire-ready success tuple off the SAVED struct when the body falls through", async () => {
    const ctx = get(await files(), "lib/api/stock.ex");
    expect(ctx).toContain(
      '{:ok, %{type: "Item", id: saved.id, sku: saved.sku, quantity: saved.quantity, rowVersion: saved.row_version}}',
    );
    // A persist validation failure surfaces as {:error, changeset}.
    expect(ctx).toContain("{:error, changeset} ->");
  });

  it("controller still translates the tagged result to HTTP", async () => {
    const ctl = get(await files(), "/controllers/item_controller.ex");
    expect(ctl).toContain(
      "adjust_item_result(conn, Stock.adjust_item(%{record | row_version: expected_version || record.row_version}, attrs))",
    );
    expect(ctl).toContain("def adjust_item_result(conn, {:ok, success})");
    expect(ctl).toContain(
      'problem_variant(conn, 404, "/errors/not-found", "Not Found", "Stock.NotFound.message", data)',
    );
  });

  it("controller maps the guard denials to 403 / 422 (parity with the workflow/ES path)", async () => {
    const ctl = get(await files(), "/controllers/item_controller.ex");
    // `requires` → 403 Forbidden; `precondition` → 422 — matching the atoms the
    // context fn's `with ensure(...)` chain short-circuits to.
    expect(ctl).toContain(
      'def adjust_item_result(conn, {:error, {:forbidden, detail}}),\n    do: ProblemDetails.problem_response(conn, 403, "Forbidden", detail, "problem.forbidden")',
    );
    expect(ctl).toContain(
      'def adjust_item_result(conn, {:error, {:precondition_failed, detail}}),\n    do: ProblemDetails.problem_response(conn, 422, "Unprocessable Entity", detail, "problem.domain-floor")',
    );
  });
});

// ---------------------------------------------------------------------------
// S12 — a returning op MUST persist whenever its body mutates, regardless of
// the success-path shape (fall-through vs explicit `return this` vs a
// non-aggregate success return).  A pure (non-mutating) returning op stays
// in-memory.  (https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/phoenix-event-delivery-s5a.md §S12.)
// ---------------------------------------------------------------------------

const S12 = `
system L {
  subdomain Core {
    context Stock {
      error NotFound { resource: string }
      response Reserved { sku: string }
      aggregate Item with crudish {
        sku: string
        quantity: int
        operation adjust(delta: int): Item or NotFound {
          quantity := quantity + delta
        }
        operation adjustReturn(delta: int): Item or NotFound {
          quantity := quantity + delta
          return this
        }
        operation reserve(): Reserved or NotFound {
          quantity := quantity - 1
          return Reserved { sku: sku }
        }
        operation peek(): Item or NotFound {
          return this
        }
      }
      repository Items for Item { }
    }
  }
  api A from Core
  storage pg { type: postgres }
  resource st { for: Stock, kind: state, use: pg }
  deployable api {
    platform: elixir
    design: coreComponents
    contexts: [Stock]
    dataSources: [st]
    serves: A
    port: 4000
  }
}
`;

describe("vanilla — S12 returning-op mutations persist", () => {
  const files = () => generateSystemFiles(S12);
  const get = (m: Map<string, string>, suffix: string) =>
    m.get([...m.keys()].find((k) => k.endsWith(suffix))!)!;
  const fn = (ctx: string, name: string) => {
    const start = ctx.indexOf(`def ${name}(%`);
    return ctx.slice(start, ctx.indexOf("\n  end", start));
  };

  it("a FALL-THROUGH assign-only op persists (no longer an in-memory lost mutation)", async () => {
    const body = fn(get(await files(), "lib/api/stock.ex"), "adjust_item");
    // The mutation is persisted via `case persist_change(changeset)`, NOT the
    // in-memory `{:ok, %{... record ...}}` projection that silently dropped it.
    expect(body).toContain("case Api.Stock.ItemRepository.persist_change(changeset) do");
    expect(body).toContain("|> Ecto.Changeset.force_change(:quantity, record.quantity)");
    // Success is projected off the SAVED struct, not the in-memory record.
    expect(body).toContain(
      '{:ok, %{type: "Item", id: saved.id, sku: saved.sku, quantity: saved.quantity, rowVersion: saved.row_version}}',
    );
    expect(body).not.toContain("{:ok, %{id: record.id");
    expect(body).toContain("{:error, changeset} ->");
  });

  it("an explicit `return this` mutating op persists identically (subsumes the S5a residual)", async () => {
    const body = fn(get(await files(), "lib/api/stock.ex"), "adjust_return_item");
    expect(body).toContain("case Api.Stock.ItemRepository.persist_change(changeset) do");
    expect(body).toContain("|> Ecto.Changeset.force_change(:quantity, record.quantity)");
    // Normalized onto the fall-through path → wire projected off `saved`.
    expect(body).toContain(
      '{:ok, %{type: "Item", id: saved.id, sku: saved.sku, quantity: saved.quantity, rowVersion: saved.row_version}}',
    );
  });

  it("a non-aggregate success return (shape C) persists FIRST, then returns over `saved`", async () => {
    const body = fn(get(await files(), "lib/api/stock.ex"), "reserve_item");
    const persistAt = body.indexOf("persist_change(changeset)");
    const rebindAt = body.indexOf("record = saved");
    // RS-21: the `Reserved` variant rides the wire TAGGED — `Map.put/3` adds the
    // `type` discriminator beside the record's own fields, the shape
    // node/.NET/Java/Python spread into.
    const returnAt = body.indexOf('{:ok, Map.put(%{sku: record.sku}, :type, "Reserved")}');
    expect(persistAt).toBeGreaterThan(-1);
    // The mutation persists, THEN the return is rendered over the saved struct.
    expect(persistAt).toBeLessThan(rebindAt);
    expect(rebindAt).toBeLessThan(returnAt);
  });

  it("a PURE (non-mutating) returning op on a versioned aggregate persists its version bump", async () => {
    // node / .NET / java / python save after every successful command, so the
    // `versioned` counter advances even when no field was written.
    const body = fn(get(await files(), "lib/api/stock.ex"), "peek_item");
    expect(body).toContain("persist_change(changeset)");
    expect(body).toContain("Ecto.Changeset.optimistic_lock(:row_version)");
    expect(body).not.toContain("force_change");
  });

  it("the controller gains the 422 validation clause for the now-persisting fall-through op", async () => {
    const ctl = get(await files(), "/controllers/item_controller.ex");
    expect(ctl).toContain("def adjust_item_result(conn, {:error, %Ecto.Changeset{} = changeset})");
    // The pure op persists its version bump too, so it gains the same clause.
    expect(ctl).toContain("def peek_item_result(conn, {:error, %Ecto.Changeset{} = changeset})");
  });
});
