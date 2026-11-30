import { defineConfig } from "vitest/config";
export default defineConfig({ test: { include: ["spike/s15/*.test.ts"], testTimeout: 600000 } });
