// Auto-generated.  Do not edit by hand.
import { z } from "zod";
import { formNumber } from "../lib/form-text";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, ifMatch, pathSegment } from "./client";

export const OrderStatusSchema = z.enum(["Draft", "Confirmed", "Shipped", "Cancelled"]);

export const CreateOrderRequest = z.object({
  customerId: z.string(),
  status: OrderStatusSchema,
  placedAt: z.string(),
}).refine((data: any) => [...data.customerId.trim()].length > 0, { path: ["customerId"], message: "Customer id is required", params: { code: "Orders.Order.rule.customerIdIsRequired", reads: ["customerId"], pointed: true } });
export type CreateOrderRequest = z.infer<typeof CreateOrderRequest>;

export const AddLineOrderRequest = z.object({
  productId: z.string().regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/),
  qty: formNumber("int"),
}).refine((data: any) => data.qty > 0, { path: ["qty"], message: "Quantity must be positive", params: { code: "Orders.Order.rule.quantityMustBePositive", reads: ["qty"], pointed: true } });
export type AddLineOrderRequest = z.infer<typeof AddLineOrderRequest>;
/** Pre-parse form shape (z.input) — money fields are decimal strings. */
export type AddLineOrderFormState = z.input<typeof AddLineOrderRequest>;
/** Post-parse payload shape (z.output) — money fields are Decimal. */
export type AddLineOrderPayload = z.output<typeof AddLineOrderRequest>;
export const ConfirmOrderRequest = z.object({
});
export type ConfirmOrderRequest = z.infer<typeof ConfirmOrderRequest>;
export const UpdateOrderRequest = z.object({
  customerId: z.string(),
  status: OrderStatusSchema,
  placedAt: z.string(),
}).refine((data: any) => [...data.customerId.trim()].length > 0, { path: ["customerId"], message: "Customer id is required", params: { code: "Orders.Order.rule.customerIdIsRequired", reads: ["customerId"], pointed: true } });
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
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: CreateOrderRequest) => {
      const response = await api.post(`/orders`, input);
      return z.object({ id: z.string() }).parse(response);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["orders"] }),
  });
}

export function useDeleteOrder() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      await api.delete(`/orders/${pathSegment(id)}`);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["orders"] }),
  });
}

export function useAddLineOrder(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: AddLineOrderRequest) => {
      await api.post(`/orders/${pathSegment(id)}/add_line`, input);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["orders", id] });
      queryClient.invalidateQueries({ queryKey: ["orders"] });
    },
  });
}

export function useConfirmOrder(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: ConfirmOrderRequest) => {
      await api.post(`/orders/${pathSegment(id)}/confirm`, input);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["orders", id] });
      queryClient.invalidateQueries({ queryKey: ["orders"] });
    },
  });
}

export function useUpdateOrder(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: UpdateOrderRequest) => {
      const loaded = queryClient.getQueryData<OrderResponse>(["orders", id]);
      await api.post(`/orders/${pathSegment(id)}/update`, input, ifMatch(loaded?.rowVersion));
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["orders", id] });
      queryClient.invalidateQueries({ queryKey: ["orders"] });
    },
  });
}
