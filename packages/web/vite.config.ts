import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  base: process.env.VITE_BASE ?? "/",
  plugins: [react(), tailwindcss()],
  publicDir: false,
  server: {
    port: 5211,
    strictPort: true,
    proxy: { "/api": { target: "http://127.0.0.1:5210", changeOrigin: true } },
  },
});
