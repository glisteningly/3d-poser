import { Matrix4, Quaternion, Vector3 } from "three";
import type {
  FaceLandmarker,
  NormalizedLandmark,
} from "@mediapipe/tasks-vision";
import type { Pose, Viewer } from "./viewer";
export interface FaceResult {
  rotation: number[];
  points: NormalizedLandmark[];
}
export interface Calibration {
  face: FaceResult;
  pose: Pose;
}
let task: FaceLandmarker | undefined;
let pending: Promise<FaceLandmarker> | undefined;
async function detector() {
  if (task) return task;
  if (!pending)
    pending = (async () => {
      const { FilesetResolver, FaceLandmarker } =
        await import("@mediapipe/tasks-vision");
      const files = await FilesetResolver.forVisionTasks(
        new URL("./mediapipe/wasm", document.baseURI).href,
      );
      task = await FaceLandmarker.createFromOptions(files, {
        baseOptions: {
          modelAssetPath: new URL(
            "./mediapipe/face_landmarker.task",
            document.baseURI,
          ).href,
          delegate: "CPU",
        },
        runningMode: "IMAGE",
        numFaces: 2,
        outputFacialTransformationMatrixes: true,
        minFaceDetectionConfidence: 0.5,
        minFacePresenceConfidence: 0.5,
      });
      return task;
    })().catch((e) => {
      pending = undefined;
      throw Error(
        "面部识别初始化失败，请检查本地 mediapipe 资源：" + e.message,
      );
    });
  return pending;
}
export async function detectFace(
  image: HTMLImageElement | HTMLCanvasElement,
): Promise<FaceResult> {
  const engine = await detector();
  const w =
      image instanceof HTMLImageElement ? image.naturalWidth : image.width,
    h = image instanceof HTMLImageElement ? image.naturalHeight : image.height;
  if (!w || !h) throw Error("图片没有有效尺寸");
  const scale = Math.min(1, 1600 / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  const result = engine.detect(canvas);
  if (!result.faceLandmarks.length)
    throw Error(
      "未检测到人脸，请使用面部清晰、无遮挡的照片；模型可先调整正面并手动校准",
    );
  if (result.faceLandmarks.length > 1)
    throw Error("检测到多张人脸，请裁剪为单人照片");
  const data = result.facialTransformationMatrixes[0]?.data;
  if (!data || data.length !== 16 || !data.every(Number.isFinite))
    throw Error("无法取得可靠的人脸姿态");
  const matrix = new Matrix4().fromArray(data),
    q = new Quaternion();
  matrix.decompose(new Vector3(), q, new Vector3());
  return { rotation: q.normalize().toArray(), points: result.faceLandmarks[0] };
}
export async function imageFromBlob(blob: Blob) {
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}
export async function calibrate(
  viewer: Viewer,
  automatic: boolean,
): Promise<Calibration> {
  const saved = viewer.pose();
  try {
    if (automatic) {
      viewer.setRotation(0, 0, 0);
      viewer.camera.fov = 32;
      viewer.camera.updateProjectionMatrix();
      // Keep the established calibration view independent of the display preset.
      viewer.resetCamera(0);
    }
    const pose = viewer.pose();
    const image = await imageFromBlob(
      await viewer.capture(900, 1200, false, { preserveFov: true }),
    );
    return { face: await detectFace(image), pose };
  } finally {
    viewer.restore(saved);
  }
}
// MediaPipe's metric face space and Three.js camera space are both right-handed.
// Compare with a render of this model, then carry the camera-space delta into world space.
export function matchedPose(
  calibration: Calibration,
  target: FaceResult,
  currentCamera: Pose["camera"] = calibration.pose.camera,
): Pose {
  const source = new Quaternion().fromArray(calibration.face.rotation);
  const delta = new Quaternion()
    .fromArray(target.rotation)
    .multiply(source.invert());
  const c = calibration.pose.camera;
  const cameraRotation = new Quaternion().setFromRotationMatrix(
    new Matrix4().lookAt(
      new Vector3().fromArray(c.position),
      new Vector3().fromArray(c.target),
      new Vector3().fromArray(c.up),
    ),
  );
  const currentRotation = new Quaternion().setFromRotationMatrix(
    new Matrix4().lookAt(
      new Vector3().fromArray(currentCamera.position),
      new Vector3().fromArray(currentCamera.target),
      new Vector3().fromArray(currentCamera.up),
    ),
  );
  const q = currentRotation
    .multiply(delta)
    .multiply(cameraRotation.clone().invert())
    .multiply(new Quaternion().fromArray(calibration.pose.rotation))
    .normalize();
  return {
    ...calibration.pose,
    rotation: q.toArray(),
    camera: {
      position: [...currentCamera.position],
      target: [...currentCamera.target],
      up: [...currentCamera.up],
      fov: currentCamera.fov,
    },
  };
}
export function closeDetector() {
  task?.close();
  task = undefined;
  pending = undefined;
}
