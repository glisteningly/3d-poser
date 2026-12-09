import fs from "node:fs/promises";
import { createHash } from "node:crypto";
const modelPath = "public/mediapipe/face_landmarker.task";
const sha = "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff";
await fs.mkdir("public/mediapipe", { recursive: true });
await fs.cp(
  "node_modules/@mediapipe/tasks-vision/wasm",
  "public/mediapipe/wasm",
  { recursive: true },
);
await fs.mkdir("public/draco", { recursive: true });
for (const name of [
  "draco_decoder.js",
  "draco_decoder.wasm",
  "draco_wasm_wrapper.js",
])
  await fs.copyFile(
    "node_modules/three/examples/jsm/libs/draco/gltf/" + name,
    "public/draco/" + name,
  );
let bytes = await fs.readFile(modelPath).catch(() => null);
if (!bytes || createHash("sha256").update(bytes).digest("hex") !== sha) {
  console.log("Downloading Google Face Landmarker (~3.6 MB)...");
  const response = await fetch(
    "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
    { signal: AbortSignal.timeout(180000) },
  );
  if (!response.ok) throw Error("Model download HTTP " + response.status);
  bytes = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== sha)
    throw Error("Face Landmarker checksum mismatch");
  await fs.writeFile(modelPath, bytes);
}
console.log(
  "Local WASM, Draco and Face Landmarker assets ready; model checksum verified.",
);
