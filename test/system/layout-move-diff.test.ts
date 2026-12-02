// `scripts/layout-move-diff.mjs`: a difference between two generated trees is
// explained as a move only when the content is the same modulo paths,
// namespaces, packages, module names and imports.  Each "move" case below is a
// spelling the context-first layout produces; each "change" case is a content
// edit hidden inside a move, which the tool must not explain away.

import { describe, expect, it } from "vitest";
import { explainCell } from "../../scripts/layout-move-diff.mjs";

const M = (o: Record<string, string>) => new Map(Object.entries(o));
const summary = (before: Record<string, string>, after: Record<string, string>) => {
  const r = explainCell(M(before), M(after));
  return {
    moved: r.moved.length,
    regrouped: r.regrouped.length,
    pathBearing: r.pathBearing.length,
    changed: r.changed.map((c: { path: string }) => c.path),
  };
};

describe("layout-move-diff: moves", () => {
  it("a TypeScript file moved, its relative imports respelled", () => {
    expect(
      summary(
        {
          "domain/order.ts":
            'import { OrderId } from "./ids.js";\nexport class Order {\n  id!: OrderId;\n}\n',
        },
        {
          "orders/domain/order.ts":
            'import { OrderId } from "../published/ids.js";\nexport class Order {\n  id!: OrderId;\n}\n',
        },
      ),
    ).toEqual({ moved: 1, regrouped: 0, pathBearing: 0, changed: [] });
  });

  it("a barrel split into one file per context", () => {
    expect(
      summary(
        { "domain/ids.ts": "export type OrderId = string;\nexport type ProductId = string;\n" },
        {
          "orders/published/ids.ts": "export type OrderId = string;\n",
          "products/published/ids.ts": "export type ProductId = string;\n",
        },
      ),
    ).toMatchObject({ regrouped: 1, changed: [] });
  });

  it("a C# type moved to a context namespace, qualified uses included", () => {
    expect(
      summary(
        {
          "Domain/Orders/Order.cs":
            "using Api.Domain.Ids;\nnamespace Api.Domain.Orders;\npublic class Order { public Api.Domain.Ids.OrderId Id { get; } }\n",
          "Domain/Ids/OrderId.cs": "namespace Api.Domain.Ids;\npublic record OrderId(Guid V);\n",
        },
        {
          "Orders/Domain/Order.cs":
            "using Api.Orders.Published;\nnamespace Api.Orders.Domain;\npublic class Order { public Api.Orders.Published.OrderId Id { get; } }\n",
          "Orders/Published/OrderId.cs":
            "namespace Api.Orders.Published;\npublic record OrderId(Guid V);\n",
        },
      ),
    ).toEqual({ moved: 2, regrouped: 0, pathBearing: 0, changed: [] });
  });

  it("a Java class moved to a context package", () => {
    expect(
      summary(
        {
          "src/main/java/com/loom/api/features/orders/Order.java":
            "package com.loom.api.features.orders;\nimport com.loom.api.domain.ids.OrderId;\npublic class Order { OrderId id; }\n",
        },
        {
          "src/main/java/com/loom/api/orders/domain/Order.java":
            "package com.loom.api.orders.domain;\nimport com.loom.api.orders.published.OrderId;\npublic class Order { OrderId id; }\n",
        },
      ),
    ).toMatchObject({ moved: 1, changed: [] });
  });

  it("a Python module moved, parenthesised imports and dotted uses included", () => {
    expect(
      summary(
        {
          "app/domain/order.py": "class Order:\n    pass\n",
          "app/db/order_repository.py":
            "from app.domain.order import Order\nfrom app.domain.ids import (\n  OrderId,\n)\nclass OrderRepository:\n    x = app.domain.order.Order\n",
        },
        {
          "app/orders/domain/order.py": "class Order:\n    pass\n",
          "app/orders/db/order_repository.py":
            "from app.orders.domain.order import Order\nfrom app.orders.published.ids import (\n  OrderId,\n)\nclass OrderRepository:\n    x = app.orders.domain.order.Order\n",
        },
      ),
    ).toMatchObject({ moved: 2, changed: [] });
  });

  it("an Elixir module renamed, called by its full name and through an alias", () => {
    expect(
      summary(
        {
          "lib/api/orders/order.ex":
            "defmodule Api.Orders.Order do\n  def f, do: Api.Orders.OrderRepository.get()\nend\n",
          "lib/api/orders/order_repository.ex":
            "defmodule Api.Orders.OrderRepository do\n  def get, do: 1\nend\n",
        },
        {
          "lib/api/orders/domain/order.ex":
            "defmodule Api.Orders.Domain.Order do\n  alias Api.Orders.Db.OrderRepository\n  def f, do: OrderRepository.get()\nend\n",
          "lib/api/orders/db/order_repository.ex":
            "defmodule Api.Orders.Db.OrderRepository do\n  def get, do: 1\nend\n",
        },
      ),
    ).toEqual({ moved: 2, regrouped: 0, pathBearing: 0, changed: [] });
  });

  it("a build file that names paths is listed for review, not explained", () => {
    expect(summary({ Dockerfile: "COPY a b\n" }, { Dockerfile: "COPY c b\n" })).toMatchObject({
      pathBearing: 1,
      changed: [],
    });
  });
});

describe("layout-move-diff: changes hidden in a move", () => {
  it("a body edit", () => {
    expect(
      summary(
        { "domain/order.ts": "export class Order {\n  id!: string;\n}\n" },
        { "orders/domain/order.ts": "export class Order {\n  id!: number;\n}\n" },
      ).changed,
    ).toEqual(["domain/order.ts", "orders/domain/order.ts"]);
  });

  it("a declaration dropped in a split", () => {
    expect(
      summary(
        { "domain/ids.ts": "export type OrderId = string;\nexport type ProductId = string;\n" },
        { "orders/published/ids.ts": "export type OrderId = string;\n" },
      ).changed,
    ).toEqual(["domain/ids.ts"]);
  });

  it("a referenced type swapped", () => {
    expect(
      summary(
        {
          "Domain/Orders/Order.cs":
            "namespace Api.Domain.Orders;\npublic class Order { public OrderId Id { get; } }\n",
        },
        {
          "Orders/Domain/Order.cs":
            "namespace Api.Orders.Domain;\npublic class Order { public ProductId Id { get; } }\n",
        },
      ).changed,
    ).toHaveLength(2);
  });

  it("a call target changed", () => {
    expect(
      summary(
        {
          "lib/api/orders/order.ex":
            "defmodule Api.Orders.Order do\n  def f, do: Repo.all()\nend\n",
        },
        {
          "lib/api/orders/domain/order.ex":
            "defmodule Api.Orders.Domain.Order do\n  def f, do: Repo.one()\nend\n",
        },
      ).changed,
    ).toHaveLength(2);
  });
});
