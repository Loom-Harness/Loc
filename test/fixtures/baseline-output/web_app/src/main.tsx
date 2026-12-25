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
import { ErrorBoundary } from "./ErrorBoundary";

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 5_000, retry: 1 } },
});

// Optional basename hook the host page can set before the bundle
// runs.  When present (e.g. the Loom playground iframe served at
// `<deploy>/<sandbox>/` injects `window.__APP_BASENAME__`
// = `/<deploy>/<sandbox>`), routes resolve relative to it
// so links like `/customers` push state inside the iframe scope.
// Plain deploys leave it undefined and the router defaults to `/`.
const basename =
  (typeof window !== "undefined"
    ? (window as { __APP_BASENAME__?: string }).__APP_BASENAME__
    : undefined) ?? undefined;

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
    <QueryClientProvider client={queryClient}>
      <Toaster position="top-right" richColors />
      <BrowserRouter basename={basename}>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
    </ErrorBoundary>
  </React.StrictMode>,
);
