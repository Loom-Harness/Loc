// Auto-generated.  Do not edit by hand.
import type { Page } from "@playwright/test";
import type { PlaceOrderFormState } from "../../../src/api/workflows";

export class PlaceOrderWorkflowPage {
  static readonly url = "/workflows/place_order";
  readonly page: Page;
  constructor(page: Page) {
    this.page = page;
  }

  async goto(): Promise<this> {
    await this.page.goto(PlaceOrderWorkflowPage.url);
    await this.page.getByTestId("workflow-place_order").waitFor();
    return this;
  }

  async fill(input: Partial<PlaceOrderFormState>): Promise<this> {
    if (input.customerId !== undefined) {
      {
        const field = this.page.getByTestId("workflow-place_order-input-customerId");
        const textInput = this.page.locator("input, textarea");
        await field.locator(textInput).or(field.and(textInput)).first().fill(input.customerId!);
      }
    }
    if (input.productId !== undefined) {
      {
        await this.page.getByTestId("workflow-place_order-input-productId").click();
        const option = this.page.getByTestId(`workflow-place_order-input-productId-option-${input.productId!}`);
        await option.waitFor({ state: "visible" });
        await option.click();
      }
    }
    if (input.quantity !== undefined) {
      {
        const field = this.page.getByTestId("workflow-place_order-input-quantity");
        const textInput = this.page.locator("input, textarea");
        await field.locator(textInput).or(field.and(textInput)).first().fill(String(input.quantity));
      }
    }
    return this;
  }

  async submit(): Promise<void> {
    await this.page.getByTestId("workflow-place_order-submit").click();
    await this.page.waitForURL(/\/workflows$/);
  }

  async run(input: PlaceOrderFormState): Promise<void> {
    await this.goto();
    await this.fill(input);
    await this.submit();
  }
}
