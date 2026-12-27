// Auto-generated.  Do not edit by hand.
import { useNavigate, Link as RouterLink } from "react-router";
import { CreateCustomerRequest, type CreateCustomerFormState, useCreateCustomer } from "../../api/customer";
import { t } from "../../i18n";
import { applyServerErrors } from "../../lib/apply-server-errors";
import { FormFailure } from "../../lib/form-failure";
import { zodResolver } from "../../lib/zod-resolver";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { useForm } from "react-hook-form";
import { toast as sonnerToast } from "sonner";

export default function CustomerNew() {
  const navigate = useNavigate();
  const create = useCreateCustomer();
  const form = useForm<CreateCustomerFormState, unknown, CreateCustomerRequest>({
    resolver: zodResolver(CreateCustomerRequest),
    defaultValues: { username: "", email: "", age: 0 },
  });
  return (
    <div className="flex flex-col gap-4 [&>button]:self-start" data-testid="customers-new-page">
      <nav aria-label={t("pack.shadcn.breadcrumbsLandmark.dfc3fw", "Breadcrumb")} className="app-breadcrumbs flex items-center gap-2 text-sm text-muted-foreground">
        <RouterLink to="/" className="text-primary hover:underline">{t("WebApp.page.New.anchor.n0mxf2", "Home")}</RouterLink>
    
        <RouterLink to="/customers" className="text-primary hover:underline">{t("Customers.Customer.name.other", "Customers")}</RouterLink>
    
        <p className="text-sm leading-relaxed">{t("WebApp.page.New.text.2ludo1", "New")}</p>
      </nav>
      <h2 className="text-2xl font-semibold tracking-tight">{t("WebApp.page.New.heading.m0eqrn", "Create customer")}</h2>
      <Card>
        <CardContent className="flex flex-col gap-4 [&>button]:self-start pt-4"><Form {...form}>
          <form onSubmit={form.handleSubmit(async (values) => {
                  // The router names every visit of a page: a slow save does not pull
                  // the user off the one they have moved on to.
                  const visit = window.history.state?.key;
                  try {
                    const created = await create.mutateAsync(values);
                    sonnerToast.success(t("chrome.created.Customer", "Customer created"));
                    if (window.history.state?.key === visit) {
                      navigate(`/customers/${created.id}`);
                    }
                  } catch (e) {
                    applyServerErrors({ error: e, setError: form.setError, fieldMap: {} as const, fields: Object.keys(form.getValues()) });
                  }
                })} data-testid="customers-new">
            <div className="flex flex-col gap-4">
              <FormField
              control={form.control}
              name="username"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{ t("Customers.Customer.field.username", "Username") }</FormLabel>
                  <FormControl>
                    <Input data-testid="customers-new-input-username" {...field} value={(field.value as string) ?? ""} />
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
                    <Input data-testid="customers-new-input-email" {...field} value={(field.value as string) ?? ""} />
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
                      data-testid="customers-new-input-age"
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
    
              <FormFailure error={form.formState.errors.root?.submit} testid="customers-new-error" />
              <div className="mt-4 flex justify-end gap-2">
                <Button type="submit" disabled={ create.isPending } data-testid="customers-new-submit">{t("Customers.Customer.op.create", "Create")}</Button>
              </div>
            </div>
          </form>
        </Form></CardContent>
      </Card>
    </div>
  );
}
