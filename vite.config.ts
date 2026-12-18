import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

const FRAMEWORK_CHUNK_RE =
  /(?:\/node_modules\/(?:react|react-dom|scheduler|use-sync-external-store)\/|^\0(?:vite\/preload-helper\.js|commonjsHelpers\.js)$)/;

const VENDOR_CHUNK_RULES: ReadonlyArray<
  readonly [chunkName: string, pattern: RegExp]
> = [
  ["vendor-xterm", /\/node_modules\/@xterm\//],
  ["vendor-monaco", /\/node_modules\/(?:@monaco-editor|monaco-editor)\//],
  ["vendor-quill", /\/node_modules\/(?:quill|parchment|quill-delta)\//],
  ["vendor-arborist", /\/node_modules\/react-arborist\//],
  ["vendor-mermaid", /\/node_modules\/(?:mermaid|@mermaid-js)\//],
  [
    "vendor-markdown",
    /\/node_modules\/(?:react-markdown|remark-|rehype-|unified|mdast-|hast-|micromark|unist-|vfile|highlight\.js)/,
  ],
];

function resolveManualChunk(id: string): string | undefined {
  const normalized = id.replace(/\\/g, "/");
  if (FRAMEWORK_CHUNK_RE.test(normalized)) {
    return "framework";
  }
  if (!normalized.includes("/node_modules/")) {
    return undefined;
  }

  for (const [chunkName, pattern] of VENDOR_CHUNK_RULES) {
    if (pattern.test(normalized)) {
      return chunkName;
    }
  }

  return undefined;
}

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: resolveManualChunk,
      },
    },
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
