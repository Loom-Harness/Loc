// Auto-generated.  Do not edit by hand.
import { useNavigate, Link as RouterLink } from "react-router";
import { useProductOptions } from "../../api/product";
import { PlaceOrderRequest, type PlaceOrderFormState, usePlaceOrderWorkflow } from "../../api/workflows";
import { t } from "../../i18n";
import { applyServerErrors } from "../../lib/apply-server-errors";
import { FormFailure } from "../../lib/form-failure";
import { ReadFailure } from "../../lib/read-failure";
import { zodResolver } from "../../lib/zod-resolver";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useForm } from "react-hook-form";
import { toast as sonnerToast } from "sonner";

export default function PlaceOrderWorkflow() {
  const navigate = useNavigate();
  const run = usePlaceOrderWorkflow();
  const products = useProductOptions();
  const form = useForm<PlaceOrderFormState, unknown, PlaceOrderRequest>({
    resolver: zodResolver(PlaceOrderRequest),
    defaultValues: { customerId: "", productId: "", quantity: 0 },
  });
  return (
    <div className="flex flex-col gap-4 [&>button]:self-start" data-testid="workflow-place_order-page">
      <nav aria-label={t("pack.shadcn.breadcrumbsLandmark.dfc3fw", "Breadcrumb")} className="app-breadcrumbs flex items-center gap-2 text-sm text-muted-foreground">
        <RouterLink to="/" className="text-primary hover:underline">{t("WebApp.page.PlaceOrderWorkflow.anchor.n0mxf2", "Home")}</RouterLink>
    
        <RouterLink to="/workflows" className="text-primary hover:underline">{t("WebApp.page.PlaceOrderWorkflow.anchor.qrue75", "Workflows")}</RouterLink>
    
        <p className="text-sm leading-relaxed">{t("Orders.placeOrder.name.one", "Place Order")}</p>
      </nav>
      <h2 className="text-2xl font-semibold tracking-tight">{t("Orders.placeOrder.name.one", "Place Order")}</h2>
      <Card>
        <CardContent className="flex flex-col gap-4 [&>button]:self-start pt-4"><Form {...form}>
          <form onSubmit={form.handleSubmit(async (values) => {
                  // The router names every visit of a page: a slow save does not pull
                  // the user off the one they have moved on to.
                  const visit = window.history.state?.key;
                  try {
                    await run.mutateAsync(values);
                    sonnerToast.success(t("chrome.operationDone", "Done"));
                    if (window.history.state?.key === visit) {
                      navigate("/workflows");
                    }
                  } catch (e) {
                    applyServerErrors({ error: e, setError: form.setError, fieldMap: {} as const, fields: Object.keys(form.getValues()) });
                  }
                })} data-testid="workflow-place_order">
            <div className="flex flex-col gap-4">
              <FormField
              control={form.control}
              name="customerId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{ t("Orders.placeOrder.field.customerId", "Customer Id") }</FormLabel>
                  <FormControl>
                    <Input data-testid="workflow-place_order-input-customerId" {...field} value={(field.value as string) ?? ""} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
    
              <FormField
              control={form.control}
              name="productId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{ t("Orders.placeOrder.picker.productId", "Product") }</FormLabel>
                  <Select onValueChange={field.onChange} value={(field.value as string) ?? ""}>
                    <FormControl>
                      <SelectTrigger data-testid="workflow-place_order-input-productId">
                        <SelectValue placeholder={t("chrome.selectPlaceholder", "Select…")} />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {(products.data ?? []).map((option) => (
                        <SelectItem key={option.id} value={option.id} data-testid={`workflow-place_order-input-productId-option-${option.id}`}>
                          {option.display }
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                  { products.isError && (<ReadFailure error={products.error} onRetry={() => { void products.refetch(); }} className="text-sm text-destructive" testid="workflow-place_order-input-productId-failure" />) }
                </FormItem>
              )}
            />
    
              <FormField
              control={form.control}
              name="quantity"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{ t("Orders.placeOrder.field.quantity", "Quantity") }</FormLabel>
                  <FormControl>
                    <Input
                      type="text"
                      inputMode="numeric"
                      data-testid="workflow-place_order-input-quantity"
                      value={field.value == null ? "" : String(field.value)}
                      onChange={(e) => field.onChange(e.target.value)}
                      onBlur={field.onBlur}
                      ref={field.ref}
                      name={field.name}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
    
              <FormFailure error={form.formState.errors.root?.submit} testid="workflow-place_order-error" />
              <div className="mt-4 flex justify-end gap-2">
                <Button type="submit" disabled={ run.isPending } data-testid="workflow-place_order-submit">{t("Orders.placeOrder.op.run", "Place Order")}</Button>
              </div>
            </div>
          </form>
        </Form></CardContent>
      </Card>
    </div>
  );
}
