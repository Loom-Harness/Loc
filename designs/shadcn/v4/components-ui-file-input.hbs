// Auto-generated.  Do not edit by hand.
import * as React from "react";

import type { api, FileRef } from "@/api/client";
import { Input } from "@/components/ui/input";

type FileInputProps = Omit<React.ComponentProps<typeof Input>, "type" | "value" | "onChange"> & {
  upload: typeof api.uploadFile;
  /** The stored file, or `null` while there is none. */
  onChange: (stored: FileRef | null) => void;
  onRefused: (err: unknown) => void;
};

/** Uploads a file as it is picked.  The file picked last counts, however long an
 *  earlier one takes, and the form around the input is submitted once the upload
 *  has answered: not at all when it failed. */
export function FileInput({ upload, onChange, onRefused, ...props }: FileInputProps) {
  const box = React.useRef<HTMLInputElement>(null);
  const pick = React.useRef(0);
  const running = React.useRef<Promise<boolean> | null>(null);
  const [uploading, setUploading] = React.useState("");

  React.useEffect(() => {
    const form = box.current?.form;
    if (!form) return;
    let held = false;
    const hold = (e: SubmitEvent) => {
      if (!running.current) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (held) return;
      held = true;
      void (async () => {
        let stored = true;
        // Another file may be picked while this one is awaited.
        while (running.current) stored = await running.current;
        held = false;
        if (stored && form.isConnected) form.requestSubmit();
      })();
    };
    form.addEventListener("submit", hold, true);
    return () => {
      form.removeEventListener("submit", hold, true);
      // What still uploads belongs to a form that is gone.
      pick.current++;
      running.current = null;
    };
  }, []);

  const take = async (input: HTMLInputElement, turn: number, file: File): Promise<boolean> => {
    try {
      const stored = await upload(file);
      if (turn === pick.current) onChange(stored);
      return true;
    } catch (err) {
      if (turn === pick.current) {
        input.value = "";
        onChange(null);
        onRefused(err);
      }
      return false;
    } finally {
      if (turn === pick.current) {
        running.current = null;
        setUploading("");
      }
    }
  };

  return (
    <>
      <Input
        {...props}
        ref={box}
        type="file"
        aria-busy={uploading !== ""}
        onChange={(e) => {
          const input = e.target;
          const turn = ++pick.current;
          const file = input.files?.[0];
          running.current = null;
          setUploading(file?.name ?? "");
          if (file) running.current = take(input, turn, file);
          else onChange(null);
        }}
      />
      {uploading ? <progress className="w-full" aria-label={uploading} /> : null}
    </>
  );
}
