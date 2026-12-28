// Auto-generated.  shadcn/ui Table.
import * as React from "react";
import { cn } from "@/lib/utils";

/** Whether the table is taller than the window, on a tablet or wider. */
function useTooTall(box: React.RefObject<HTMLDivElement | null>, watch: boolean): boolean {
  const [tooTall, setTooTall] = React.useState(false);
  React.useEffect(() => {
    const table = box.current?.firstElementChild;
    if (!watch || !table || typeof ResizeObserver === "undefined") return;
    const measure = () =>
      setTooTall(
        table.getBoundingClientRect().height > window.innerHeight &&
          window.matchMedia("(min-width: 48rem)").matches,
      );
    const seen = new ResizeObserver(measure);
    seen.observe(table);
    window.addEventListener("resize", measure);
    return () => {
      seen.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [box, watch]);
  return tooTall;
}

/** `sticky` keeps the header in view: a table taller than the window scrolls in
 *  its own box, by keyboard too.  One that fits, a phone and a printed page show
 *  the plain table. */
export const Table = React.forwardRef<
  HTMLTableElement,
  React.HTMLAttributes<HTMLTableElement> & { sticky?: boolean }
>(({ className, sticky = false, ...props }, ref) => {
  const box = React.useRef<HTMLDivElement>(null);
  const boxed = useTooTall(box, sticky);
  return (
    <div
      ref={box}
      tabIndex={boxed ? 0 : undefined}
      className={cn(
        "relative w-full overflow-auto",
        boxed &&
          "not-print:max-h-[80vh] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring not-print:[&_th]:sticky not-print:[&_th]:top-0 not-print:[&_th]:z-10 not-print:[&_th]:bg-background not-print:[&_th]:shadow-[inset_0_-1px_0_var(--color-border)]",
      )}
    >
      <table ref={ref} className={cn("w-full caption-bottom text-sm", className)} {...props} />
    </div>
  );
});
Table.displayName = "Table";

export const TableHeader = React.forwardRef<HTMLTableSectionElement, React.HTMLAttributes<HTMLTableSectionElement>>(
  ({ className, ...props }, ref) => (
    <thead ref={ref} className={cn("[&_tr]:border-b", className)} {...props} />
  ),
);
TableHeader.displayName = "TableHeader";

export const TableBody = React.forwardRef<HTMLTableSectionElement, React.HTMLAttributes<HTMLTableSectionElement>>(
  ({ className, ...props }, ref) => (
    <tbody ref={ref} className={cn("[&_tr:last-child]:border-0", className)} {...props} />
  ),
);
TableBody.displayName = "TableBody";

export const TableRow = React.forwardRef<HTMLTableRowElement, React.HTMLAttributes<HTMLTableRowElement>>(
  ({ className, ...props }, ref) => (
    <tr
      ref={ref}
      className={cn(
        "border-b transition-colors hover:bg-muted/50 data-[state=selected]:bg-muted",
        className,
      )}
      {...props}
    />
  ),
);
TableRow.displayName = "TableRow";

export const TableHead = React.forwardRef<HTMLTableCellElement, React.ThHTMLAttributes<HTMLTableCellElement>>(
  ({ className, ...props }, ref) => (
    <th
      ref={ref}
      className={cn(
        "h-12 px-4 text-left align-middle font-medium text-muted-foreground [&:has([role=checkbox])]:pr-0",
        className,
      )}
      {...props}
    />
  ),
);
TableHead.displayName = "TableHead";

export const TableCell = React.forwardRef<HTMLTableCellElement, React.TdHTMLAttributes<HTMLTableCellElement>>(
  ({ className, ...props }, ref) => (
    <td
      ref={ref}
      className={cn("p-4 align-middle [&:has([role=checkbox])]:pr-0", className)}
      {...props}
    />
  ),
);
TableCell.displayName = "TableCell";

export const TableCaption = React.forwardRef<HTMLTableCaptionElement, React.HTMLAttributes<HTMLTableCaptionElement>>(
  ({ className, ...props }, ref) => (
    <caption ref={ref} className={cn("mt-4 text-sm text-muted-foreground", className)} {...props} />
  ),
);
TableCaption.displayName = "TableCaption";
