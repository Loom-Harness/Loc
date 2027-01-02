// Auto-generated.  Do not edit by hand.
import { Link as RouterLink } from "react-router";
import { useNavigate } from "../../lib/page-per-path";
import { CreateProductRequest, type CreateProductFormState, useCreateProduct } from "../../api/product";
import { t } from "../../i18n";
import { applyServerErrors } from "../../lib/apply-server-errors";
import { CURRENCY_VALUES, currencyLabel } from "../../lib/enums";
import { FormFailure } from "../../lib/form-failure";
import { useFormWrite } from "../../lib/write";
import { zodResolver } from "../../lib/zod-resolver";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useForm } from "react-hook-form";
import { toast as sonnerToast } from "sonner";

export default function ProductNew() {
  const navigate = useNavigate();
  const create = useFormWrite(useCreateProduct());
  const form = useForm<CreateProductFormState, unknown, CreateProductRequest>({
    resolver: zodResolver(CreateProductRequest),
    defaultValues: { sku: "", price: { amount: "0", currency: undefined! } },
  });
  return (
    <div className="flex flex-col gap-4 [&>button]:self-start" data-testid="products-new-page">
      <nav aria-label={t("pack.shadcn.breadcrumbsLandmark.dfc3fw", "Breadcrumb")} className="app-breadcrumbs flex items-center gap-2 text-sm text-muted-foreground">
        <RouterLink to="/" className="text-primary hover:underline">{t("WebApp.page.New.anchor.n0mxf2", "Home")}</RouterLink>
    
        <RouterLink to="/products" className="text-primary hover:underline">{t("Products.Product.name.other", "Products")}</RouterLink>
    
        <p className="text-sm leading-relaxed">{t("WebApp.page.New.text.2ludo1", "New")}</p>
      </nav>
      <h2 className="text-2xl font-semibold tracking-tight">{t("WebApp.page.New.heading.lcl3va", "Create product")}</h2>
      <Card>
        <CardContent className="flex flex-col gap-4 [&>button]:self-start pt-4"><Form {...form}>
          <form onSubmit={form.handleSubmit(async (values) => {
                  try {
                    const created = await create.send(values);
                    sonnerToast.success(t("chrome.created.Product", "Product created"));
                    navigate(`/products/${created.id}`);
                  } catch (e) {
                    applyServerErrors({ error: e, setError: form.setError, fieldMap: {} as const, fields: Object.keys(form.getValues()) });
                  }
                })} data-testid="products-new">
            <div className="flex flex-col gap-4">
              <FormField
              control={form.control}
              name="sku"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{ t("Products.Product.field.sku", "Sku") }</FormLabel>
                  <FormControl>
                    <Input data-testid="products-new-input-sku" {...field} value={(field.value as string) ?? ""} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
    
              <div data-testid="products-new-input-price" className="space-y-3 rounded-lg border bg-muted/30 p-4">
              <p className="text-sm font-medium">{ t("Products.Product.field.price", "Price") }</p>
              <div className="space-y-3">
                <FormField
              control={form.control}
              name="price.amount"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{ t("Products.Money.field.amount", "Amount") }</FormLabel>
                  <FormControl>
                    <Input
                      type="text"
                      inputMode="decimal"
                      data-testid="products-new-input-price-amount"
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
    
    <FormField
              control={form.control}
              name="price.currency"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{ t("Products.Money.field.currency", "Currency") }</FormLabel>
                  <Select onValueChange={field.onChange} value={(field.value as string) ?? ""}>
                    <FormControl>
                      <SelectTrigger data-testid="products-new-input-price-currency">
                        <SelectValue placeholder={t("chrome.selectPlaceholder", "Select…")} />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      { CURRENCY_VALUES.map((value: string) => (
                        <SelectItem key={value} value={value}>{ currencyLabel(value) }</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
    
              </div>
            </div>
    
              <FormFailure error={form.formState.errors.root?.submit} testid="products-new-error" href={ create.earlier === undefined ? undefined : create.earlier === "unknown" ? "/products" : `/products/${create.earlier.saved.id}` } />
              <div className="mt-4 flex justify-end gap-2">
                <Button type="submit" disabled={ create.isPending || form.formState.isSubmitting } data-testid="products-new-submit">{t("Products.Product.op.create", "Create")}</Button>
              </div>
            </div>
          </form>
        </Form></CardContent>
      </Card>
    </div>
  );
}
