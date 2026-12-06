import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// 本机 Gateway 与 Tauri 桌面端共用构建产物，使用固定文件名便于 Rust include_str! 静态内嵌
export default defineConfig({
  root: path.resolve(__dirname, "entries/gateway"),
  base: "./",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
  server: {
    port: 5174,
    proxy: {
      "/status": "http://127.0.0.1:17867",
      "/login": "http://127.0.0.1:17867",
      "/logout": "http://127.0.0.1:17867",
      "/pair": "http://127.0.0.1:17867",
    },
  },
  build: {
    outDir: path.resolve(__dirname, "../apps/gateway/ui"),
    emptyOutDir: true,
    cssCodeSplit: false,
    assetsInlineLimit: 0,
    sourcemap: false,
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
        entryFileNames: "gateway.js",
        chunkFileNames: "gateway-[name].js",
        assetFileNames: (assetInfo) => {
          if (assetInfo.name?.endsWith(".css")) return "gateway.css";
          return "[name][extname]";
        },
      },
    },
  },
});
