import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const buildStamp = Date.now().toString(36);

export default defineConfig({
  base: "./",
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "bust-config-js-cache",
      transformIndexHtml(html) {
        // на мобильном safari и chrome старый config.js залипает в кэше без смены query-версии
        return html.replace("./config.js?v=1", `./config.js?v=${buildStamp}`);
      },
    },
  ],
  build: {
    rollupOptions: {
      output: {
        entryFileNames: "assets/[name]-[hash].js",
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: "./src/test-setup.ts",
  },
});
