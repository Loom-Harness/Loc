// Auto-generated.  Do not edit by hand.
import { useState } from "react";
import { useParams, useNavigate, Link as RouterLink } from "react-router";
import { ApiError } from "../../api/client";
import { CustomerResponse, UpdateCustomerRequest, type UpdateCustomerFormState, useUpdateCustomer } from "../../api/customer";
import { t } from "../../i18n";
import { applyServerErrors } from "../../lib/apply-server-errors";
import { FormFailure } from "../../lib/form-failure";
import { KeyValueRow } from "../../lib/format";
import { showRefusalToast } from "../../lib/refusal-toast";
import { zodResolver } from "../../lib/zod-resolver";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useForm } from "react-hook-form";
import { toast as sonnerToast } from "sonner";
import { useCustomerById } from "../../api/customer";
import { useDeleteCustomer } from "../../api/customer";
function UpdateCustomerDialog({ mutation, record }: { mutation: ReturnType<typeof useUpdateCustomer>; record: CustomerResponse }) {
  const [open, setOpen] = useState(false);
  // The version the form was filled from.  The page may load a newer one while
  // the dialog is open.
  const [filledFrom, setFilledFrom] = useState(record.rowVersion);
  const form = useForm<UpdateCustomerFormState, unknown, UpdateCustomerRequest>({
    resolver: zodResolver(UpdateCustomerRequest),
    defaultValues: { username: record.username, email: record.email, age: record.age },
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(opening) => {
        if (opening) {
          form.reset({ username: record.username, email: record.email, age: record.age });
          setFilledFrom(record.rowVersion);
        }
        setOpen(opening);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="default" data-testid="customers-op-update">{t("Customers.Customer.op.update", "Update")}</Button>
      </DialogTrigger>
      <DialogContent data-testid="customers-op-update-form" closeLabel={ t("chrome.close", "Close") }>
        <DialogHeader>
          <DialogTitle>{t("Customers.Customer.op.update", "Update")}</DialogTitle>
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
          name="username"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{ t("Customers.Customer.field.username", "Username") }</FormLabel>
              <FormControl>
                <Input data-testid="customers-op-update-input-username" {...field} value={(field.value as string) ?? ""} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

              <FormField
          control={form.control}
          name="email"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{ t("Customers.Customer.field.email", "Email") }</FormLabel>
              <FormControl>
                <Input data-testid="customers-op-update-input-email" {...field} value={(field.value as string) ?? ""} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

              <FormField
          control={form.control}
          name="age"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{ t("Customers.Customer.field.age", "Age") }</FormLabel>
              <FormControl>
                <Input
                  type="text"
                  inputMode="numeric"
                  data-testid="customers-op-update-input-age"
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

              <FormFailure error={form.formState.errors.root?.submit} testid="customers-op-update-error" />
              <div className="mt-4 flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>{t("chrome.cancel", "Cancel")}</Button>
                <Button type="submit" disabled={mutation.isPending || form.formState.isSubmitting} data-testid="customers-op-update-submit">{t("Customers.Customer.op.update", "Update")}</Button>
              </div>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

export default function CustomerDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const customer = useCustomerById(id);
  const deleteCustomer = useDeleteCustomer();
  const update = useUpdateCustomer(id ?? "");
  return (
    <div className="flex flex-col gap-4 [&>button]:self-start" data-testid="customers-detail">
      <nav aria-label={t("pack.shadcn.breadcrumbsLandmark.dfc3fw", "Breadcrumb")} className="app-breadcrumbs flex items-center gap-2 text-sm text-muted-foreground">
        <RouterLink to="/" className="text-primary hover:underline">{t("WebApp.page.Detail.anchor.n0mxf2", "Home")}</RouterLink>
    
        <RouterLink to="/customers" className="text-primary hover:underline">{t("Customers.Customer.name.other", "Customers")}</RouterLink>
    
        <p className="text-sm leading-relaxed">{t("WebApp.page.Detail.text.ei31dg", "Detail")}</p>
      </nav>
      <h2 className="text-2xl font-semibold tracking-tight">{t("WebApp.page.Detail.heading.hw9b7u", "Customer detail")}</h2>
      <>
        { customer.isLoading && (
          <div className="flex flex-col gap-2" aria-hidden="true">
    { Array.from({ length: 3 }).map((_, i) => (
    <Skeleton key={i} className="h-7 rounded-sm" />
    )) }
    </div>
        ) }
        { customer.isError && !(customer.error instanceof ApiError && customer.error.status === 404) && (
          <Alert variant="destructive"><AlertDescription>{t("WebApp.page.Detail.alert.lz0k2j", "Couldn't load customer")}</AlertDescription></Alert>
        ) }
        { ((customer.error instanceof ApiError && customer.error.status === 404) || (!customer.isLoading && !customer.isError && !customer.data)) && (
          <Alert variant="default"><AlertDescription>{t("WebApp.page.Detail.alert.lf0b2h", "No customer matches that id.")}</AlertDescription></Alert>
        ) }
        { customer.data && !(customer.error instanceof ApiError && customer.error.status === 404) && (
          <div className="flex flex-col gap-4 [&>button]:self-start">
            <Card>
              <CardContent className="flex flex-col gap-4 [&>button]:self-start pt-4"><div className="flex flex-col gap-4 [&>button]:self-start">
                <KeyValueRow label={t("Customers.Customer.field.username", "Username")} data-testid="customers-detail-username"><p className="text-sm leading-relaxed">{customer.data.username}</p></KeyValueRow>
                <KeyValueRow label={t("Customers.Customer.field.email", "Email")} data-testid="customers-detail-email"><p className="text-sm leading-relaxed">{customer.data.email}</p></KeyValueRow>
                <KeyValueRow label={t("Customers.Customer.field.age", "Age")} data-testid="customers-detail-age"><p className="text-sm leading-relaxed">{customer.data.age}</p></KeyValueRow>
                <KeyValueRow label={t("Customers.Customer.field.display", "Display")} data-testid="customers-detail-display"><p className="text-sm leading-relaxed">{customer.data.display}</p></KeyValueRow>
              </div></CardContent>
            </Card>
            <div className="flex flex-row items-center gap-2">
              <UpdateCustomerDialog mutation={ update } record={ customer.data! } />
    
            </div>
            <Button onClick={() => { if (!window.confirm(t("chrome.deleteConfirm.Customer", "Delete this customer?"))) return; const visit = window.history.state?.key; void deleteCustomer.mutateAsync(id ?? "").then(() => { if (window.history.state?.key === visit) { navigate("/customers"); } }, showRefusalToast); }} disabled={deleteCustomer.isPending} aria-busy={deleteCustomer.isPending} data-testid="customers-destroy">{t("chrome.deleteEntity.Customer", "Delete Customer")}</Button>
    
          </div>
        ) }
      </>
    </div>
  );
}
