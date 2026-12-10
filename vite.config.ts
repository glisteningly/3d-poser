import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import { resolve } from "node:path";
import { builtinModels } from "./src/models";

export default defineConfig(({ mode, command }) => {
  const web = mode === "web";
  let projectRoot = resolve("."),
    buildOutput = resolve("dist-web");
  return {
    plugins: [
      vue(),
      {
        name: "local-models",
        configResolved(config) {
          projectRoot = config.root;
          buildOutput = resolve(config.root, config.build.outDir);
        },
        configureServer(server) {
          const base = server.config.base === "./" ? "/" : server.config.base;
          server.middlewares.use(base + "models", async (req, res) => {
            let name: string;
            try {
              name = decodeURIComponent((req.url ?? "").split("?")[0]).slice(1);
            } catch {
              res.statusCode = 400;
              res.end();
              return;
            }
            if (!Object.values(builtinModels).some((m) => m.file === name)) {
              res.statusCode = 404;
              res.end();
              return;
            }
            try {
              const file = resolve(server.config.root, "model", name),
                stat = await fs.stat(file);
              res.setHeader("Content-Type", "model/gltf-binary");
              res.setHeader("Content-Length", stat.size);
              createReadStream(file)
                .on("error", () => res.destroy())
                .pipe(res);
            } catch {
              res.statusCode = 404;
              res.end();
            }
          });
        },
        async closeBundle() {
          if (!web || command !== "build") return;
          const output = resolve(buildOutput, "models");
          await fs.mkdir(output, { recursive: true });
          for (const model of Object.values(builtinModels)) {
            const file = resolve(projectRoot, "model", model.file),
              handle = await fs.open(file, "r");
            try {
              const header = Buffer.alloc(12);
              await handle.read(header, 0, 12, 0);
              if (
                header.toString("ascii", 0, 4) !== "glTF" ||
                header.readUInt32LE(4) !== 2
              )
                throw Error(
                  model.file + " 不是有效 GLB；请先运行 git lfs pull",
                );
            } finally {
              await handle.close();
            }
            await fs.copyFile(file, resolve(output, model.file));
          }
          await fs.writeFile(resolve(buildOutput, ".nojekyll"), "");
        },
      },
    ],
    base: web ? "/3d-poser/" : command === "serve" ? "/" : "./",
    publicDir: "public",
    build: { outDir: web ? "dist-web" : "dist" },
    server: { host: "127.0.0.1", port: 5173, strictPort: true },
    preview: { host: "127.0.0.1", port: 4173, strictPort: true },
  };
});
