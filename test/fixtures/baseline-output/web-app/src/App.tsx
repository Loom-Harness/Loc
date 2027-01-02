// Auto-generated.
import { Routes, Route, Link as RouterLink, Outlet } from "react-router";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { CORRELATION_ID } from "./api/client";
import React from "react";
import { t } from "./i18n";
import { LocaleSwitcher } from "./lib/locale-switcher";
import { Frame, NavLink, NavSection } from "@/components/ui/frame";
import { pagePerPath } from "./lib/page-per-path";
const Home = pagePerPath(React.lazy(() => import("./pages/home")));
const ProductList = pagePerPath(React.lazy(() => import("./pages/products/list")));
const ProductNew = pagePerPath(React.lazy(() => import("./pages/products/new")));
const ProductDetail = pagePerPath(React.lazy(() => import("./pages/products/detail")));
const OrderList = pagePerPath(React.lazy(() => import("./pages/orders/list")));
const OrderNew = pagePerPath(React.lazy(() => import("./pages/orders/new")));
const OrderDetail = pagePerPath(React.lazy(() => import("./pages/orders/detail")));
const CustomerList = pagePerPath(React.lazy(() => import("./pages/customers/list")));
const CustomerNew = pagePerPath(React.lazy(() => import("./pages/customers/new")));
const CustomerDetail = pagePerPath(React.lazy(() => import("./pages/customers/detail")));
const WorkflowsIndex = pagePerPath(React.lazy(() => import("./pages/workflows/index")));
const PlaceOrderWorkflowPage = pagePerPath(React.lazy(() => import("./pages/workflows/place-order")));

// App-level error boundary catches render-time crashes from any
// page component.  Without it, an unhandled exception inside
// e.g. a detail page would blank the entire shell and leave the
// user with no path back.  Reset on click navigates back to the
// home route.
class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override componentDidCatch(error: Error, info: React.ErrorInfo) {
    // eslint-disable-next-line no-console
    console.error(`App error boundary caught (correlation id ${CORRELATION_ID}):`, error, info.componentStack);
  }
  override render() {
    if (this.state.error) {
      // The crash panel: the frame stays standing; the panel names this page
      // load's correlation id, which every request it made carried, and offers
      // a reload.  The error's own text goes to the console, not the page.
      return (
        <div data-testid="app-error" className="p-4 flex flex-col gap-4">
          <Alert variant="destructive">
            <AlertTitle>{t("chrome.somethingWentWrong", "Something went wrong")}</AlertTitle>
            <AlertDescription>
              {t("chrome.crashReference", "Reference")}: <code data-testid="app-error-correlation-id">{CORRELATION_ID}</code>
            </AlertDescription>
          </Alert>
          <div className="flex gap-2">
            <Button data-testid="app-error-reload" onClick={() => window.location.reload()}>
              {t("chrome.reload", "Reload")}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                this.setState({ error: null });
                window.location.assign("/");
              }}
            >
              {t("chrome.backToHome", "Back to home")}
            </Button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

// Route-level Suspense fallback: every routed page is a lazy chunk, so a
// first visit renders the loader in the content slot while the
// chunk downloads, and the shell around it stays mounted.
function RouteLoading() {
  return (
    <div className="flex justify-center p-8" role="status" aria-label={t("chrome.routeLoading", "Loading")} data-testid="route-loading">
      <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
    </div>
  );
}

function NotFound() {
  return (
    <div data-testid="not-found" className="p-4 flex flex-col gap-4">
      <h2 className="text-2xl font-semibold tracking-tight">{t("chrome.notFound", "Not found")}</h2>
      <RouterLink to="/" className="text-primary hover:underline">← {t("chrome.backToHome", "Back to home")}</RouterLink>
    </div>
  );
}

// The ui's frame: the routed page fills its main region.
function AppShellLayout() {
  return (
    <Frame
  hasBanner={ true }
  bannerStart={<><RouterLink to="/" className="text-primary hover:underline">{t("WebApp.frame.anchor.ize8jz", "Acme")}</RouterLink>
</>}
  bannerEnd={<><div className="flex flex-row items-center gap-2">
    <LocaleSwitcher />
  </div></>}
  nav={<><nav aria-label={ t("chrome.primaryNav", "Primary navigation") } data-testid="nav-sidebar">
    <div className="flex flex-col gap-1">
      <NavSection label={<>{t("Products.Product.name.other", "Products")}</>}>
      <NavLink to="/products" data-testid="nav-products">{ t("Products.Product.name.other", "Products") }</NavLink>
    </NavSection>
    <NavSection label={<>{t("Orders.Order.name.other", "Orders")}</>}>
      <NavLink to="/orders" data-testid="nav-orders">{ t("Orders.Order.name.other", "Orders") }</NavLink>
      <NavLink to="/workflows" exact data-testid="nav-workflows">{ t("WebApp.frame.navLink.5d4hpa", "All workflows") }</NavLink>
      <NavLink to="/workflows/place_order" data-testid="nav-workflow-place_order">{ t("Orders.placeOrder.name.one", "Place Order") }</NavLink>
    </NavSection>
    <NavSection label={<>{t("Customers.Customer.name.other", "Customers")}</>}>
      <NavLink to="/customers" data-testid="nav-customers">{ t("Customers.Customer.name.other", "Customers") }</NavLink>
    </NavSection>
    </div>
  </nav></>}
  skipLabel={ t("chrome.skipToContent", "Skip to content") }
  toggleNavLabel={ t("chrome.toggleNavigation", "Toggle navigation") }
>
  <AppErrorBoundary>
    <React.Suspense fallback={ <RouteLoading /> }>
      <Outlet />
    </React.Suspense>
  </AppErrorBoundary>
</Frame>
  );
}

export default function App() {
  return (
    <React.Suspense fallback={<RouteLoading />}>
    <Routes>
      <Route element={<AppShellLayout />}>
        <Route path="/" element={<Home />} />
        <Route path="/products" element={<ProductList />} />
        <Route path="/products/new" element={<ProductNew />} />
        <Route path="/products/:id" element={<ProductDetail />} />
        <Route path="/orders" element={<OrderList />} />
        <Route path="/orders/new" element={<OrderNew />} />
        <Route path="/orders/:id" element={<OrderDetail />} />
        <Route path="/customers" element={<CustomerList />} />
        <Route path="/customers/new" element={<CustomerNew />} />
        <Route path="/customers/:id" element={<CustomerDetail />} />
        <Route path="/workflows" element={<WorkflowsIndex />} />
        <Route path="/workflows/place_order" element={<PlaceOrderWorkflowPage />} />
        <Route path="*" element={ <NotFound /> } />
      </Route>
    </Routes>
    </React.Suspense>
  );
}
