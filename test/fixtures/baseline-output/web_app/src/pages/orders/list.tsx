// Auto-generated.  Do not edit by hand.
import { useState } from "react";
import { useNavigate, Link as RouterLink } from "react-router";
import { t } from "../../i18n";
import { DateTimeValue, IdValue } from "../../lib/format";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useOrderList } from "../../api/order";

export default function OrderList() {
  const navigate = useNavigate();
  const [sortKey, setSortKey] = useState<string>("");
  const [sortDir, setSortDir] = useState<string>("");
  const [pageNum, setPageNum] = useState<number>(1);
  const orders = useOrderList({ page: pageNum, pageSize: 10, sort: sortKey, dir: sortDir });
  return (
    <div className="flex flex-col gap-4 [&>button]:self-start" data-testid="orders-list">
      <nav aria-label={t("pack.shadcn.breadcrumbsLandmark.dfc3fw", "Breadcrumb")} className="app-breadcrumbs flex items-center gap-2 text-sm text-muted-foreground">
        <RouterLink to="/" className="text-primary hover:underline">{t("WebApp.page.List.anchor.n0mxf2", "Home")}</RouterLink>
    
        <p className="text-sm leading-relaxed">{t("Orders.Order.name.other", "Orders")}</p>
      </nav>
      <div className="flex flex-row flex-wrap items-center justify-between gap-4" role="toolbar" aria-label={t("chrome.toolbarActions", "Actions")}>
        <h2 className="text-2xl font-semibold tracking-tight">{t("Orders.Order.name.other", "Orders")}</h2>
        <Button onClick={() => navigate("/orders/new")} data-testid="orders-list-create">{t("WebApp.page.List.button.i38a1x", "New order")}</Button>
    
      </div>
      <>
        { orders.isLoading && (
          <div className="flex flex-col gap-2" aria-hidden="true">
    { Array.from({ length: 5 }).map((_, i) => (
    <Skeleton key={i} className="h-7 rounded-sm" />
    )) }
    </div>
        ) }
        { orders.isError && (
          <Alert variant="destructive"><AlertDescription>{t("WebApp.page.List.alert.cpshqe", "Couldn't load orders")}</AlertDescription></Alert>
        ) }
        { orders.data && orders.data.items.length === 0 && (
          <div className="flex min-h-[200px] items-center justify-center"><p className="text-sm text-muted-foreground">{t("WebApp.page.List.empty.louti1", "No orders yet.")}</p></div>
        ) }
        { orders.data && orders.data.items.length > 0 && (
          <div className="rounded-lg border bg-card p-4 shadow-sm">
            <><Table containerClassName="md:max-h-[80vh]">
              <TableHeader className="[&_th]:sticky [&_th]:top-0 [&_th]:z-10 [&_th]:bg-background">
                <TableRow>
                  <TableHead aria-sort={ sortKey === "id" ? (sortDir === "asc" ? "ascending" : "descending") : "none" }><button type="button" style={{ background: "none", border: "none", padding: 0, font: "inherit", cursor: "pointer", userSelect: "none" }} onClick={() => { if (sortKey === "id") { setSortDir(sortDir === "asc" ? "desc" : "asc"); } else { setSortKey("id"); setSortDir("asc"); } }}>{t("WebApp.page.List.columnHeader.o4495s", "ID")}<span aria-hidden="true">{sortKey === "id" ? (sortDir === "asc" ? " ↑" : " ↓") : ""}</span></button></TableHead>
                  <TableHead aria-sort={ sortKey === "customerId" ? (sortDir === "asc" ? "ascending" : "descending") : "none" }><button type="button" style={{ background: "none", border: "none", padding: 0, font: "inherit", cursor: "pointer", userSelect: "none" }} onClick={() => { if (sortKey === "customerId") { setSortDir(sortDir === "asc" ? "desc" : "asc"); } else { setSortKey("customerId"); setSortDir("asc"); } }}>{t("Orders.Order.field.customerId", "Customer Id")}<span aria-hidden="true">{sortKey === "customerId" ? (sortDir === "asc" ? " ↑" : " ↓") : ""}</span></button></TableHead>
                  <TableHead aria-sort={ sortKey === "status" ? (sortDir === "asc" ? "ascending" : "descending") : "none" }><button type="button" style={{ background: "none", border: "none", padding: 0, font: "inherit", cursor: "pointer", userSelect: "none" }} onClick={() => { if (sortKey === "status") { setSortDir(sortDir === "asc" ? "desc" : "asc"); } else { setSortKey("status"); setSortDir("asc"); } }}>{t("Orders.Order.field.status", "Status")}<span aria-hidden="true">{sortKey === "status" ? (sortDir === "asc" ? " ↑" : " ↓") : ""}</span></button></TableHead>
                  <TableHead aria-sort={ sortKey === "placedAt" ? (sortDir === "asc" ? "ascending" : "descending") : "none" }><button type="button" style={{ background: "none", border: "none", padding: 0, font: "inherit", cursor: "pointer", userSelect: "none" }} onClick={() => { if (sortKey === "placedAt") { setSortDir(sortDir === "asc" ? "desc" : "asc"); } else { setSortKey("placedAt"); setSortDir("asc"); } }}>{t("Orders.Order.field.placedAt", "Placed At")}<span aria-hidden="true">{sortKey === "placedAt" ? (sortDir === "asc" ? " ↑" : " ↓") : ""}</span></button></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="[&>tr:nth-child(even):not(:hover)]:bg-muted/40">
                { orders.data.items.map((row) => (
                  <TableRow key={ row.id } data-testid={ ("orders-row-" + row.id) }>
                    <TableCell><RouterLink to={`/orders/${ row.id }`}><IdValue id={ row.id } /></RouterLink></TableCell>
                    <TableCell><p className="text-sm leading-relaxed">{row.customerId}</p></TableCell>
                    <TableCell><Badge>{ ((v: string | null | undefined): string => v == null ? "" : ({ "Draft": t("Orders.OrderStatus.value.Draft", "Draft"), "Confirmed": t("Orders.OrderStatus.value.Confirmed", "Confirmed"), "Shipped": t("Orders.OrderStatus.value.Shipped", "Shipped"), "Cancelled": t("Orders.OrderStatus.value.Cancelled", "Cancelled") } as Record<string, string>)[v] ?? v)(row.status) }</Badge></TableCell>
                    <TableCell><DateTimeValue iso={ row.placedAt } /></TableCell>
                  </TableRow>
                )) }
              </TableBody>
            </Table>
            <div className="mt-3 flex flex-wrap items-center justify-end gap-2 text-sm" data-testid="pager">
              <Button type="button" variant="outline" size="sm" disabled={ pageNum <= 1 } onClick={() => { setPageNum(pageNum - 1); }}>{t("chrome.prev", "Prev")}</Button>
              <span className="text-muted-foreground">{t("chrome.pageOf", "Page {page} of {pages}", { page: pageNum, pages: Math.max(1, orders.data.totalPages) })}</span>
              <Button type="button" variant="outline" size="sm" disabled={ pageNum >= Math.max(1, orders.data.totalPages) } onClick={() => { setPageNum(pageNum + 1); }}>{t("chrome.next", "Next")}</Button>
            </div></>
          </div>
        ) }
      </>
    </div>
  );
}
