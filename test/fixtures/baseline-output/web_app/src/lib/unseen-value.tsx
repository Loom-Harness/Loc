// Auto-generated.  Do not edit by hand.
import { useWatch, type UseFormReturn } from "react-hook-form";
import { inputsAt } from "./zod-resolver";
import { t } from "../i18n";

export function UnseenValue({ form, path, label, testid, kept, required }: { form: UseFormReturn<any, any, any>; path: string; label?: string; testid: string; kept?: boolean; required?: boolean }) {
  const values = useWatch({ control: form.control });
  const untouched = inputsAt(values, path).filter(({ value }) => value === undefined || (kept && value === ""));
  if (untouched.length === 0) return null;
  const clear = () => {
    for (const input of untouched) {
      form.setValue(input.path.join("."), null, { shouldDirty: true });
      form.clearErrors(input.path.join("."));
    }
  };
  return (
    <p className="text-sm text-muted-foreground" data-testid={testid}>
      {label ? <span className="font-medium">{label}: </span> : null}
      {kept ? t("chrome.unseenKept", "Leave this blank to keep the stored value.") : t("chrome.unseenValue", "A value may be stored that is not shown here. Enter one, or clear it.")}
      {required ? null : (
        <button type="button" className="ml-1 underline" onClick={clear} data-testid={`${testid}-clear`}>
          {t("chrome.unseenClear", "Clear the stored value")}
        </button>
      )}
    </p>
  );
}
