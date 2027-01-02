// Auto-generated.  Do not edit by hand.
import * as React from "react";

import { Input } from "@/components/ui/input";

// A `datetime-local` control holds wall-clock time in the browser's zone, while
// the form value is an instant: shown in local time, stored as ISO with `Z`.
// A value with no offset is UTC, which is how the server reads it.
const OFFSET = /(Z|[+-]\d\d:?\d\d)$/;
const pad = (n: number, width = 2): string => String(n).padStart(width, "0");

export function toLocalInput(value: string): string {
  if (!value) return "";
  const d = new Date(OFFSET.test(value) ? value : `${value}Z`);
  if (Number.isNaN(d.getTime())) return value;
  const day = `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return `${day}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromLocalInput(value: string): string {
  if (!value) return "";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toISOString();
}

type DateTimeInputProps = Omit<React.ComponentProps<typeof Input>, "value" | "onChange"> & {
  value: string;
  onChange: (value: string) => void;
};

export const DateTimeInput = React.forwardRef<HTMLInputElement, DateTimeInputProps>(
  ({ value, onChange, ...props }, ref) => (
    <Input
      type="datetime-local"
      ref={ref}
      {...props}
      value={toLocalInput(value)}
      onChange={(e) => onChange(fromLocalInput(e.target.value))}
    />
  ),
);
DateTimeInput.displayName = "DateTimeInput";
