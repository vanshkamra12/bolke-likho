/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // In development, forward /api to the Node server (npm start on port 3000).
    proxy: { "/api": "http://localhost:3000" },
  },
  test: {
    include: ["src/**/*.test.ts"],
  },
});
