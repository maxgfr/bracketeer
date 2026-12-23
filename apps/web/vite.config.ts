import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// GitHub Pages serves the app from the root of https://bracketeer.maxgfr.fr/.
// Override with BASE_PATH=/some/path/ for a deployment under a sub-path.
const base = process.env.BASE_PATH ?? "/";

export default defineConfig({
  base,
  plugins: [react(), tailwindcss()],
  // The engine is consumed straight from TypeScript source across the workspace,
  // so it must not be pre-bundled as an opaque dependency.
  optimizeDeps: { exclude: ["@bracketeer/engine"] },
});
