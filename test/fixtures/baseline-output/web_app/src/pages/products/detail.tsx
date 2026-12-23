// Auto-generated.  Do not edit by hand.
import { useParams, useNavigate, Link as RouterLink } from "react-router";
import { ProductResponse, UpdateProductRequest, type UpdateProductFormState, useUpdateProduct } from "../../api/product";
import { t } from "../../i18n";
import { applyServerErrors } from "../../lib/apply-server-errors";
import { fieldErrorText } from "../../lib/field-error";
import { FormFailure } from "../../lib/form-failure";
import { KeyValueRow, MoneyValue } from "../../lib/format";
import { showRefusalToast } from "../../lib/refusal-toast";
import { zodResolver } from "../../lib/zod-resolver";
import { Alert, Anchor, Breadcrumbs, Button, Card, Fieldset, Group, Select, Skeleton, Stack, Text, TextInput, Title } from "@mantine/core";
import { modals } from "@mantine/modals";
import { notifications } from "@mantine/notifications";
import { Controller, useForm } from "react-hook-form";
import { useProductById } from "../../api/product";
import { useDeleteProduct } from "../../api/product";
function openUpdateModal(mut: ReturnType<typeof useUpdateProduct>, record: ProductResponse): void {
  modals.open({
    title: t("Products.Product.op.update", "Update"),
    closeButtonProps: { "aria-label": t("chrome.close", "Close") },
    children: <UpdateForm mut={mut} record={record} onClose={() => modals.closeAll()} />,
  });
}

function UpdateForm({ mut, record, onClose }: { mut: ReturnType<typeof useUpdateProduct>; record: ProductResponse; onClose: () => void }) {
  const { register, handleSubmit, setError, control, formState: { errors } } = useForm<UpdateProductFormState, unknown, UpdateProductRequest>({
    resolver: zodResolver(UpdateProductRequest),
    defaultValues: { sku: record.sku, price: { ...record.price } },
  });
  return (
    <form
      data-testid="products-op-update-form"
      onSubmit={handleSubmit(async (vals) => {
        try {
          await mut.mutateAsync(vals);
          notifications.show({ color: "green", message: t("chrome.operationSucceeded.update", "Update succeeded") });
          onClose();
        } catch (e) {
          applyServerErrors({ error: e, setError, fieldMap: {} as const });
        }
      })}
    >
      <Stack>
        <TextInput label={ t("Products.Product.field.sku", "Sku") } {...register("sku")} data-testid="products-op-update-input-sku" error={fieldErrorText(errors.sku)} />

        <Fieldset legend={ t("Products.Product.field.price", "Price") } variant="filled" radius="md" data-testid="products-op-update-input-price">
          <Stack gap="sm">
            <Controller
          control={control}
          name="price.amount"
          render={({ field }) => (
            <TextInput label={ t("Products.Money.field.amount", "Amount") } data-testid="products-op-update-input-price-amount" inputMode="decimal" value={field.value == null ? "" : String(field.value)} onChange={(e) => field.onChange(e.currentTarget.value)} onBlur={field.onBlur} error={fieldErrorText(errors.price?.amount)} />
          )}
        />

<Controller
          control={control}
          name="price.currency"
          render={({ field }) => (
            <Select label={ t("Products.Money.field.currency", "Currency") } data-testid="products-op-update-input-price-currency" data={ (["AED","AFN","ALL","AMD","ANG","AOA","ARS","AUD","AWG","AZN","BAM","BBD","BDT","BGN","BHD","BIF","BMD","BND","BOB","BRL","BSD","BTN","BWP","BYN","BZD","CAD","CDF","CHF","CLP","CNY","COP","CRC","CUP","CVE","CZK","DJF","DKK","DOP","DZD","EGP","ERN","ETB","EUR","FJD","FKP","GBP","GEL","GHS","GIP","GMD","GNF","GTQ","GYD","HKD","HNL","HTG","HUF","IDR","ILS","INR","IQD","IRR","ISK","JMD","JOD","JPY","KES","KGS","KHR","KMF","KPW","KRW","KWD","KYD","KZT","LAK","LBP","LKR","LRD","LSL","LYD","MAD","MDL","MGA","MKD","MMK","MNT","MOP","MRU","MUR","MVR","MWK","MXN","MYR","MZN","NAD","NGN","NIO","NOK","NPR","NZD","OMR","PAB","PEN","PGK","PHP","PKR","PLN","PYG","QAR","RON","RSD","RUB","RWF","SAR","SBD","SCR","SDG","SEK","SGD","SHP","SLE","SOS","SRD","SSP","STN","SVC","SYP","SZL","THB","TJS","TMT","TND","TOP","TRY","TTD","TWD","TZS","UAH","UGX","USD","UYU","UZS","VES","VND","VUV","WST","XAF","XCD","XCG","XOF","XPF","YER","ZAR","ZMW","ZWG"]).map((v) => ({ value: v, label: (((v: string | null | undefined): string => v == null ? "" : ({ "AED": t("Products.Currency.value.AED", "AED"), "AFN": t("Products.Currency.value.AFN", "AFN"), "ALL": t("Products.Currency.value.ALL", "ALL"), "AMD": t("Products.Currency.value.AMD", "AMD"), "ANG": t("Products.Currency.value.ANG", "ANG"), "AOA": t("Products.Currency.value.AOA", "AOA"), "ARS": t("Products.Currency.value.ARS", "ARS"), "AUD": t("Products.Currency.value.AUD", "AUD"), "AWG": t("Products.Currency.value.AWG", "AWG"), "AZN": t("Products.Currency.value.AZN", "AZN"), "BAM": t("Products.Currency.value.BAM", "BAM"), "BBD": t("Products.Currency.value.BBD", "BBD"), "BDT": t("Products.Currency.value.BDT", "BDT"), "BGN": t("Products.Currency.value.BGN", "BGN"), "BHD": t("Products.Currency.value.BHD", "BHD"), "BIF": t("Products.Currency.value.BIF", "BIF"), "BMD": t("Products.Currency.value.BMD", "BMD"), "BND": t("Products.Currency.value.BND", "BND"), "BOB": t("Products.Currency.value.BOB", "BOB"), "BRL": t("Products.Currency.value.BRL", "BRL"), "BSD": t("Products.Currency.value.BSD", "BSD"), "BTN": t("Products.Currency.value.BTN", "BTN"), "BWP": t("Products.Currency.value.BWP", "BWP"), "BYN": t("Products.Currency.value.BYN", "BYN"), "BZD": t("Products.Currency.value.BZD", "BZD"), "CAD": t("Products.Currency.value.CAD", "CAD"), "CDF": t("Products.Currency.value.CDF", "CDF"), "CHF": t("Products.Currency.value.CHF", "CHF"), "CLP": t("Products.Currency.value.CLP", "CLP"), "CNY": t("Products.Currency.value.CNY", "CNY"), "COP": t("Products.Currency.value.COP", "COP"), "CRC": t("Products.Currency.value.CRC", "CRC"), "CUP": t("Products.Currency.value.CUP", "CUP"), "CVE": t("Products.Currency.value.CVE", "CVE"), "CZK": t("Products.Currency.value.CZK", "CZK"), "DJF": t("Products.Currency.value.DJF", "DJF"), "DKK": t("Products.Currency.value.DKK", "DKK"), "DOP": t("Products.Currency.value.DOP", "DOP"), "DZD": t("Products.Currency.value.DZD", "DZD"), "EGP": t("Products.Currency.value.EGP", "EGP"), "ERN": t("Products.Currency.value.ERN", "ERN"), "ETB": t("Products.Currency.value.ETB", "ETB"), "EUR": t("Products.Currency.value.EUR", "EUR"), "FJD": t("Products.Currency.value.FJD", "FJD"), "FKP": t("Products.Currency.value.FKP", "FKP"), "GBP": t("Products.Currency.value.GBP", "GBP"), "GEL": t("Products.Currency.value.GEL", "GEL"), "GHS": t("Products.Currency.value.GHS", "GHS"), "GIP": t("Products.Currency.value.GIP", "GIP"), "GMD": t("Products.Currency.value.GMD", "GMD"), "GNF": t("Products.Currency.value.GNF", "GNF"), "GTQ": t("Products.Currency.value.GTQ", "GTQ"), "GYD": t("Products.Currency.value.GYD", "GYD"), "HKD": t("Products.Currency.value.HKD", "HKD"), "HNL": t("Products.Currency.value.HNL", "HNL"), "HTG": t("Products.Currency.value.HTG", "HTG"), "HUF": t("Products.Currency.value.HUF", "HUF"), "IDR": t("Products.Currency.value.IDR", "IDR"), "ILS": t("Products.Currency.value.ILS", "ILS"), "INR": t("Products.Currency.value.INR", "INR"), "IQD": t("Products.Currency.value.IQD", "IQD"), "IRR": t("Products.Currency.value.IRR", "IRR"), "ISK": t("Products.Currency.value.ISK", "ISK"), "JMD": t("Products.Currency.value.JMD", "JMD"), "JOD": t("Products.Currency.value.JOD", "JOD"), "JPY": t("Products.Currency.value.JPY", "JPY"), "KES": t("Products.Currency.value.KES", "KES"), "KGS": t("Products.Currency.value.KGS", "KGS"), "KHR": t("Products.Currency.value.KHR", "KHR"), "KMF": t("Products.Currency.value.KMF", "KMF"), "KPW": t("Products.Currency.value.KPW", "KPW"), "KRW": t("Products.Currency.value.KRW", "KRW"), "KWD": t("Products.Currency.value.KWD", "KWD"), "KYD": t("Products.Currency.value.KYD", "KYD"), "KZT": t("Products.Currency.value.KZT", "KZT"), "LAK": t("Products.Currency.value.LAK", "LAK"), "LBP": t("Products.Currency.value.LBP", "LBP"), "LKR": t("Products.Currency.value.LKR", "LKR"), "LRD": t("Products.Currency.value.LRD", "LRD"), "LSL": t("Products.Currency.value.LSL", "LSL"), "LYD": t("Products.Currency.value.LYD", "LYD"), "MAD": t("Products.Currency.value.MAD", "MAD"), "MDL": t("Products.Currency.value.MDL", "MDL"), "MGA": t("Products.Currency.value.MGA", "MGA"), "MKD": t("Products.Currency.value.MKD", "MKD"), "MMK": t("Products.Currency.value.MMK", "MMK"), "MNT": t("Products.Currency.value.MNT", "MNT"), "MOP": t("Products.Currency.value.MOP", "MOP"), "MRU": t("Products.Currency.value.MRU", "MRU"), "MUR": t("Products.Currency.value.MUR", "MUR"), "MVR": t("Products.Currency.value.MVR", "MVR"), "MWK": t("Products.Currency.value.MWK", "MWK"), "MXN": t("Products.Currency.value.MXN", "MXN"), "MYR": t("Products.Currency.value.MYR", "MYR"), "MZN": t("Products.Currency.value.MZN", "MZN"), "NAD": t("Products.Currency.value.NAD", "NAD"), "NGN": t("Products.Currency.value.NGN", "NGN"), "NIO": t("Products.Currency.value.NIO", "NIO"), "NOK": t("Products.Currency.value.NOK", "NOK"), "NPR": t("Products.Currency.value.NPR", "NPR"), "NZD": t("Products.Currency.value.NZD", "NZD"), "OMR": t("Products.Currency.value.OMR", "OMR"), "PAB": t("Products.Currency.value.PAB", "PAB"), "PEN": t("Products.Currency.value.PEN", "PEN"), "PGK": t("Products.Currency.value.PGK", "PGK"), "PHP": t("Products.Currency.value.PHP", "PHP"), "PKR": t("Products.Currency.value.PKR", "PKR"), "PLN": t("Products.Currency.value.PLN", "PLN"), "PYG": t("Products.Currency.value.PYG", "PYG"), "QAR": t("Products.Currency.value.QAR", "QAR"), "RON": t("Products.Currency.value.RON", "RON"), "RSD": t("Products.Currency.value.RSD", "RSD"), "RUB": t("Products.Currency.value.RUB", "RUB"), "RWF": t("Products.Currency.value.RWF", "RWF"), "SAR": t("Products.Currency.value.SAR", "SAR"), "SBD": t("Products.Currency.value.SBD", "SBD"), "SCR": t("Products.Currency.value.SCR", "SCR"), "SDG": t("Products.Currency.value.SDG", "SDG"), "SEK": t("Products.Currency.value.SEK", "SEK"), "SGD": t("Products.Currency.value.SGD", "SGD"), "SHP": t("Products.Currency.value.SHP", "SHP"), "SLE": t("Products.Currency.value.SLE", "SLE"), "SOS": t("Products.Currency.value.SOS", "SOS"), "SRD": t("Products.Currency.value.SRD", "SRD"), "SSP": t("Products.Currency.value.SSP", "SSP"), "STN": t("Products.Currency.value.STN", "STN"), "SVC": t("Products.Currency.value.SVC", "SVC"), "SYP": t("Products.Currency.value.SYP", "SYP"), "SZL": t("Products.Currency.value.SZL", "SZL"), "THB": t("Products.Currency.value.THB", "THB"), "TJS": t("Products.Currency.value.TJS", "TJS"), "TMT": t("Products.Currency.value.TMT", "TMT"), "TND": t("Products.Currency.value.TND", "TND"), "TOP": t("Products.Currency.value.TOP", "TOP"), "TRY": t("Products.Currency.value.TRY", "TRY"), "TTD": t("Products.Currency.value.TTD", "TTD"), "TWD": t("Products.Currency.value.TWD", "TWD"), "TZS": t("Products.Currency.value.TZS", "TZS"), "UAH": t("Products.Currency.value.UAH", "UAH"), "UGX": t("Products.Currency.value.UGX", "UGX"), "USD": t("Products.Currency.value.USD", "USD"), "UYU": t("Products.Currency.value.UYU", "UYU"), "UZS": t("Products.Currency.value.UZS", "UZS"), "VES": t("Products.Currency.value.VES", "VES"), "VND": t("Products.Currency.value.VND", "VND"), "VUV": t("Products.Currency.value.VUV", "VUV"), "WST": t("Products.Currency.value.WST", "WST"), "XAF": t("Products.Currency.value.XAF", "XAF"), "XCD": t("Products.Currency.value.XCD", "XCD"), "XCG": t("Products.Currency.value.XCG", "XCG"), "XOF": t("Products.Currency.value.XOF", "XOF"), "XPF": t("Products.Currency.value.XPF", "XPF"), "YER": t("Products.Currency.value.YER", "YER"), "ZAR": t("Products.Currency.value.ZAR", "ZAR"), "ZMW": t("Products.Currency.value.ZMW", "ZMW"), "ZWG": t("Products.Currency.value.ZWG", "ZWG") } as Record<string, string>)[v] ?? v))(v) })) } allowDeselect={false} value={field.value as string} onChange={(v) => field.onChange(v)} error={fieldErrorText(errors.price?.currency)} />
          )}
        />

          </Stack>
        </Fieldset>

        <FormFailure error={errors.root?.submit} testid="products-op-update-error" />
        <Group justify="flex-end" gap="xs" mt="md">
          <Button variant="default" onClick={onClose}>{t("chrome.cancel", "Cancel")}</Button>
          <Button type="submit" loading={mut.isPending} data-testid="products-op-update-submit">{t("Products.Product.op.update", "Update")}</Button>
        </Group>
      </Stack>
    </form>
  );
}

export default function ProductDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const productById = useProductById(id);
  const deleteProduct = useDeleteProduct();
  const update = useUpdateProduct(id ?? "");
  return (
    <Stack gap="md" data-testid="products-detail">
      <Breadcrumbs>
        <Anchor component={RouterLink} to="/">{t("WebApp.page.Detail.anchor.n0mxf2", "Home")}</Anchor>
        <Anchor component={RouterLink} to="/products">{t("Products.Product.name.other", "Products")}</Anchor>
        <Text>{t("WebApp.page.Detail.text.ei31dg", "Detail")}</Text>
      </Breadcrumbs>
      <Title order={2}>{t("WebApp.page.Detail.heading.8ba34l", "Product detail")}</Title>
      <>
        { productById.isLoading && (
          <Stack gap="xs" aria-hidden="true">
    { Array.from({ length: 3 }).map((_, i) => (
    <Skeleton key={i} height={ 28 } radius="sm" />
    )) }
    </Stack>
        ) }
        { productById.isError && (
          <Alert color="red" variant="light">{t("WebApp.page.Detail.alert.5gt0mm", "Couldn't load product")}</Alert>
        ) }
        { !productById.isLoading && !productById.isError && !productById.data && (
          <Alert color="yellow" variant="light">{t("WebApp.page.Detail.alert.1s47jw", "No product matches that id.")}</Alert>
        ) }
        { productById.data && (
          <Stack gap="md">
            <Card withBorder padding="md">
              <Stack gap="md">
                <KeyValueRow label={t("Products.Product.field.sku", "Sku")} data-testid="products-detail-sku"><Text>{productById.data.sku}</Text></KeyValueRow>
                <KeyValueRow label={t("WebApp.page.Detail.keyValue.6rtmhu", "Price Amount")}><MoneyValue value={ productById.data.price.amount } /></KeyValueRow>
                <KeyValueRow label={t("WebApp.page.Detail.keyValue.vd0zdh", "Price Currency")}><Text>{productById.data.price.currency}</Text></KeyValueRow>
                <KeyValueRow label={t("Products.Product.field.display", "Display")} data-testid="products-detail-display"><Text>{productById.data.display}</Text></KeyValueRow>
              </Stack>
            </Card>
            <Group gap="xs">
              <Button variant="filled" onClick={() => openUpdateModal(update, productById.data!)} data-testid="products-op-update">{t("Products.Product.op.update", "Update")}</Button>
    
            </Group>
            <Button onClick={() => { if (window.confirm(t("chrome.deleteConfirm.Product", "Delete this product?"))) void deleteProduct.mutateAsync(id ?? "").then(() => { navigate("/products"); }, showRefusalToast); }} loading={deleteProduct.isPending} data-testid="products-destroy">{t("chrome.deleteEntity.Product", "Delete Product")}</Button>
          </Stack>
        ) }
      </>
    </Stack>
  );
}
