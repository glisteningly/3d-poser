import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import electron from "electron";
const root = fileURLToPath(new URL("../", import.meta.url));
if (!existsSync(new URL("../dist/index.html", import.meta.url)))
  throw Error("Please run npm run build first.");
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
console.log("Opening Rina 3D Poser desktop window...");
const child = spawn(electron, [root], {
  env,
  cwd: root,
  stdio: "inherit",
  // This is the user-facing GUI, so Windows must not hide its first window.
  windowsHide: false,
});
child.on("error", (error) => {
  console.error(error);
  process.exitCode = 1;
});
child.on("exit", (code) => process.exit(code ?? 0));
