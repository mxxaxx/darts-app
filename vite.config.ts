import { defineConfig } from "vitest/config";
import preact from "@preact/preset-vite";
export default defineConfig({
  base: "./",
  plugins: [preact()],
  build: { target: "safari16" },
  test: { include: ["tests/**/*.test.ts", "src/modules/**/*.test.ts"] },
});
