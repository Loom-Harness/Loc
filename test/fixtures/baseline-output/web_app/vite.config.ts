// Auto-generated.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

// A native run (`npm run dev` / `npm run preview`) serves on the deployable's
// declared port, and PORT overrides it; the image passes its own `--port`.
const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
const port = Number(env.PORT ?? 3001);

// Baseline security headers on everything `vite preview` serves.  HSTS follows
// SECURE_TRANSPORT: on unless it is set to a false spelling.
const securityHeaders: Record<string, string> = {"X-Content-Type-Options":"nosniff","X-Frame-Options":"DENY","Referrer-Policy":"strict-origin-when-cross-origin","Permissions-Policy":"camera=(), microphone=(), geolocation=()"};
if (!["false","0","off","no"].includes((env.SECURE_TRANSPORT ?? "").trim().toLowerCase())) {
  securityHeaders["Strict-Transport-Security"] = "max-age=31536000";
}

// The preview server is this app's static host, reached under whatever name
// the Ingress or proxy in front of it carries, so it answers for any host.
// The dev server keeps Vite's own host check.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  server: { port, host: true, proxy: { "/api": env.VITE_API_PROXY_TARGET ?? "http://localhost:8080" } },
  preview: { port, host: true, allowedHosts: true, headers: securityHeaders, proxy: { "/api": env.VITE_API_PROXY_TARGET ?? "http://localhost:8080" } },
});
