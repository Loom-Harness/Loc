// Auto-generated.
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import React from "react";
// Named import — React 19's react-dom no longer re-exports the
// client APIs through its default namespace.
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "sonner";
import "./globals.css";
import App from "./App";
import { ApiError } from "./api/client";
import { ErrorBoundary } from "./ErrorBoundary";
import { getLocale, subscribe, t } from "./i18n";
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      // Once more on a failure; a record that is not there will not be there
      // on the second ask either.
      retry: (failures, error) =>
        failures < 1 && !(error instanceof ApiError && error.status === 404),
    },
  },
});

// Optional basename hook the host page can set before the bundle
// runs.  With it, routes resolve under that sub-path, so the app can be
// served from one (in an iframe, for example).  Without it the router
// defaults to `/`.
const basename =
  (typeof window !== "undefined"
    ? (window as { __APP_BASENAME__?: string }).__APP_BASENAME__
    : undefined) ?? undefined;

/** The notification area, named for screen readers in the page's language. */
function Toasts() {
  React.useSyncExternalStore(subscribe, getLocale, getLocale);
  return (
    <Toaster position="top-right" richColors containerAriaLabel={t("chrome.notifications", "Notifications")} />
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
    <QueryClientProvider client={queryClient}>
      <Toasts />
      <BrowserRouter basename={basename}>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
    </ErrorBoundary>
  </React.StrictMode>,
);
