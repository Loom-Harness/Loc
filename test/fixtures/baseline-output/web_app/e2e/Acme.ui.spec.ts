// Auto-generated.  Do not edit by hand.
import { test, expect } from "./fixtures";
import { ProductListPage } from "./pages/product";
import { OrderListPage, OrderDetailPage } from "./pages/order";
import { PlaceOrderWorkflowPage } from "./pages/workflows/place-order";

test("create then confirm an order via UI", async ({ page }) => {
  const productList = await new ProductListPage(page).goto();
  const newProduct = await productList.create();
  await newProduct.fill({ sku: "WIDGET-UI-1", price: { amount: "5.0", currency: "USD" } });
  const prod = await newProduct.submit();
  const orderList = await new OrderListPage(page).goto();
  const newOrder = await orderList.create();
  await newOrder.fill({ customerId: "cust-ui", status: "Draft", placedAt: "2024-01-01T00:00" });
  const ord = await newOrder.submit();
  await (await new OrderDetailPage(page, ord.id).goto()).addLine({ productId: prod.id, qty: 3 });
  await (await new OrderDetailPage(page, ord.id).goto()).confirm();
  const read = await new OrderDetailPage(page, ord.id).goto();
  await expect(read.field("status")).toHaveText("Confirmed");
  await expect(read.linesRows()).toHaveCount(1);
});

test("place an order via the workflow UI", async ({ page }) => {
  const productList = await new ProductListPage(page).goto();
  const newProduct = await productList.create();
  await newProduct.fill({ sku: "WIDGET-UI-2", price: { amount: "7.5", currency: "USD" } });
  const prod = await newProduct.submit();
  await new PlaceOrderWorkflowPage(page).run({ customerId: "cust-wf", productId: prod.id, quantity: 2 });
});

