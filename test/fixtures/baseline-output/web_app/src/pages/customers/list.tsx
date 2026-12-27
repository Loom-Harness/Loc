// Auto-generated.  Do not edit by hand.
import { useState } from "react";
import { useNavigate, Link as RouterLink } from "react-router";
import { t } from "../../i18n";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useCustomerList } from "../../api/customer";

export default function CustomerList() {
  const navigate = useNavigate();
  const [sortKey, setSortKey] = useState<string>("");
  const [sortDir, setSortDir] = useState<string>("");
  const [pageNum, setPageNum] = useState<number>(1);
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
        { customers.data && customers.data.items.length === 0 && (
          <div className="flex min-h-[200px] items-center justify-center"><p className="text-sm text-muted-foreground">{t("WebApp.page.List.empty.u6pr2h", "No customers yet.")}</p></div>
        ) }
        { customers.data && customers.data.items.length > 0 && (
          <div className="rounded-lg border bg-card p-4 shadow-sm">
            <><Table containerClassName="md:max-h-[80vh]">
              <TableHeader className="[&_th]:sticky [&_th]:top-0 [&_th]:z-10 [&_th]:bg-background">
                <TableRow>
                  <TableHead aria-sort={ sortKey === "username" ? (sortDir === "asc" ? "ascending" : "descending") : "none" }><button type="button" style={{ background: "none", border: "none", padding: 0, font: "inherit", cursor: "pointer", userSelect: "none" }} onClick={() => { if (sortKey === "username") { setSortDir(sortDir === "asc" ? "desc" : "asc"); } else { setSortKey("username"); setSortDir("asc"); } }}>{t("Customers.Customer.field.username", "Username")}<span aria-hidden="true">{sortKey === "username" ? (sortDir === "asc" ? " ↑" : " ↓") : ""}</span></button></TableHead>
                  <TableHead aria-sort={ sortKey === "email" ? (sortDir === "asc" ? "ascending" : "descending") : "none" }><button type="button" style={{ background: "none", border: "none", padding: 0, font: "inherit", cursor: "pointer", userSelect: "none" }} onClick={() => { if (sortKey === "email") { setSortDir(sortDir === "asc" ? "desc" : "asc"); } else { setSortKey("email"); setSortDir("asc"); } }}>{t("Customers.Customer.field.email", "Email")}<span aria-hidden="true">{sortKey === "email" ? (sortDir === "asc" ? " ↑" : " ↓") : ""}</span></button></TableHead>
                  <TableHead aria-sort={ sortKey === "age" ? (sortDir === "asc" ? "ascending" : "descending") : "none" }><button type="button" style={{ background: "none", border: "none", padding: 0, font: "inherit", cursor: "pointer", userSelect: "none" }} onClick={() => { if (sortKey === "age") { setSortDir(sortDir === "asc" ? "desc" : "asc"); } else { setSortKey("age"); setSortDir("asc"); } }}>{t("Customers.Customer.field.age", "Age")}<span aria-hidden="true">{sortKey === "age" ? (sortDir === "asc" ? " ↑" : " ↓") : ""}</span></button></TableHead>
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
