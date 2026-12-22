// Auto-generated.  Do not edit by hand.
import { useParams, useNavigate, Link as RouterLink } from "react-router";
import { CustomerResponse, UpdateCustomerRequest, type UpdateCustomerFormState, useUpdateCustomer } from "../../api/customer";
import { t } from "../../i18n";
import { applyServerErrors } from "../../lib/apply-server-errors";
import { fieldErrorText } from "../../lib/field-error";
import { FormFailure } from "../../lib/form-failure";
import { KeyValueRow } from "../../lib/format";
import { showRefusalToast } from "../../lib/refusal-toast";
import { zodResolver } from "../../lib/zod-resolver";
import { Alert, Anchor, Breadcrumbs, Button, Card, Group, Skeleton, Stack, Text, TextInput, Title } from "@mantine/core";
import { modals } from "@mantine/modals";
import { notifications } from "@mantine/notifications";
import { Controller, useForm } from "react-hook-form";
import { useCustomerById } from "../../api/customer";
import { useDeleteCustomer } from "../../api/customer";
function openUpdateModal(mut: ReturnType<typeof useUpdateCustomer>, record: CustomerResponse): void {
  modals.open({
    title: t("Customers.Customer.op.update", "Update"),
    closeButtonProps: { "aria-label": t("chrome.close", "Close") },
    children: <UpdateForm mut={mut} record={record} onClose={() => modals.closeAll()} />,
  });
}

function UpdateForm({ mut, record, onClose }: { mut: ReturnType<typeof useUpdateCustomer>; record: CustomerResponse; onClose: () => void }) {
  const { register, handleSubmit, setError, control, formState: { errors } } = useForm<UpdateCustomerFormState, unknown, UpdateCustomerRequest>({
    resolver: zodResolver(UpdateCustomerRequest),
    defaultValues: { username: record.username, email: record.email, age: record.age },
  });
  return (
    <form
      data-testid="customers-op-update-form"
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
        <TextInput label={ t("Customers.Customer.field.username", "Username") } {...register("username")} data-testid="customers-op-update-input-username" error={fieldErrorText(errors.username)} />

        <TextInput label={ t("Customers.Customer.field.email", "Email") } {...register("email")} data-testid="customers-op-update-input-email" error={fieldErrorText(errors.email)} />

        <Controller
          control={control}
          name="age"
          render={({ field }) => (
            <TextInput label={ t("Customers.Customer.field.age", "Age") } data-testid="customers-op-update-input-age" inputMode="numeric" value={field.value == null ? "" : String(field.value)} onChange={(e) => field.onChange(e.currentTarget.value)} onBlur={field.onBlur} error={fieldErrorText(errors.age)} />
          )}
        />

        <FormFailure error={errors.root?.submit} testid="customers-op-update-error" />
        <Group justify="flex-end" gap="xs" mt="md">
          <Button variant="default" onClick={onClose}>{t("chrome.cancel", "Cancel")}</Button>
          <Button type="submit" loading={mut.isPending} data-testid="customers-op-update-submit">{t("Customers.Customer.op.update", "Update")}</Button>
        </Group>
      </Stack>
    </form>
  );
}

export default function CustomerDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const customerById = useCustomerById(id);
  const deleteCustomer = useDeleteCustomer();
  const update = useUpdateCustomer(id ?? "");
  return (
    <Stack gap="md" data-testid="customers-detail">
      <Breadcrumbs>
        <Anchor component={RouterLink} to="/">{t("WebApp.page.Detail.anchor.n0mxf2", "Home")}</Anchor>
        <Anchor component={RouterLink} to="/customers">{t("Customers.Customer.name.other", "Customers")}</Anchor>
        <Text>{t("WebApp.page.Detail.text.ei31dg", "Detail")}</Text>
      </Breadcrumbs>
      <Title order={2}>{t("WebApp.page.Detail.heading.hw9b7u", "Customer detail")}</Title>
      <>
        { customerById.isLoading && (
          <Stack gap="xs" aria-hidden="true">
    { Array.from({ length: 3 }).map((_, i) => (
    <Skeleton key={i} height={ 28 } radius="sm" />
    )) }
    </Stack>
        ) }
        { customerById.isError && (
          <Alert color="red" variant="light">{t("WebApp.page.Detail.alert.lz0k2j", "Couldn't load customer")}</Alert>
        ) }
        { !customerById.isLoading && !customerById.isError && !customerById.data && (
          <Alert color="yellow" variant="light">{t("WebApp.page.Detail.alert.lf0b2h", "No customer matches that id.")}</Alert>
        ) }
        { customerById.data && (
          <Stack gap="md">
            <Card withBorder padding="md">
              <Stack gap="md">
                <KeyValueRow label={t("Customers.Customer.field.username", "Username")} data-testid="customers-detail-username"><Text>{customerById.data.username}</Text></KeyValueRow>
                <KeyValueRow label={t("Customers.Customer.field.email", "Email")} data-testid="customers-detail-email"><Text>{customerById.data.email}</Text></KeyValueRow>
                <KeyValueRow label={t("Customers.Customer.field.age", "Age")} data-testid="customers-detail-age"><Text>{customerById.data.age}</Text></KeyValueRow>
                <KeyValueRow label={t("Customers.Customer.field.display", "Display")} data-testid="customers-detail-display"><Text>{customerById.data.display}</Text></KeyValueRow>
              </Stack>
            </Card>
            <Group gap="xs">
              <Button variant="filled" onClick={() => openUpdateModal(update, customerById.data!)} data-testid="customers-op-update">{t("Customers.Customer.op.update", "Update")}</Button>
    
            </Group>
            <Button onClick={() => { if (window.confirm(t("chrome.deleteConfirm.Customer", "Delete this customer?"))) void deleteCustomer.mutateAsync(id ?? "").then(() => { navigate("/customers"); }, showRefusalToast); }} loading={deleteCustomer.isPending} data-testid="customers-destroy">{t("chrome.deleteEntity.Customer", "Delete Customer")}</Button>
          </Stack>
        ) }
      </>
    </Stack>
  );
}
