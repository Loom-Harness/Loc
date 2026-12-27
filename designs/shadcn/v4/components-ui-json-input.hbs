// Auto-generated.  Do not edit by hand.
import * as React from "react";

import { Textarea } from "@/components/ui/textarea";
import { fieldErrorText } from "@/lib/field-error";

/** The JSON a text spells; `undefined` when it spells none. */
function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

type JsonInputProps = Omit<React.ComponentProps<typeof Textarea>, "value" | "onChange"> & {
  value?: unknown;
  /** Takes the event shape, so a value with a `target` key is not read as one. */
  onChange: (event: { target: { value: unknown } }) => void;
  /** An empty text is no value; without it, it is refused. */
  optional?: boolean;
};

/** Edits a JSON value as its text.  A text that spells no JSON holds the submit
 *  with a message at the input. */
export const JsonInput = React.forwardRef<HTMLTextAreaElement, JsonInputProps>(
  ({ value, onChange, optional, ...props }, ref) => {
    const held = value === undefined || (optional && value === null) ? "" : JSON.stringify(value);
    // What is being typed, and the value it belongs to: a form that is filled
    // anew shows its new value.
    const [typed, setTyped] = React.useState({ text: held, held });
    const text = typed.held === held ? typed.text : held;
    const box = React.useRef<HTMLTextAreaElement | null>(null);
    const spells = (t: string) => (t.trim() === "" ? optional === true : parse(t) !== undefined);
    React.useEffect(() => {
      const refusal = fieldErrorText({ message: "Invalid value", messageCode: "field.type-mismatch" });
      box.current?.setCustomValidity(spells(text) ? "" : (refusal ?? "Invalid value"));
    });
    return (
      <Textarea
        {...props}
        ref={(el) => {
          box.current = el;
          if (typeof ref === "function") ref(el);
          else if (ref) ref.current = el;
        }}
        value={text}
        onChange={(e) => {
          const next = e.target.value;
          const parsed = next.trim() === "" ? null : parse(next);
          const accepted = spells(next);
          setTyped({ text: next, held: !accepted ? held : next.trim() === "" ? "" : JSON.stringify(parsed) });
          if (accepted) onChange({ target: { value: parsed } });
        }}
      />
    );
  },
);
JsonInput.displayName = "JsonInput";
