import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { createReadStream } from "node:fs";
import { resolve } from "node:path";
import { builtinModels } from "./src/models";
export default defineConfig({
  plugins: [
    vue(),
    {
      name: "local-models",
      configureServer(server) {
        server.middlewares.use("/models", (req, res) => {
          const name = decodeURIComponent((req.url || "").split("?")[0]).slice(
            1,
          );
          if (
            !Object.values(builtinModels).some((model) => model.file === name)
          ) {
            res.statusCode = 404;
            res.end();
            return;
          }
          res.setHeader("Content-Type", "model/gltf-binary");
          createReadStream(resolve("model", name))
            .on("error", () => {
              res.statusCode = 404;
              res.end();
            })
            .pipe(res);
        });
      },
    },
  ],
  base: "./",
  publicDir: "public",
  server: { host: "127.0.0.1", port: 5173, strictPort: true },
});
