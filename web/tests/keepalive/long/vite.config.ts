import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

/** 只编长稿实测的那一页，和正式的一样压过。 */
export default defineConfig({
  root: fileURLToPath(new URL("../../..", import.meta.url)),
  build: {
    rolldownOptions: {
      input: fileURLToPath(new URL("index.html", import.meta.url)),
    },
  },
});
