// Auto-generated.  Do not edit by hand.
import { Link as RouterLink } from "react-router";
import { useNavigate } from "../../lib/page-per-path";
import { t } from "../../i18n";
import { orderStatusLabel } from "../../lib/enums";
import { DateTimeValue, IdValue } from "../../lib/format";
import { SortHeader, ariaSort } from "../../lib/sort-header";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useOrderList } from "../../api/order";
import { enumParam } from "../../lib/route-params";
import { countUpTo, urlValue } from "../../platform/url-state";
import { useUrlState } from "../../platform/use-url-state";

/** The states the address of this page holds. */
const pageAddress = {
  sortKey: urlValue<string>((text) => enumParam(text, ["id", "customerId", "status", "placedAt", ""] as const), ""),
  sortDir: urlValue<string>((text) => enumParam(text, ["asc", "desc", ""] as const), ""),
  pageNum: urlValue<number>(countUpTo(1000000), 1),
};

export default function OrderList() {
  const navigate = useNavigate();
  const address = useUrlState(pageAddress);
  const [sortKey, setSortKey] = address.sortKey;
  const [sortDir, setSortDir] = address.sortDir;
  const [pageNum, setPageNum] = address.pageNum;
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
        { orders.data && orders.data.items.length === 0 && orders.data.totalPages > 0 && (
          <div className="flex min-h-[200px] flex-col items-center justify-center gap-3" data-testid="past-last-page"><p className="text-sm text-muted-foreground">{t("chrome.pastLastPage", "This page is past the end of the list.")}</p><Button type="button" variant="outline" size="sm" onClick={() => setPageNum(orders.data?.totalPages ?? 1)}>{t("chrome.showLastPage", "Show the last page")}</Button></div>
        ) }
        { orders.data && orders.data.items.length === 0 && orders.data.totalPages === 0 && (
          <div className="flex min-h-[200px] items-center justify-center"><p className="text-sm text-muted-foreground">{t("WebApp.page.List.empty.louti1", "No orders yet.")}</p></div>
        ) }
        { orders.data && orders.data.items.length > 0 && (
          <div className="rounded-lg border bg-card p-4 shadow-sm">
            <><Table sticky>
              <TableHeader>
                <TableRow>
                  <TableHead aria-sort={ariaSort("id", sortKey, sortDir)}><SortHeader field="id" sortKey={sortKey} sortDir={sortDir} onSort={(key, dir) => { setSortKey(key); setSortDir(dir); }}>{t("WebApp.page.List.columnHeader.o4495s", "ID")}</SortHeader></TableHead>
                  <TableHead aria-sort={ariaSort("customerId", sortKey, sortDir)}><SortHeader field="customerId" sortKey={sortKey} sortDir={sortDir} onSort={(key, dir) => { setSortKey(key); setSortDir(dir); }}>{t("Orders.Order.field.customerId", "Customer Id")}</SortHeader></TableHead>
                  <TableHead aria-sort={ariaSort("status", sortKey, sortDir)}><SortHeader field="status" sortKey={sortKey} sortDir={sortDir} onSort={(key, dir) => { setSortKey(key); setSortDir(dir); }}>{t("Orders.Order.field.status", "Status")}</SortHeader></TableHead>
                  <TableHead aria-sort={ariaSort("placedAt", sortKey, sortDir)}><SortHeader field="placedAt" sortKey={sortKey} sortDir={sortDir} onSort={(key, dir) => { setSortKey(key); setSortDir(dir); }}>{t("Orders.Order.field.placedAt", "Placed At")}</SortHeader></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="[&>tr:nth-child(even):not(:hover)]:bg-muted/40">
                { orders.data.items.map((row) => (
                  <TableRow key={ row.id } data-testid={ ("orders-row-" + row.id) }>
                    <TableCell><RouterLink to={`/orders/${ row.id }`}><IdValue id={ row.id } /></RouterLink></TableCell>
                    <TableCell><p className="text-sm leading-relaxed">{row.customerId}</p></TableCell>
                    <TableCell><Badge>{ orderStatusLabel(row.status) }</Badge></TableCell>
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
