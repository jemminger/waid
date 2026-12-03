import { defineConfig } from "vite";
import { sveltekit } from "@sveltejs/kit/vite";
import adapter from "@sveltejs/adapter-static";
import tailwindcss from "@tailwindcss/vite";

const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [
    // Tauri has no Node.js server for SSR, so adapter-static with an index.html
    // fallback runs the site as an SPA.
    // See: https://svelte.dev/docs/kit/single-page-apps
    // See: https://v2.tauri.app/start/frontend/sveltekit/
    sveltekit({
      adapter: adapter({ fallback: "index.html" }),
    }),
    tailwindcss(),
  ],

  // Vite 8 raised its default browser target (Safari 16.4). Keep Vite 6's
  // baseline so older macOS WKWebView builds still run the app.
  build: {
    target: ["es2020", "edge88", "firefox78", "chrome87", "safari14"],
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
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
