// Auto-generated.  Do not edit by hand.
import { useState } from "react";
import { useParams, Link as RouterLink } from "react-router";
import { useNavigate } from "../../lib/page-per-path";
import { ApiError } from "../../api/client";
import { AddLineRequest, ConfirmOrderRequest, OrderResponse, UpdateOrderRequest, type AddLineFormState, useAddLine, useConfirmOrder, useUpdateOrder } from "../../api/order";
import { useProductOptions } from "../../api/product";
import { t } from "../../i18n";
import { applyServerErrors } from "../../lib/apply-server-errors";
import { FormFailure } from "../../lib/form-failure";
import { DateTimeValue, IdValue, KeyValueRow } from "../../lib/format";
import { ReadFailure } from "../../lib/read-failure";
import { RefLabel } from "../../lib/ref-label";
import { zodResolver } from "../../lib/zod-resolver";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { DateTimeInput } from "@/components/ui/datetime-input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useForm } from "react-hook-form";
import { toast as sonnerToast } from "sonner";
import { useOrderById } from "../../api/order";
import { useDeleteOrder } from "../../api/order";
function AddLineDialog({ mutation, id }: { mutation: ReturnType<typeof useAddLine>; id: string }) {
  // What the open dialog sends; there is none while it is closed.
  const [draft, setDraft] = useState<ReturnType<typeof mutation.begin>>();
  const products = useProductOptions();
  const form = useForm<AddLineFormState, unknown, AddLineRequest>({
    resolver: zodResolver(AddLineRequest),
    defaultValues: { productId: "", qty: 0 },
  });
  const setOpen = (opening: boolean) => {
    if (opening) form.reset({ productId: "", qty: 0 });
    setDraft(opening ? mutation.begin({ id }) : undefined);
  };
  return (
    <Dialog open={draft !== undefined} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="default" data-testid="orders-op-addLine">{t("Orders.Order.op.addLine", "Add Line")}</Button>
      </DialogTrigger>
      <DialogContent data-testid="orders-op-addLine-form" closeLabel={ t("chrome.close", "Close") }>
        <DialogHeader>
          <DialogTitle>{t("Orders.Order.op.addLine", "Add Line")}</DialogTitle>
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
          name="productId"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Product</FormLabel>
              <Select onValueChange={field.onChange} value={(field.value as string) ?? ""}>
                <FormControl>
                  <SelectTrigger data-testid="orders-op-addLine-input-productId">
                    <SelectValue placeholder={t("chrome.selectPlaceholder", "Select…")} />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {(products.data ?? []).map((option) => (
                    <SelectItem key={option.id} value={option.id} data-testid={`orders-op-addLine-input-productId-option-${option.id}`}>
                      {option.display }
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FormMessage />
              { products.isError && (<ReadFailure error={products.error} onRetry={() => { void products.refetch(); }} className="text-sm text-destructive" testid="orders-op-addLine-input-productId-failure" />) }
            </FormItem>
          )}
        />

              <FormField
          control={form.control}
          name="qty"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Qty</FormLabel>
              <FormControl>
                <Input
                  type="text"
                  inputMode="numeric"
                  data-testid="orders-op-addLine-input-qty"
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

              <FormFailure error={form.formState.errors.root?.submit} testid="orders-op-addLine-error" />
              <div className="mt-4 flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>{t("chrome.cancel", "Cancel")}</Button>
                <Button type="submit" disabled={mutation.isPending || form.formState.isSubmitting} data-testid="orders-op-addLine-submit">{t("Orders.Order.op.addLine", "Add Line")}</Button>
              </div>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
function ConfirmOrderDialog({ mutation, id }: { mutation: ReturnType<typeof useConfirmOrder>; id: string }) {
  // What the open dialog sends; there is none while it is closed.
  const [draft, setDraft] = useState<ReturnType<typeof mutation.begin>>();
  const form = useForm<ConfirmOrderRequest>({
    resolver: zodResolver(ConfirmOrderRequest),
    defaultValues: {  },
  });
  const setOpen = (opening: boolean) => {
    if (opening) form.reset({  });
    setDraft(opening ? mutation.begin({ id }) : undefined);
  };
  return (
    <Dialog open={draft !== undefined} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="secondary" data-testid="orders-op-confirm">{t("Orders.Order.op.confirm", "Confirm")}</Button>
      </DialogTrigger>
      <DialogContent data-testid="orders-op-confirm-form" closeLabel={ t("chrome.close", "Close") }>
        <DialogHeader>
          <DialogTitle>{t("Orders.Order.op.confirm", "Confirm")}</DialogTitle>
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
              <p className="text-sm text-muted-foreground">{t("pack.shadcn.noParameters.usdpad", "This operation has no parameters.")}</p>
              <FormFailure error={form.formState.errors.root?.submit} testid="orders-op-confirm-error" />
              <div className="mt-4 flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>{t("chrome.cancel", "Cancel")}</Button>
                <Button type="submit" disabled={mutation.isPending || form.formState.isSubmitting} data-testid="orders-op-confirm-submit">{t("Orders.Order.op.confirm", "Confirm")}</Button>
              </div>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
function UpdateOrderDialog({ mutation, id, record }: { mutation: ReturnType<typeof useUpdateOrder>; id: string; record: OrderResponse }) {
  // What the open dialog sends; there is none while it is closed.
  const [draft, setDraft] = useState<ReturnType<typeof mutation.begin>>();
  const form = useForm<UpdateOrderRequest>({
    resolver: zodResolver(UpdateOrderRequest),
    defaultValues: { customerId: record.customerId, status: record.status, placedAt: record.placedAt },
  });
  const setOpen = (opening: boolean) => {
    if (opening) form.reset({ customerId: record.customerId, status: record.status, placedAt: record.placedAt });
    setDraft(opening ? mutation.begin({ id, rowVersion: record.rowVersion }) : undefined);
  };
  return (
    <Dialog open={draft !== undefined} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="secondary" data-testid="orders-op-update">{t("Orders.Order.op.update", "Update")}</Button>
      </DialogTrigger>
      <DialogContent data-testid="orders-op-update-form" closeLabel={ t("chrome.close", "Close") }>
        <DialogHeader>
          <DialogTitle>{t("Orders.Order.op.update", "Update")}</DialogTitle>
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
          name="customerId"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{ t("Orders.Order.field.customerId", "Customer Id") }</FormLabel>
              <FormControl>
                <Input data-testid="orders-op-update-input-customerId" {...field} value={(field.value as string) ?? ""} />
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
                  <SelectTrigger data-testid="orders-op-update-input-status">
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
                <DateTimeInput data-testid="orders-op-update-input-placedAt" {...field} value={(field.value as string) ?? ""} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

              <FormFailure error={form.formState.errors.root?.submit} testid="orders-op-update-error" />
              <div className="mt-4 flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>{t("chrome.cancel", "Cancel")}</Button>
                <Button type="submit" disabled={mutation.isPending || form.formState.isSubmitting} data-testid="orders-op-update-submit">{t("Orders.Order.op.update", "Update")}</Button>
              </div>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

export default function OrderDetail() {
  const { id = "" } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const order = useOrderById(id);
  const deleteOrder = useDeleteOrder();
  const addLine = useAddLine();
  const confirm = useConfirmOrder();
  const update = useUpdateOrder();
  return (
    <div className="flex flex-col gap-4 [&>button]:self-start" data-testid="orders-detail">
      <nav aria-label={t("pack.shadcn.breadcrumbsLandmark.dfc3fw", "Breadcrumb")} className="app-breadcrumbs flex items-center gap-2 text-sm text-muted-foreground">
        <RouterLink to="/" className="text-primary hover:underline">{t("WebApp.page.Detail.anchor.n0mxf2", "Home")}</RouterLink>
    
        <RouterLink to="/orders" className="text-primary hover:underline">{t("Orders.Order.name.other", "Orders")}</RouterLink>
    
        <p className="text-sm leading-relaxed">{t("WebApp.page.Detail.text.ei31dg", "Detail")}</p>
      </nav>
      <h2 className="text-2xl font-semibold tracking-tight">{t("WebApp.page.Detail.heading.90lkpw", "Order detail")}</h2>
      <>
        { order.isLoading && (
          <div className="flex flex-col gap-2" aria-hidden="true">
    { Array.from({ length: 3 }).map((_, i) => (
    <Skeleton key={i} className="h-7 rounded-sm" />
    )) }
    </div>
        ) }
        { order.isError && !(order.error instanceof ApiError && order.error.status === 404) && (
          <Alert variant="destructive"><AlertDescription>{t("WebApp.page.Detail.alert.4exfgx", "Couldn't load order")}</AlertDescription></Alert>
        ) }
        { ((order.error instanceof ApiError && order.error.status === 404) || (!order.isLoading && !order.isError && !order.data)) && (
          <Alert variant="default"><AlertDescription>{t("WebApp.page.Detail.alert.fobqop", "No order matches that id.")}</AlertDescription></Alert>
        ) }
        { order.data && !(order.error instanceof ApiError && order.error.status === 404) && (
          <div className="flex flex-col gap-4 [&>button]:self-start">
            <Card>
              <CardContent className="flex flex-col gap-4 [&>button]:self-start pt-4"><div className="flex flex-col gap-4 [&>button]:self-start">
                <KeyValueRow label={t("Orders.Order.field.customerId", "Customer Id")} data-testid="orders-detail-customerId"><p className="text-sm leading-relaxed">{order.data.customerId}</p></KeyValueRow>
                <KeyValueRow label={t("Orders.Order.field.status", "Status")} data-testid="orders-detail-status"><Badge>{ ((v: string | null | undefined): string => v == null ? "" : ({ "Draft": t("Orders.OrderStatus.value.Draft", "Draft"), "Confirmed": t("Orders.OrderStatus.value.Confirmed", "Confirmed"), "Shipped": t("Orders.OrderStatus.value.Shipped", "Shipped"), "Cancelled": t("Orders.OrderStatus.value.Cancelled", "Cancelled") } as Record<string, string>)[v] ?? v)(order.data.status) }</Badge></KeyValueRow>
                <KeyValueRow label={t("Orders.Order.field.placedAt", "Placed At")} data-testid="orders-detail-placedAt"><DateTimeValue iso={ order.data.placedAt } /></KeyValueRow>
              </div></CardContent>
            </Card>
            <Card data-testid="orders-detail-lines">
              <CardContent className="flex flex-col gap-4 [&>button]:self-start pt-4"><div className="flex flex-col gap-4 [&>button]:self-start">
                <h4 className="text-lg font-medium">{t("Orders.Order.field.lines", "Lines")}</h4>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("Orders.OrderLine.field.productId", "Product Id")}</TableHead>
                      <TableHead>{t("Orders.OrderLine.field.quantity", "Quantity")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody className="[&>tr:nth-child(even):not(:hover)]:bg-muted/40">
                    { order.data.lines.map((row) => (
                      <TableRow key={ row.id }>
                        <TableCell><RouterLink to={`/products/${ row.productId }`}><RefLabel path="/products/" id={ row.productId }><IdValue id={ row.productId } /></RefLabel></RouterLink></TableCell>
                        <TableCell><p className="text-sm leading-relaxed">{row.quantity}</p></TableCell>
                      </TableRow>
                    )) }
                  </TableBody>
                </Table>
              </div></CardContent>
            </Card>
            <div className="flex flex-row items-center gap-2">
              <AddLineDialog mutation={ addLine } id={ id ?? "" } />
    
              <ConfirmOrderDialog mutation={ confirm } id={ id ?? "" } />
    
              <UpdateOrderDialog mutation={ update } id={ id ?? "" } record={ order.data! } />
    
            </div>
            <Button onClick={() => { if (window.confirm(t("chrome.deleteConfirm.Order", "Delete this order?"))) deleteOrder.click({ id: id ?? "" }, undefined, () => { navigate("/orders"); }); }} disabled={deleteOrder.isPending} aria-busy={deleteOrder.isPending} data-testid="orders-destroy">{t("chrome.deleteEntity.Order", "Delete Order")}</Button>
          </div>
        ) }
      </>
    </div>
  );
}
