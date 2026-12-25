// Auto-generated.  Do not edit by hand.
import { z } from "zod";
import { moneyText } from "../lib/schemas";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, ifMatch, pathSegment } from "./client";

export const CurrencySchema = z.enum(["AED", "AFN", "ALL", "AMD", "ANG", "AOA", "ARS", "AUD", "AWG", "AZN", "BAM", "BBD", "BDT", "BGN", "BHD", "BIF", "BMD", "BND", "BOB", "BRL", "BSD", "BTN", "BWP", "BYN", "BZD", "CAD", "CDF", "CHF", "CLP", "CNY", "COP", "CRC", "CUP", "CVE", "CZK", "DJF", "DKK", "DOP", "DZD", "EGP", "ERN", "ETB", "EUR", "FJD", "FKP", "GBP", "GEL", "GHS", "GIP", "GMD", "GNF", "GTQ", "GYD", "HKD", "HNL", "HTG", "HUF", "IDR", "ILS", "INR", "IQD", "IRR", "ISK", "JMD", "JOD", "JPY", "KES", "KGS", "KHR", "KMF", "KPW", "KRW", "KWD", "KYD", "KZT", "LAK", "LBP", "LKR", "LRD", "LSL", "LYD", "MAD", "MDL", "MGA", "MKD", "MMK", "MNT", "MOP", "MRU", "MUR", "MVR", "MWK", "MXN", "MYR", "MZN", "NAD", "NGN", "NIO", "NOK", "NPR", "NZD", "OMR", "PAB", "PEN", "PGK", "PHP", "PKR", "PLN", "PYG", "QAR", "RON", "RSD", "RUB", "RWF", "SAR", "SBD", "SCR", "SDG", "SEK", "SGD", "SHP", "SLE", "SOS", "SRD", "SSP", "STN", "SVC", "SYP", "SZL", "THB", "TJS", "TMT", "TND", "TOP", "TRY", "TTD", "TWD", "TZS", "UAH", "UGX", "USD", "UYU", "UZS", "VES", "VND", "VUV", "WST", "XAF", "XCD", "XCG", "XOF", "XPF", "YER", "ZAR", "ZMW", "ZWG"]);
export const MoneySchema = z.object({
  amount: moneyText,
  currency: CurrencySchema,
});

export const CreateProductRequest = z.object({
  sku: z.string(),
  price: MoneySchema,
}).refine((data: any) => [...data.sku.trim()].length > 0, { path: ["sku"], message: "Sku is required", params: { code: "Products.Product.rule.skuIsRequired", reads: ["sku"], pointed: true } }).refine((data: any) => /^[A-Z0-9][A-Z0-9-]*$/.test(data.sku) && [...data.sku].length <= 40, { path: ["sku"], message: "Sku must be up to forty uppercase letters digits or dashes", params: { code: "Products.Product.rule.skuMustBeUpToFortyUppercaseLettersDigitsOrDashes", reads: ["sku"], pointed: true } });
export type CreateProductRequest = z.infer<typeof CreateProductRequest>;
/** Pre-parse form shape (z.input) — money fields are decimal strings. */
export type CreateProductFormState = z.input<typeof CreateProductRequest>;
/** Post-parse payload shape (z.output) — money fields are Decimal. */
export type CreateProductPayload = z.output<typeof CreateProductRequest>;

export const UpdateProductRequest = z.object({
  sku: z.string(),
  price: MoneySchema,
}).refine((data: any) => [...data.sku.trim()].length > 0, { path: ["sku"], message: "Sku is required", params: { code: "Products.Product.rule.skuIsRequired", reads: ["sku"], pointed: true } }).refine((data: any) => /^[A-Z0-9][A-Z0-9-]*$/.test(data.sku) && [...data.sku].length <= 40, { path: ["sku"], message: "Sku must be up to forty uppercase letters digits or dashes", params: { code: "Products.Product.rule.skuMustBeUpToFortyUppercaseLettersDigitsOrDashes", reads: ["sku"], pointed: true } });
export type UpdateProductRequest = z.infer<typeof UpdateProductRequest>;
/** Pre-parse form shape (z.input) — money fields are decimal strings. */
export type UpdateProductFormState = z.input<typeof UpdateProductRequest>;
/** Post-parse payload shape (z.output) — money fields are Decimal. */
export type UpdateProductPayload = z.output<typeof UpdateProductRequest>;

export const ProductListQuery = z.object({
  page: z.coerce.number().int().min(1).max(1000000).default(1),
  pageSize: z.coerce.number().int().min(1).max(500).default(20),
  sort: z.string().default("id"),
  dir: z.string().default("asc"),
});
export type ProductListQuery = z.infer<typeof ProductListQuery>;
export type ProductListQueryInput = z.input<typeof ProductListQuery>;

export const ProductResponse = z.object({
  id: z.string(),
  sku: z.string(),
  price: MoneySchema,
  rowVersion: z.number().int(),
  display: z.string(),
});
export type ProductResponse = z.infer<typeof ProductResponse>;
export const ProductListResponse = z.array(ProductResponse);
export type ProductListResponse = z.infer<typeof ProductListResponse>;
export const ProductPaged = z.object({ items: z.array(ProductResponse), page: z.number().int(), pageSize: z.number().int(), total: z.number().int(), totalPages: z.number().int() });
export type ProductPaged = z.infer<typeof ProductPaged>;

export function useProductList(query: ProductListQueryInput = {}) {
  const params = ProductListQuery.parse(query);
  return useQuery({
    queryKey: ["products", "list", params],
    queryFn: async () => {
      const search = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
      const response = await api.get(`/products${search ? "?" + search : ""}`);
      return ProductPaged.parse(response);
    },
  });
}

export function useProductOptions() {
  return useQuery({
    queryKey: ["products", "options"],
    queryFn: async () => {
      const rows: ProductResponse[] = [];
      for (let page = 1; ; page++) {
        const batch = ProductPaged.parse(await api.get(`/products?page=${page}&pageSize=500`));
        rows.push(...batch.items);
        if (page >= batch.totalPages) return rows;
      }
    },
  });
}

export function useProductById(id: string | undefined) {
  return useQuery({
    queryKey: ["products", id],
    enabled: !!id,
    queryFn: async () => {
      const response = await api.get(`/products/${pathSegment(id)}`);
      return ProductResponse.parse(response);
    },
  });
}

export function useCreateProduct() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: CreateProductRequest) => {
      const response = await api.post(`/products`, input);
      return z.object({ id: z.string() }).parse(response);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["products"] }),
  });
}

export function useDeleteProduct() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      await api.delete(`/products/${pathSegment(id)}`);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["products"] }),
  });
}

export function useUpdateProduct(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: UpdateProductRequest) => {
      const loaded = queryClient.getQueryData<ProductResponse>(["products", id]);
      await api.post(`/products/${pathSegment(id)}/update`, input, ifMatch(loaded?.rowVersion));
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["products", id] });
      queryClient.invalidateQueries({ queryKey: ["products"] });
    },
  });
}
