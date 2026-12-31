// Auto-generated.  Do not edit by hand.
import { useState } from "react";
import { useParams, Link as RouterLink } from "react-router";
import { useNavigate } from "../../lib/page-per-path";
import { ApiError } from "../../api/client";
import { ProductResponse, UpdateProductRequest, type UpdateProductFormState, useUpdateProduct } from "../../api/product";
import { t } from "../../i18n";
import { applyServerErrors } from "../../lib/apply-server-errors";
import { CURRENCY_VALUES, currencyLabel } from "../../lib/enums";
import { FormFailure } from "../../lib/form-failure";
import { KeyValueRow, MoneyValue } from "../../lib/format";
import { refusingBlanks, zodResolver } from "../../lib/zod-resolver";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useForm } from "react-hook-form";
import { toast as sonnerToast } from "sonner";
import { useProductById } from "../../api/product";
import { useDeleteProduct } from "../../api/product";
function UpdateProductDialog({ mutation, id, record }: { mutation: ReturnType<typeof useUpdateProduct>; id: string; record: ProductResponse }) {
  // What the open dialog sends; there is none while it is closed.
  const [draft, setDraft] = useState<ReturnType<typeof mutation.begin>>();
  const form = useForm<UpdateProductFormState, unknown, UpdateProductRequest>({
    resolver: refusingBlanks(zodResolver(UpdateProductRequest), ["price.amount"]),
    defaultValues: { sku: record.sku, price: { ...record.price } },
  });
  const setOpen = (opening: boolean) => {
    if (opening) form.reset({ sku: record.sku, price: { ...record.price } });
    setDraft(opening ? mutation.begin({ id, rowVersion: record.rowVersion }) : undefined);
  };
  return (
    <Dialog open={draft !== undefined} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="default" data-testid="products-op-update">{t("Products.Product.op.update", "Update")}</Button>
      </DialogTrigger>
      <DialogContent data-testid="products-op-update-form" closeLabel={ t("chrome.close", "Close") }>
        <DialogHeader>
          <DialogTitle>{t("Products.Product.op.update", "Update")}</DialogTitle>
        </DialogHeader>
        <Form {...form}>
          <form
            onSubmit={form.handleSubmit(async (values) => {
              if (!draft) throw new Error("a closed dialog has nothing to send");
              try {
                await draft.send(values);
                sonnerToast.success(t("chrome.operationDone", "Done"));
                setOpen(false);
              } catch (e) {
                applyServerErrors({ error: e, setError: form.setError, fieldMap: {} as const, fields: Object.keys(form.getValues()) });
              }
            })}
          >
            <div className="flex flex-col gap-4">
              <FormField
          control={form.control}
          name="sku"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{ t("Products.Product.field.sku", "Sku") }</FormLabel>
              <FormControl>
                <Input data-testid="products-op-update-input-sku" {...field} value={(field.value as string) ?? ""} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

              <div data-testid="products-op-update-input-price" className="space-y-3 rounded-lg border bg-muted/30 p-4">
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
                  data-testid="products-op-update-input-price-amount"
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
                  <SelectTrigger data-testid="products-op-update-input-price-currency">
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

              <FormFailure error={form.formState.errors.root?.submit} testid="products-op-update-error" />
              <div className="mt-4 flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>{t("chrome.cancel", "Cancel")}</Button>
                <Button type="submit" disabled={mutation.isPending || form.formState.isSubmitting} data-testid="products-op-update-submit">{t("Products.Product.op.update", "Update")}</Button>
              </div>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

export default function ProductDetail() {
  const { id = "" } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const product = useProductById(id);
  const deleteProduct = useDeleteProduct();
  const updateWrite = useUpdateProduct();
  return (
    <div className="flex flex-col gap-4 [&>button]:self-start" data-testid="products-detail">
      <nav aria-label={t("pack.shadcn.breadcrumbsLandmark.dfc3fw", "Breadcrumb")} className="app-breadcrumbs flex items-center gap-2 text-sm text-muted-foreground">
        <RouterLink to="/" className="text-primary hover:underline">{t("WebApp.page.Detail.anchor.n0mxf2", "Home")}</RouterLink>
    
        <RouterLink to="/products" className="text-primary hover:underline">{t("Products.Product.name.other", "Products")}</RouterLink>
    
        <p className="text-sm leading-relaxed">{t("WebApp.page.Detail.text.ei31dg", "Detail")}</p>
      </nav>
      <h2 className="text-2xl font-semibold tracking-tight">{t("WebApp.page.Detail.heading.8ba34l", "Product detail")}</h2>
      <>
        { product.isLoading && (
          <div className="flex flex-col gap-2" aria-hidden="true">
    { Array.from({ length: 3 }).map((_, i) => (
    <Skeleton key={i} className="h-7 rounded-sm" />
    )) }
    </div>
        ) }
        { product.isError && !(product.error instanceof ApiError && product.error.status === 404) && (
          <Alert variant="destructive"><AlertDescription>{t("WebApp.page.Detail.alert.5gt0mm", "Couldn't load product")}</AlertDescription></Alert>
        ) }
        { ((product.error instanceof ApiError && product.error.status === 404) || (!product.isLoading && !product.isError && !product.data)) && (
          <Alert variant="default"><AlertDescription>{t("WebApp.page.Detail.alert.1s47jw", "No product matches that id.")}</AlertDescription></Alert>
        ) }
        { product.data && !(product.error instanceof ApiError && product.error.status === 404) && (
          <div className="flex flex-col gap-4 [&>button]:self-start">
            <Card>
              <CardContent className="flex flex-col gap-4 [&>button]:self-start pt-4"><div className="flex flex-col gap-4 [&>button]:self-start">
                <KeyValueRow label={t("Products.Product.field.sku", "Sku")} data-testid="products-detail-sku"><p className="text-sm leading-relaxed">{product.data.sku}</p></KeyValueRow>
                <KeyValueRow label={t("Products.Product.field.price", "Price")} data-testid="products-detail-price"><MoneyValue value={ product.data.price.amount } currency={ product.data.price.currency } /></KeyValueRow>
                <KeyValueRow label={t("Products.Product.field.display", "Display")} data-testid="products-detail-display"><p className="text-sm leading-relaxed">{product.data.display}</p></KeyValueRow>
              </div></CardContent>
            </Card>
            <div className="flex flex-row items-center gap-2">
              <UpdateProductDialog mutation={ updateWrite } id={ id ?? "" } record={ product.data! } />
    
            </div>
            <Button onClick={() => { if (window.confirm(t("chrome.deleteConfirm.Product", "Delete this product?"))) deleteProduct.click({ id: id ?? "" }, undefined, () => { navigate("/products"); }); }} disabled={deleteProduct.isPending} aria-busy={deleteProduct.isPending} data-testid="products-destroy">{t("chrome.deleteEntity.Product", "Delete Product")}</Button>
          </div>
        ) }
      </>
    </div>
  );
}
