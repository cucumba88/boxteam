import { build, defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

/** The service worker (src/sw.ts) as one file at /sw.js: its address can't
 *  change between versions, and it can't share chunks with the app. */
function serviceWorker(): Plugin {
  const bundle = async (): Promise<string> => {
    const out = await build({
      configFile: false,
      logLevel: "warn",
      publicDir: false,
      build: { write: false, lib: { entry: "src/sw.ts", formats: ["iife"], name: "sw" } },
    });
    const { output } = (Array.isArray(out) ? out[0] : out) as { output: { code?: string }[] };
    return output[0].code ?? "";
  };
  return {
    name: "boxteam-service-worker",
    configureServer(server) {
      server.middlewares.use("/sw.js", (_req, res, next) => {
        bundle().then((code) => {
          res.setHeader("Content-Type", "text/javascript");
          res.end(code);
        }, next);
      });
    },
    async generateBundle() {
      this.emitFile({ type: "asset", fileName: "sw.js", source: await bundle() });
    },
  };
}

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react(), serviceWorker()],

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    proxy: {
      "/api": {
        target: "http://localhost:47870",
        changeOrigin: true,
        ws: true,
      },
    },
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
