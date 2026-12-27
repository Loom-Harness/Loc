// Auto-generated.  Do not edit by hand.
import { useState } from "react";
import { useParams, useNavigate, Link as RouterLink } from "react-router";
import { ApiError } from "../../api/client";
import { ProductResponse, UpdateProductRequest, type UpdateProductFormState, useUpdateProduct } from "../../api/product";
import { t } from "../../i18n";
import { applyServerErrors } from "../../lib/apply-server-errors";
import { FormFailure } from "../../lib/form-failure";
import { KeyValueRow, MoneyValue } from "../../lib/format";
import { showRefusalToast } from "../../lib/refusal-toast";
import { zodResolver } from "../../lib/zod-resolver";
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
function UpdateProductDialog({ mutation, record }: { mutation: ReturnType<typeof useUpdateProduct>; record: ProductResponse }) {
  const [open, setOpen] = useState(false);
  // The version the form was filled from.  The page may load a newer one while
  // the dialog is open.
  const [filledFrom, setFilledFrom] = useState(record.rowVersion);
  const form = useForm<UpdateProductFormState, unknown, UpdateProductRequest>({
    resolver: zodResolver(UpdateProductRequest),
    defaultValues: { sku: record.sku, price: { ...record.price } },
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(opening) => {
        if (opening) {
          form.reset({ sku: record.sku, price: { ...record.price } });
          setFilledFrom(record.rowVersion);
        }
        setOpen(opening);
      }}
    >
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
              try {
                await mutation.mutateAsync({ ...values, "if-match": filledFrom });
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
                  {(["AED","AFN","ALL","AMD","ANG","AOA","ARS","AUD","AWG","AZN","BAM","BBD","BDT","BGN","BHD","BIF","BMD","BND","BOB","BRL","BSD","BTN","BWP","BYN","BZD","CAD","CDF","CHF","CLP","CNY","COP","CRC","CUP","CVE","CZK","DJF","DKK","DOP","DZD","EGP","ERN","ETB","EUR","FJD","FKP","GBP","GEL","GHS","GIP","GMD","GNF","GTQ","GYD","HKD","HNL","HTG","HUF","IDR","ILS","INR","IQD","IRR","ISK","JMD","JOD","JPY","KES","KGS","KHR","KMF","KPW","KRW","KWD","KYD","KZT","LAK","LBP","LKR","LRD","LSL","LYD","MAD","MDL","MGA","MKD","MMK","MNT","MOP","MRU","MUR","MVR","MWK","MXN","MYR","MZN","NAD","NGN","NIO","NOK","NPR","NZD","OMR","PAB","PEN","PGK","PHP","PKR","PLN","PYG","QAR","RON","RSD","RUB","RWF","SAR","SBD","SCR","SDG","SEK","SGD","SHP","SLE","SOS","SRD","SSP","STN","SVC","SYP","SZL","THB","TJS","TMT","TND","TOP","TRY","TTD","TWD","TZS","UAH","UGX","USD","UYU","UZS","VES","VND","VUV","WST","XAF","XCD","XCG","XOF","XPF","YER","ZAR","ZMW","ZWG"]).map((value: string) => (
                    <SelectItem key={value} value={value}>{ (((v: string | null | undefined): string => v == null ? "" : ({ "AED": t("Products.Currency.value.AED", "AED"), "AFN": t("Products.Currency.value.AFN", "AFN"), "ALL": t("Products.Currency.value.ALL", "ALL"), "AMD": t("Products.Currency.value.AMD", "AMD"), "ANG": t("Products.Currency.value.ANG", "ANG"), "AOA": t("Products.Currency.value.AOA", "AOA"), "ARS": t("Products.Currency.value.ARS", "ARS"), "AUD": t("Products.Currency.value.AUD", "AUD"), "AWG": t("Products.Currency.value.AWG", "AWG"), "AZN": t("Products.Currency.value.AZN", "AZN"), "BAM": t("Products.Currency.value.BAM", "BAM"), "BBD": t("Products.Currency.value.BBD", "BBD"), "BDT": t("Products.Currency.value.BDT", "BDT"), "BGN": t("Products.Currency.value.BGN", "BGN"), "BHD": t("Products.Currency.value.BHD", "BHD"), "BIF": t("Products.Currency.value.BIF", "BIF"), "BMD": t("Products.Currency.value.BMD", "BMD"), "BND": t("Products.Currency.value.BND", "BND"), "BOB": t("Products.Currency.value.BOB", "BOB"), "BRL": t("Products.Currency.value.BRL", "BRL"), "BSD": t("Products.Currency.value.BSD", "BSD"), "BTN": t("Products.Currency.value.BTN", "BTN"), "BWP": t("Products.Currency.value.BWP", "BWP"), "BYN": t("Products.Currency.value.BYN", "BYN"), "BZD": t("Products.Currency.value.BZD", "BZD"), "CAD": t("Products.Currency.value.CAD", "CAD"), "CDF": t("Products.Currency.value.CDF", "CDF"), "CHF": t("Products.Currency.value.CHF", "CHF"), "CLP": t("Products.Currency.value.CLP", "CLP"), "CNY": t("Products.Currency.value.CNY", "CNY"), "COP": t("Products.Currency.value.COP", "COP"), "CRC": t("Products.Currency.value.CRC", "CRC"), "CUP": t("Products.Currency.value.CUP", "CUP"), "CVE": t("Products.Currency.value.CVE", "CVE"), "CZK": t("Products.Currency.value.CZK", "CZK"), "DJF": t("Products.Currency.value.DJF", "DJF"), "DKK": t("Products.Currency.value.DKK", "DKK"), "DOP": t("Products.Currency.value.DOP", "DOP"), "DZD": t("Products.Currency.value.DZD", "DZD"), "EGP": t("Products.Currency.value.EGP", "EGP"), "ERN": t("Products.Currency.value.ERN", "ERN"), "ETB": t("Products.Currency.value.ETB", "ETB"), "EUR": t("Products.Currency.value.EUR", "EUR"), "FJD": t("Products.Currency.value.FJD", "FJD"), "FKP": t("Products.Currency.value.FKP", "FKP"), "GBP": t("Products.Currency.value.GBP", "GBP"), "GEL": t("Products.Currency.value.GEL", "GEL"), "GHS": t("Products.Currency.value.GHS", "GHS"), "GIP": t("Products.Currency.value.GIP", "GIP"), "GMD": t("Products.Currency.value.GMD", "GMD"), "GNF": t("Products.Currency.value.GNF", "GNF"), "GTQ": t("Products.Currency.value.GTQ", "GTQ"), "GYD": t("Products.Currency.value.GYD", "GYD"), "HKD": t("Products.Currency.value.HKD", "HKD"), "HNL": t("Products.Currency.value.HNL", "HNL"), "HTG": t("Products.Currency.value.HTG", "HTG"), "HUF": t("Products.Currency.value.HUF", "HUF"), "IDR": t("Products.Currency.value.IDR", "IDR"), "ILS": t("Products.Currency.value.ILS", "ILS"), "INR": t("Products.Currency.value.INR", "INR"), "IQD": t("Products.Currency.value.IQD", "IQD"), "IRR": t("Products.Currency.value.IRR", "IRR"), "ISK": t("Products.Currency.value.ISK", "ISK"), "JMD": t("Products.Currency.value.JMD", "JMD"), "JOD": t("Products.Currency.value.JOD", "JOD"), "JPY": t("Products.Currency.value.JPY", "JPY"), "KES": t("Products.Currency.value.KES", "KES"), "KGS": t("Products.Currency.value.KGS", "KGS"), "KHR": t("Products.Currency.value.KHR", "KHR"), "KMF": t("Products.Currency.value.KMF", "KMF"), "KPW": t("Products.Currency.value.KPW", "KPW"), "KRW": t("Products.Currency.value.KRW", "KRW"), "KWD": t("Products.Currency.value.KWD", "KWD"), "KYD": t("Products.Currency.value.KYD", "KYD"), "KZT": t("Products.Currency.value.KZT", "KZT"), "LAK": t("Products.Currency.value.LAK", "LAK"), "LBP": t("Products.Currency.value.LBP", "LBP"), "LKR": t("Products.Currency.value.LKR", "LKR"), "LRD": t("Products.Currency.value.LRD", "LRD"), "LSL": t("Products.Currency.value.LSL", "LSL"), "LYD": t("Products.Currency.value.LYD", "LYD"), "MAD": t("Products.Currency.value.MAD", "MAD"), "MDL": t("Products.Currency.value.MDL", "MDL"), "MGA": t("Products.Currency.value.MGA", "MGA"), "MKD": t("Products.Currency.value.MKD", "MKD"), "MMK": t("Products.Currency.value.MMK", "MMK"), "MNT": t("Products.Currency.value.MNT", "MNT"), "MOP": t("Products.Currency.value.MOP", "MOP"), "MRU": t("Products.Currency.value.MRU", "MRU"), "MUR": t("Products.Currency.value.MUR", "MUR"), "MVR": t("Products.Currency.value.MVR", "MVR"), "MWK": t("Products.Currency.value.MWK", "MWK"), "MXN": t("Products.Currency.value.MXN", "MXN"), "MYR": t("Products.Currency.value.MYR", "MYR"), "MZN": t("Products.Currency.value.MZN", "MZN"), "NAD": t("Products.Currency.value.NAD", "NAD"), "NGN": t("Products.Currency.value.NGN", "NGN"), "NIO": t("Products.Currency.value.NIO", "NIO"), "NOK": t("Products.Currency.value.NOK", "NOK"), "NPR": t("Products.Currency.value.NPR", "NPR"), "NZD": t("Products.Currency.value.NZD", "NZD"), "OMR": t("Products.Currency.value.OMR", "OMR"), "PAB": t("Products.Currency.value.PAB", "PAB"), "PEN": t("Products.Currency.value.PEN", "PEN"), "PGK": t("Products.Currency.value.PGK", "PGK"), "PHP": t("Products.Currency.value.PHP", "PHP"), "PKR": t("Products.Currency.value.PKR", "PKR"), "PLN": t("Products.Currency.value.PLN", "PLN"), "PYG": t("Products.Currency.value.PYG", "PYG"), "QAR": t("Products.Currency.value.QAR", "QAR"), "RON": t("Products.Currency.value.RON", "RON"), "RSD": t("Products.Currency.value.RSD", "RSD"), "RUB": t("Products.Currency.value.RUB", "RUB"), "RWF": t("Products.Currency.value.RWF", "RWF"), "SAR": t("Products.Currency.value.SAR", "SAR"), "SBD": t("Products.Currency.value.SBD", "SBD"), "SCR": t("Products.Currency.value.SCR", "SCR"), "SDG": t("Products.Currency.value.SDG", "SDG"), "SEK": t("Products.Currency.value.SEK", "SEK"), "SGD": t("Products.Currency.value.SGD", "SGD"), "SHP": t("Products.Currency.value.SHP", "SHP"), "SLE": t("Products.Currency.value.SLE", "SLE"), "SOS": t("Products.Currency.value.SOS", "SOS"), "SRD": t("Products.Currency.value.SRD", "SRD"), "SSP": t("Products.Currency.value.SSP", "SSP"), "STN": t("Products.Currency.value.STN", "STN"), "SVC": t("Products.Currency.value.SVC", "SVC"), "SYP": t("Products.Currency.value.SYP", "SYP"), "SZL": t("Products.Currency.value.SZL", "SZL"), "THB": t("Products.Currency.value.THB", "THB"), "TJS": t("Products.Currency.value.TJS", "TJS"), "TMT": t("Products.Currency.value.TMT", "TMT"), "TND": t("Products.Currency.value.TND", "TND"), "TOP": t("Products.Currency.value.TOP", "TOP"), "TRY": t("Products.Currency.value.TRY", "TRY"), "TTD": t("Products.Currency.value.TTD", "TTD"), "TWD": t("Products.Currency.value.TWD", "TWD"), "TZS": t("Products.Currency.value.TZS", "TZS"), "UAH": t("Products.Currency.value.UAH", "UAH"), "UGX": t("Products.Currency.value.UGX", "UGX"), "USD": t("Products.Currency.value.USD", "USD"), "UYU": t("Products.Currency.value.UYU", "UYU"), "UZS": t("Products.Currency.value.UZS", "UZS"), "VES": t("Products.Currency.value.VES", "VES"), "VND": t("Products.Currency.value.VND", "VND"), "VUV": t("Products.Currency.value.VUV", "VUV"), "WST": t("Products.Currency.value.WST", "WST"), "XAF": t("Products.Currency.value.XAF", "XAF"), "XCD": t("Products.Currency.value.XCD", "XCD"), "XCG": t("Products.Currency.value.XCG", "XCG"), "XOF": t("Products.Currency.value.XOF", "XOF"), "XPF": t("Products.Currency.value.XPF", "XPF"), "YER": t("Products.Currency.value.YER", "YER"), "ZAR": t("Products.Currency.value.ZAR", "ZAR"), "ZMW": t("Products.Currency.value.ZMW", "ZMW"), "ZWG": t("Products.Currency.value.ZWG", "ZWG") } as Record<string, string>)[v] ?? v))(value) }</SelectItem>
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
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const product = useProductById(id);
  const deleteProduct = useDeleteProduct();
  const update = useUpdateProduct(id ?? "");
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
              <UpdateProductDialog mutation={ update } record={ product.data! } />
    
            </div>
            <Button onClick={() => { if (!window.confirm(t("chrome.deleteConfirm.Product", "Delete this product?"))) return; const visit = window.history.state?.key; void deleteProduct.mutateAsync(id ?? "").then(() => { if (window.history.state?.key === visit) { navigate("/products"); } }, showRefusalToast); }} disabled={deleteProduct.isPending} aria-busy={deleteProduct.isPending} data-testid="products-destroy">{t("chrome.deleteEntity.Product", "Delete Product")}</Button>
    
          </div>
        ) }
      </>
    </div>
  );
}
