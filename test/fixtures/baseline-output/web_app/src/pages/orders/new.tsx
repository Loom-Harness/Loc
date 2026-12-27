// Auto-generated.  Do not edit by hand.
import { useNavigate, Link as RouterLink } from "react-router";
import { CreateOrderRequest, useCreateOrder } from "../../api/order";
import { t } from "../../i18n";
import { applyServerErrors } from "../../lib/apply-server-errors";
import { FormFailure } from "../../lib/form-failure";
import { zodResolver } from "../../lib/zod-resolver";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { DateTimeInput } from "@/components/ui/datetime-input";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useForm } from "react-hook-form";
import { toast as sonnerToast } from "sonner";

export default function OrderNew() {
  const navigate = useNavigate();
  const create = useCreateOrder();
  const form = useForm<CreateOrderRequest>({
    resolver: zodResolver(CreateOrderRequest),
    defaultValues: { customerId: "", status: undefined!, placedAt: "" },
  });
  return (
    <div className="flex flex-col gap-4 [&>button]:self-start" data-testid="orders-new-page">
      <nav aria-label={t("pack.shadcn.breadcrumbsLandmark.dfc3fw", "Breadcrumb")} className="app-breadcrumbs flex items-center gap-2 text-sm text-muted-foreground">
        <RouterLink to="/" className="text-primary hover:underline">{t("WebApp.page.New.anchor.n0mxf2", "Home")}</RouterLink>
    
        <RouterLink to="/orders" className="text-primary hover:underline">{t("Orders.Order.name.other", "Orders")}</RouterLink>
    
        <p className="text-sm leading-relaxed">{t("WebApp.page.New.text.2ludo1", "New")}</p>
      </nav>
      <h2 className="text-2xl font-semibold tracking-tight">{t("WebApp.page.New.heading.9g1249", "Create order")}</h2>
      <Card>
        <CardContent className="flex flex-col gap-4 [&>button]:self-start pt-4"><Form {...form}>
          <form onSubmit={form.handleSubmit(async (values) => {
                  // The router names every visit of a page: a slow save does not pull
                  // the user off the one they have moved on to.
                  const visit = window.history.state?.key;
                  try {
                    const created = await create.mutateAsync(values);
                    sonnerToast.success(t("chrome.created.Order", "Order created"));
                    if (window.history.state?.key === visit) {
                      navigate(`/orders/${created.id}`);
                    }
                  } catch (e) {
                    applyServerErrors({ error: e, setError: form.setError, fieldMap: {} as const, fields: Object.keys(form.getValues()) });
                  }
                })} data-testid="orders-new">
            <div className="flex flex-col gap-4">
              <FormField
              control={form.control}
              name="customerId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{ t("Orders.Order.field.customerId", "Customer Id") }</FormLabel>
                  <FormControl>
                    <Input data-testid="orders-new-input-customerId" {...field} value={(field.value as string) ?? ""} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
    
              <FormField
              control={form.control}
              name="status"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{ t("Orders.Order.field.status", "Status") }</FormLabel>
                  <Select onValueChange={field.onChange} value={(field.value as string) ?? ""}>
                    <FormControl>
                      <SelectTrigger data-testid="orders-new-input-status">
                        <SelectValue placeholder={t("chrome.selectPlaceholder", "Select…")} />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {(["Draft","Confirmed","Shipped","Cancelled"]).map((value: string) => (
                        <SelectItem key={value} value={value}>{ (((v: string | null | undefined): string => v == null ? "" : ({ "Draft": t("Orders.OrderStatus.value.Draft", "Draft"), "Confirmed": t("Orders.OrderStatus.value.Confirmed", "Confirmed"), "Shipped": t("Orders.OrderStatus.value.Shipped", "Shipped"), "Cancelled": t("Orders.OrderStatus.value.Cancelled", "Cancelled") } as Record<string, string>)[v] ?? v))(value) }</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
    
              <FormField
              control={form.control}
              name="placedAt"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{ t("Orders.Order.field.placedAt", "Placed At") }</FormLabel>
                  <FormControl>
                    <DateTimeInput data-testid="orders-new-input-placedAt" {...field} value={(field.value as string) ?? ""} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
    
              <FormFailure error={form.formState.errors.root?.submit} testid="orders-new-error" />
              <div className="mt-4 flex justify-end gap-2">
                <Button type="submit" disabled={ create.isPending } data-testid="orders-new-submit">{t("Orders.Order.op.create", "Create")}</Button>
              </div>
            </div>
          </form>
        </Form></CardContent>
      </Card>
    </div>
  );
}
