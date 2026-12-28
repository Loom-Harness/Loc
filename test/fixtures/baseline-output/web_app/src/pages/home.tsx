// Auto-generated.  Do not edit by hand.
import { Link as RouterLink } from "react-router";
import { t } from "../i18n";
import { Card, CardContent } from "@/components/ui/card";

export default function Home() {
  return (
    <div className="flex flex-col gap-4 [&>button]:self-start" data-testid="home">
      <h2 className="text-2xl font-semibold tracking-tight">{t("WebApp.page.Home.heading.okelqr", "Welcome")}</h2>
      <p className="text-sm leading-relaxed">{t("WebApp.page.Home.text.je8653", "Pick a section from the sidebar to start, or jump straight in below.")}</p>
      <div className="flex flex-col gap-4 [&>button]:self-start">
        <Card>
          <CardContent className="flex flex-col gap-4 [&>button]:self-start pt-4"><h4 className="text-lg font-medium">{t("Products.Product.name.other", "Products")}</h4>
          <RouterLink to="/products" className="text-primary hover:underline">{t("WebApp.page.Home.anchor.zzscfl", "Open products →")}</RouterLink>
    </CardContent>
        </Card>
        <Card>
          <CardContent className="flex flex-col gap-4 [&>button]:self-start pt-4"><h4 className="text-lg font-medium">{t("Orders.Order.name.other", "Orders")}</h4>
          <RouterLink to="/orders" className="text-primary hover:underline">{t("WebApp.page.Home.anchor.9q5sic", "Open orders →")}</RouterLink>
    </CardContent>
        </Card>
        <Card>
          <CardContent className="flex flex-col gap-4 [&>button]:self-start pt-4"><h4 className="text-lg font-medium">{t("Customers.Customer.name.other", "Customers")}</h4>
          <RouterLink to="/customers" className="text-primary hover:underline">{t("WebApp.page.Home.anchor.ovrhvu", "Open customers →")}</RouterLink>
    </CardContent>
        </Card>
        <Card>
          <CardContent className="flex flex-col gap-4 [&>button]:self-start pt-4"><h4 className="text-lg font-medium">{t("WebApp.page.Home.heading.qrue75", "Workflows")}</h4>
          <RouterLink to="/workflows" className="text-primary hover:underline">{t("WebApp.page.Home.anchor.l9bem9", "Open workflows →")}</RouterLink>
    </CardContent>
        </Card>
      </div>
    </div>
  );
}
