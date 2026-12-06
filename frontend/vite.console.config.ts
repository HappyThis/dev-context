import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// 平台管理端 (/admin/) 与客户工作台 (/user/) 共用同一构建产物，托管于 FastAPI /console 路径下
export default defineConfig({
  root: path.resolve(__dirname, "entries/console"),
  base: "/console/",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:17865",
    },
  },
  build: {
    outDir: path.resolve(__dirname, "../server/web"),
    emptyOutDir: true,
    sourcemap: false,
  },
});
