// Auto-generated.  Do not edit by hand.
import { Link as RouterLink } from "react-router";
import { useNavigate } from "../../lib/page-per-path";
import { t } from "../../i18n";
import { SortHeader, ariaSort } from "../../lib/sort-header";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useCustomerList } from "../../api/customer";
import { enumParam } from "../../lib/route-params";
import { countUpTo, urlValue } from "../../platform/url-state";
import { useUrlState } from "../../platform/use-url-state";

/** The states the address of this page holds. */
const pageAddress = {
  sortKey: urlValue<string>((text) => enumParam(text, ["id", "username", "email", "age", ""] as const), ""),
  sortDir: urlValue<string>((text) => enumParam(text, ["asc", "desc", ""] as const), ""),
  pageNum: urlValue<number>(countUpTo(1000000), 1),
};

export default function CustomerList() {
  const navigate = useNavigate();
  const address = useUrlState(pageAddress);
  const [sortKey, setSortKey] = address.sortKey;
  const [sortDir, setSortDir] = address.sortDir;
  const [pageNum, setPageNum] = address.pageNum;
  const customers = useCustomerList({ page: pageNum, pageSize: 10, sort: sortKey, dir: sortDir });
  return (
    <div className="flex flex-col gap-4 [&>button]:self-start" data-testid="customers-list">
      <nav aria-label={t("pack.shadcn.breadcrumbsLandmark.dfc3fw", "Breadcrumb")} className="app-breadcrumbs flex items-center gap-2 text-sm text-muted-foreground">
        <RouterLink to="/" className="text-primary hover:underline">{t("WebApp.page.List.anchor.n0mxf2", "Home")}</RouterLink>
    
        <p className="text-sm leading-relaxed">{t("Customers.Customer.name.other", "Customers")}</p>
      </nav>
      <div className="flex flex-row flex-wrap items-center justify-between gap-4" role="toolbar" aria-label={t("chrome.toolbarActions", "Actions")}>
        <h2 className="text-2xl font-semibold tracking-tight">{t("Customers.Customer.name.other", "Customers")}</h2>
        <Button onClick={() => navigate("/customers/new")} data-testid="customers-list-create">{t("WebApp.page.List.button.cq54sn", "New customer")}</Button>
      </div>
      <>
        { customers.isLoading && (
          <div className="flex flex-col gap-2" aria-hidden="true">
    { Array.from({ length: 5 }).map((_, i) => (
    <Skeleton key={i} className="h-7 rounded-sm" />
    )) }
    </div>
        ) }
        { customers.isError && (
          <Alert variant="destructive"><AlertDescription>{t("WebApp.page.List.alert.4hka48", "Couldn't load customers")}</AlertDescription></Alert>
        ) }
        { customers.data && customers.data.items.length === 0 && customers.data.totalPages > 0 && (
          <div className="flex min-h-[200px] flex-col items-center justify-center gap-3" data-testid="past-last-page"><p className="text-sm text-muted-foreground">{t("chrome.pastLastPage", "This page is past the end of the list.")}</p><Button type="button" variant="outline" size="sm" onClick={() => setPageNum(customers.data?.totalPages ?? 1)}>{t("chrome.showLastPage", "Show the last page")}</Button></div>
        ) }
        { customers.data && customers.data.items.length === 0 && customers.data.totalPages === 0 && (
          <div className="flex min-h-[200px] items-center justify-center"><p className="text-sm text-muted-foreground">{t("WebApp.page.List.empty.u6pr2h", "No customers yet.")}</p></div>
        ) }
        { customers.data && customers.data.items.length > 0 && (
          <div className="rounded-lg border bg-card p-4 shadow-sm">
            <><Table sticky>
              <TableHeader>
                <TableRow>
                  <TableHead aria-sort={ariaSort("username", sortKey, sortDir)}><SortHeader field="username" sortKey={sortKey} sortDir={sortDir} onSort={(key, dir) => { setSortKey(key); setSortDir(dir); }}>{t("Customers.Customer.field.username", "Username")}</SortHeader></TableHead>
                  <TableHead aria-sort={ariaSort("email", sortKey, sortDir)}><SortHeader field="email" sortKey={sortKey} sortDir={sortDir} onSort={(key, dir) => { setSortKey(key); setSortDir(dir); }}>{t("Customers.Customer.field.email", "Email")}</SortHeader></TableHead>
                  <TableHead aria-sort={ariaSort("age", sortKey, sortDir)}><SortHeader field="age" sortKey={sortKey} sortDir={sortDir} onSort={(key, dir) => { setSortKey(key); setSortDir(dir); }}>{t("Customers.Customer.field.age", "Age")}</SortHeader></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="[&>tr:nth-child(even):not(:hover)]:bg-muted/40">
                { customers.data.items.map((row) => (
                  <TableRow key={ row.id } data-testid={ ("customers-row-" + row.id) }>
                    <TableCell><RouterLink to={("/customers/" + String(row.id))} className="text-primary hover:underline">{row.display}</RouterLink>
    </TableCell>
                    <TableCell><p className="text-sm leading-relaxed">{row.email}</p></TableCell>
                    <TableCell><p className="text-sm leading-relaxed">{row.age}</p></TableCell>
                  </TableRow>
                )) }
              </TableBody>
            </Table>
            <div className="mt-3 flex flex-wrap items-center justify-end gap-2 text-sm" data-testid="pager">
              <Button type="button" variant="outline" size="sm" disabled={ pageNum <= 1 } onClick={() => { setPageNum(pageNum - 1); }}>{t("chrome.prev", "Prev")}</Button>
              <span className="text-muted-foreground">{t("chrome.pageOf", "Page {page} of {pages}", { page: pageNum, pages: Math.max(1, customers.data.totalPages) })}</span>
              <Button type="button" variant="outline" size="sm" disabled={ pageNum >= Math.max(1, customers.data.totalPages) } onClick={() => { setPageNum(pageNum + 1); }}>{t("chrome.next", "Next")}</Button>
            </div></>
          </div>
        ) }
      </>
    </div>
  );
}
