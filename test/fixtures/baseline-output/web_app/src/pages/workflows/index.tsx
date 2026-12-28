// Auto-generated.  Do not edit by hand.
import { Link as RouterLink } from "react-router";
import { t } from "../../i18n";
import { Card, CardContent } from "@/components/ui/card";

export default function WorkflowsIndex() {
  return (
    <div className="flex flex-col gap-4 [&>button]:self-start" data-testid="workflows-index">
      <nav aria-label={t("pack.shadcn.breadcrumbsLandmark.dfc3fw", "Breadcrumb")} className="app-breadcrumbs flex items-center gap-2 text-sm text-muted-foreground">
        <RouterLink to="/" className="text-primary hover:underline">{t("WebApp.page.WorkflowsIndex.anchor.n0mxf2", "Home")}</RouterLink>
    
        <p className="text-sm leading-relaxed">{t("WebApp.page.WorkflowsIndex.text.qrue75", "Workflows")}</p>
      </nav>
      <h2 className="text-2xl font-semibold tracking-tight">{t("WebApp.page.WorkflowsIndex.heading.qrue75", "Workflows")}</h2>
      <p className="text-sm leading-relaxed">{t("WebApp.page.WorkflowsIndex.text.5d4da0", "System-level orchestrations.  Pick one to run.")}</p>
      <div className="flex flex-col gap-4 [&>button]:self-start">
        <Card data-testid="workflow-card-place_order">
          <CardContent className="flex flex-col gap-4 [&>button]:self-start pt-4"><h4 className="text-lg font-medium">{t("Orders.placeOrder.name.one", "Place Order")}</h4>
          <RouterLink to="/workflows/place_order" className="text-primary hover:underline" data-testid="workflow-place_order-run">{t("WebApp.page.WorkflowsIndex.anchor.5fm2dg", "Run →")}</RouterLink>
    </CardContent>
        </Card>
      </div>
    </div>
  );
}
