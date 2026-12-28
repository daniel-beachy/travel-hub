import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const demo = process.env.VITE_MODE === "demo";

export default defineConfig({
  base: process.env.VITE_BASE ?? "/",
  plugins: [react(), tailwindcss()],
  // Holds only the demo's made-up data, so the normal build leaves it out.
  publicDir: demo ? "demo-public" : false,
  // Always defined, so the normal build drops the demo's code.
  define: { "import.meta.env.VITE_MODE": JSON.stringify(demo ? "demo" : "") },
  build: { outDir: demo ? "dist-demo" : "dist" },
  server: {
    port: 5211,
    strictPort: true,
    proxy: demo ? undefined : { "/api": { target: "http://127.0.0.1:5210", changeOrigin: true } },
  },
});
