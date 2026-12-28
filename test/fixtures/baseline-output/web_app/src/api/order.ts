// Auto-generated.  Do not edit by hand.
import { z } from "zod";
import { formNumber } from "../lib/form-text";
import { useQuery } from "@tanstack/react-query";
import { useWrite } from "../lib/write";
import { api, pathSegment } from "./client";

export const OrderStatusSchema = z.enum(["Draft", "Confirmed", "Shipped", "Cancelled"]);

export const CreateOrderRequest = z.object({
  customerId: z.string(),
  status: OrderStatusSchema,
  placedAt: z.string(),
}).refine((data: any) => [...data.customerId.trim()].length > 0, { path: ["customerId"], message: "Not met: customer id is required", params: { code: "Orders.Order.rule.customerIdIsRequired", reads: ["customerId"], pointed: true } });
export type CreateOrderRequest = z.infer<typeof CreateOrderRequest>;

export const AddLineRequest = z.object({
  productId: z.string().regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/),
  qty: formNumber("int"),
}).refine((data: any) => data.qty > 0, { path: ["qty"], message: "Not met: quantity must be positive", params: { code: "Orders.Order.addLine.rule.quantityMustBePositive", reads: ["qty"], pointed: true } });
export type AddLineRequest = z.infer<typeof AddLineRequest>;
/** Pre-parse form shape (z.input) — money fields are decimal strings. */
export type AddLineFormState = z.input<typeof AddLineRequest>;
/** Post-parse payload shape (z.output) — money fields are Decimal. */
export type AddLinePayload = z.output<typeof AddLineRequest>;
export const ConfirmOrderRequest = z.object({
});
export type ConfirmOrderRequest = z.infer<typeof ConfirmOrderRequest>;
export const UpdateOrderRequest = z.object({
  customerId: z.string(),
  status: OrderStatusSchema,
  placedAt: z.string(),
}).refine((data: any) => [...data.customerId.trim()].length > 0, { path: ["customerId"], message: "Not met: customer id is required", params: { code: "Orders.Order.rule.customerIdIsRequired", reads: ["customerId"], pointed: true } });
export type UpdateOrderRequest = z.infer<typeof UpdateOrderRequest>;

export const OrderListQuery = z.object({
  page: z.coerce.number().int().min(1).max(1000000).default(1),
  pageSize: z.coerce.number().int().min(1).max(500).default(20),
  sort: z.string().default("id"),
  dir: z.string().default("asc"),
});
export type OrderListQuery = z.infer<typeof OrderListQuery>;
export type OrderListQueryInput = z.input<typeof OrderListQuery>;

export const OrderLineResponse = z.object({
  id: z.string(),
  productId: z.string(),
  quantity: z.number().int(),
});
export type OrderLineResponse = z.infer<typeof OrderLineResponse>;
export const OrderResponse = z.object({
  id: z.string(),
  customerId: z.string(),
  status: OrderStatusSchema,
  placedAt: z.string(),
  rowVersion: z.number().int(),
  lines: z.array(OrderLineResponse),
});
export type OrderResponse = z.infer<typeof OrderResponse>;
export const OrderListResponse = z.array(OrderResponse);
export type OrderListResponse = z.infer<typeof OrderListResponse>;
export const OrderPaged = z.object({ items: z.array(OrderResponse), page: z.number().int(), pageSize: z.number().int(), total: z.number().int(), totalPages: z.number().int() });
export type OrderPaged = z.infer<typeof OrderPaged>;

export function useOrderList(query: OrderListQueryInput = {}) {
  const params = OrderListQuery.parse(query);
  return useQuery({
    queryKey: ["orders", "list", params],
    queryFn: async () => {
      const search = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
      const response = await api.get(`/orders${search ? "?" + search : ""}`);
      return OrderPaged.parse(response);
    },
  });
}

export function useOrderOptions() {
  return useQuery({
    queryKey: ["orders", "options"],
    queryFn: async () => {
      const rows: OrderResponse[] = [];
      for (let page = 1; ; page++) {
        const batch = OrderPaged.parse(await api.get(`/orders?page=${page}&pageSize=500`));
        rows.push(...batch.items);
        if (page >= batch.totalPages) return rows;
      }
    },
  });
}

export function useOrderById(id: string | undefined) {
  return useQuery({
    queryKey: ["orders", id],
    enabled: !!id,
    queryFn: async () => {
      const response = await api.get(`/orders/${pathSegment(id)}`);
      return OrderResponse.parse(response);
    },
  });
}

export function useCreateOrder() {
  return useWrite(async (_to, input: CreateOrderRequest, headers) => {
    const response = await api.post(`/orders`, input, headers);
    return z.object({ id: z.string() }).parse(response);
  });
}

export function useDeleteOrder() {
  return useWrite(async (to, _input: void, headers) => {
    await api.delete(`/orders/${pathSegment(to.id)}`, headers);
  });
}

export function useAddLine() {
  return useWrite(async (to, input: AddLineRequest, headers) => {
    await api.post(`/orders/${pathSegment(to.id)}/add_line`, input, headers);
  });
}

export function useConfirmOrder() {
  return useWrite(async (to, input: ConfirmOrderRequest, headers) => {
    await api.post(`/orders/${pathSegment(to.id)}/confirm`, input, headers);
  });
}

export function useUpdateOrder() {
  return useWrite(async (to, input: UpdateOrderRequest, headers) => {
    await api.post(`/orders/${pathSegment(to.id)}/update`, input, headers);
  }, (to) => ["orders", to.id]);
}
