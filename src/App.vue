<script setup lang="ts">
import {
  ref,
  reactive,
  watch,
  onMounted,
  onBeforeUnmount,
  computed,
  nextTick,
} from "vue";
import { Euler, MathUtils, Vector3 } from "three";
import {
  Viewer,
  defaultDistance,
  type CameraFrame,
  type Crop,
  type FaceAnchor,
  type Pose,
} from "./viewer";
import { builtinModels, type BuiltinModel } from "./models";
import { modelUrl, desktop } from "./platform";
import type { BrowserArchive } from "./web-export";
import FaceRefinement from "./FaceRefinement.vue";
import type { FitResult } from "./pose-fit";
import { readSettings, writeSettings } from "./settings";
import {
  compareLandmarks,
  containCoordinates,
  contactSheet,
  pixelCrop,
  suggestCrop,
} from "./reference";
const settings = readSettings();
const focalPresets = [24, 35, 50, 85, 135];
import {
  detectFace,
  calibrate,
  matchedPose,
  closeDetector,
  imageFromBlob,
  type Calibration,
  type FaceResult,
} from "./face";
const host = ref<HTMLElement>();
let viewer: Viewer | undefined;
const loading = ref(false),
  busy = ref(false),
  progress = ref(0),
  error = ref(""),
  message = ref("准备加载模型"),
  modelName = ref(""),
  triangles = ref(0);
const angles = reactive({ pitch: 0, yaw: 0, roll: 0 });
let syncingAngles = false;
const focal = ref(settings.focal),
  linkComposition = ref(settings.linkComposition),
  background = ref(settings.background),
  exposure = ref(settings.exposure),
  grid = ref(settings.grid),
  axes = ref(settings.axes),
  transparent = ref(settings.transparent);
const width = ref(settings.width),
  height = ref(settings.height),
  viewportArea = ref<HTMLElement>(),
  area = reactive({ width: 500, height: 700 });
let areaObserver: ResizeObserver | undefined;
const outputAspect = computed(() =>
  Number(width.value) >= 128 && Number(height.value) >= 128
    ? Number(width.value) / Number(height.value)
    : 0.75,
);
const stageStyle = computed(() => {
  const aspect = outputAspect.value;
  const w = Math.min(area.width, area.height * aspect);
  return { width: `${w}px`, height: `${w / aspect}px` };
});
const modelInput = ref<HTMLInputElement>(),
  poseInput = ref<HTMLInputElement>();
const photoInput = ref<HTMLInputElement>(),
  photoUrl = ref(""),
  photoName = ref(""),
  photoImage = ref<HTMLImageElement>(),
  face = ref<FaceResult>(),
  overlay = ref(false),
  opacity = ref(settings.opacity),
  showPoints = ref(settings.showPoints),
  faceStatus = ref("导入单人照片，识别面部朝向。"),
  calibrated = ref(false);
const photoDragging = ref(false);
let photoDragDepth = 0;
let calibration: Calibration | undefined;
const distance = ref(defaultDistance),
  fov = ref({ horizontal: 0, vertical: 0 });
const anchor = ref<FaceAnchor>(),
  useAnchor = ref(false),
  picking = ref<number[][]>();
let focalGesture: CameraFrame | undefined;
type ModelSource = File | BuiltinModel;
let modelSource: ModelSource = "low";
type RefinementRecord = {
  modelFingerprint: string;
  mode: FitResult["mode"];
  focal: number;
  pointCount: number;
  rms: number;
  normalizedRms: number;
  pose: Pose;
};
const refinementRecord = ref<RefinementRecord>();
type Snapshot = {
  pose: Pose;
  frame: CameraFrame;
  source: ModelSource;
  width: number;
  height: number;
  anchor?: FaceAnchor;
  useAnchor: boolean;
  refinement?: RefinementRecord;
};
const slots = reactive<{ A?: Snapshot; B?: Snapshot }>({});
const historyCount = ref(0);
const history: Snapshot[] = [];
let interactionStart: Snapshot | undefined;
type ExportBridge = {
  open(): Promise<boolean>;
  write(name: string, bytes: ArrayBuffer): Promise<void>;
  close(): Promise<void>;
};
const exportBridge = (window as Window & { rinaExports?: ExportBridge })
  .rinaExports;
const selectedFocals = ref([35, 50, 85]);
const sidecar = ref(false),
  sheet = ref(false),
  job = ref(""),
  cancelled = ref(false);
const crop = ref<Crop>(),
  cropMode = ref<"head" | "face" | "manual">();
const cropStart = ref<readonly [number, number]>();
const choosingCrop = ref(false);
type Preview = { frame: CameraFrame; anchored: boolean; url: string };
const previews = ref<Preview[]>([]);
let comparisonBase: Snapshot | undefined;
const compareMode = ref<"photo" | "focals">();
const renderPhoto = ref("");
const renderFace = ref<FaceResult>();
const compared = ref({ aspect: 0.75, height: 0 });
const showErrors = ref(false),
  alignErrors = ref(false);
const zoomPhoto = ref(1),
  photoCenter = ref({ x: 0.5, y: 0.5 });
const linkedZoom = ref(true),
  comparisonOpacity = ref(1),
  showComparePhoto = ref(true);
const zoomOrigin = computed(() => {
  if (!photoImage.value) return "50% 50%";
  const image = photoImage.value;
  const center = containCoordinates(
    photoCenter.value,
    image.naturalWidth / image.naturalHeight,
    compared.value.aspect,
  );
  return `${center.x * 100}% ${center.y * 100}%`;
});
const diagnostic = computed(() => {
  if (
    !showErrors.value ||
    !face.value ||
    !renderFace.value ||
    !photoImage.value
  )
    return;
  try {
    return compareLandmarks(
      face.value,
      renderFace.value,
      photoImage.value.naturalWidth / photoImage.value.naturalHeight,
      compared.value.aspect,
      alignErrors.value,
    );
  } catch {
    return undefined;
  }
});
const centerMarker = computed(() => {
  if (!face.value || !photoImage.value) return;
  return containCoordinates(
    face.value.points[168],
    photoImage.value.naturalWidth / photoImage.value.naturalHeight,
    compared.value.aspect,
  );
});
const ready = computed(
  () => !!modelName.value && !loading.value && !busy.value,
);
const fields = [
  { key: "yaw" as const, label: "左右转头", axis: "Y", min: -180, max: 180 },
  {
    key: "pitch" as const,
    label: "抬头 / 低头",
    axis: "X",
    min: -180,
    max: 180,
  },
  { key: "roll" as const, label: "侧倾", axis: "Z", min: -180, max: 180 },
];
function fail(e: unknown) {
  error.value = e instanceof Error ? e.message : String(e);
}
function clear() {
  error.value = "";
  message.value = "";
}
async function load(url: string, name: string, source: ModelSource) {
  if (loading.value || busy.value) return;
  loading.value = true;
  progress.value = 0;
  clear();
  try {
    await viewer!.load(
      url,
      name,
      (p) => (progress.value = p),
      typeof source === "string" ? builtinModels[source].eyeHeight : 0,
    );
    modelName.value = name;
    refinementRecord.value = undefined;
    modelSource = source;
    anchor.value = undefined;
    picking.value = undefined;
    triangles.value = viewer!.triangles;
    calibration = undefined;
    calibrated.value = false;
    Object.assign(angles, { pitch: 0, yaw: 0, roll: 0 });
    syncCamera();
    message.value = "模型已就绪";
  } catch (e) {
    fail(e);
  } finally {
    loading.value = false;
  }
}
function loadDefaultModel() {
  return loadBuiltinModel("low");
}
function loadBuiltinModel(kind: BuiltinModel) {
  const model = builtinModels[kind];
  return load(modelUrl(model.file), model.file, kind);
}
async function loadFile(file: File) {
  const url = URL.createObjectURL(file);
  try {
    await load(url, file.name, file);
  } finally {
    URL.revokeObjectURL(url);
  }
}
async function importModel(e: Event) {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  if (!f) return;
  try {
    await loadFile(f);
  } finally {
    input.value = "";
  }
}
function syncCamera() {
  if (!viewer) return;
  const camera = viewer.camera;
  focal.value = Number(camera.getFocalLength().toFixed(1));
  distance.value = viewer.distance;
  fov.value = {
    vertical: camera.fov,
    horizontal: MathUtils.radToDeg(
      2 *
        Math.atan(camera.aspect * Math.tan(MathUtils.degToRad(camera.fov / 2))),
    ),
  };
}
function setFocal(value: number) {
  if (!viewer) return;
  clear();
  const mm = Math.min(200, Math.max(15, Number(value) || 61));
  const before = snapshot();
  try {
    if (linkComposition.value)
      applyLinkedFocal(
        focalGesture ?? viewer.frame(),
        mm,
        focalGesture ? undefined : activeAnchor(),
      );
    else viewer.setFocal(mm);
    if (!focalGesture) remember(before);
  } catch (e) {
    fail(e);
  } finally {
    syncCamera();
  }
}
function applyLinkedFocal(
  base: CameraFrame,
  mm: number,
  faceAnchor?: FaceAnchor,
) {
  const result = viewer!.linkedFrame(base, mm, faceAnchor);
  viewer!.applyFrame(result.frame);
  if (faceAnchor && !result.anchored)
    message.value = "面部锚点不可用，已使用观察中心";
}
function activeAnchor() {
  return useAnchor.value ? anchor.value : undefined;
}
function snapshot(): Snapshot {
  return {
    pose: viewer!.pose(),
    frame: viewer!.frame(),
    source: modelSource,
    width: width.value,
    height: height.value,
    anchor: anchor.value,
    useAnchor: useAnchor.value,
    refinement: refinementRecord.value,
  };
}
function remember(before?: Snapshot) {
  if (
    !before ||
    !modelName.value ||
    JSON.stringify(before) === JSON.stringify(snapshot())
  )
    return;
  history.push(before);
  if (history.length > 24) history.shift();
  historyCount.value = history.length;
}
function beginFocal() {
  focalGesture = viewer?.frame();
  interactionStart = viewer && snapshot();
}
function endFocal() {
  if (
    focalGesture &&
    linkComposition.value &&
    activeAnchor() &&
    focal.value !== focalGesture.focal
  ) {
    try {
      applyLinkedFocal(focalGesture, focal.value, activeAnchor());
    } catch (e) {
      fail(e);
    }
    syncCamera();
  }
  focalGesture = undefined;
  remember(interactionStart);
  interactionStart = undefined;
}
function adjust(operation: () => void) {
  clear();
  const before = snapshot();
  try {
    operation();
    remember(before);
  } catch (e) {
    fail(e);
  }
  syncCamera();
}
function changeDistance(value: number) {
  if (interactionStart) {
    clear();
    try {
      viewer!.setDistance(value);
    } catch (e) {
      fail(e);
    }
    syncCamera();
  } else adjust(() => viewer!.setDistance(value));
}
async function restoreSnapshot(saved: Snapshot) {
  if (modelSource !== saved.source) {
    if (typeof saved.source === "string") await loadBuiltinModel(saved.source);
    else await loadFile(saved.source);
    if (modelSource !== saved.source) throw Error("无法恢复快照中的模型");
  }
  width.value = saved.width;
  height.value = saved.height;
  await nextTick();
  viewer!.resize();
  viewer!.restore(saved.pose);
  viewer!.applyFrame(saved.frame);
  anchor.value = saved.anchor;
  useAnchor.value = saved.useAnchor;
  refinementRecord.value = saved.refinement;
  syncPose();
}
async function applySnapshot(saved: Snapshot, undo = false) {
  clear();
  const before = snapshot();
  try {
    await restoreSnapshot(saved);
    if (undo) history.pop();
    else remember(before);
    historyCount.value = history.length;
  } catch (e) {
    fail(e);
  }
}
function stagePoint(event: MouseEvent) {
  const rect = host.value!.getBoundingClientRect();
  return [
    (event.clientX - rect.left) / rect.width,
    (event.clientY - rect.top) / rect.height,
  ] as const;
}
function selectPoint(event: MouseEvent) {
  if (!picking.value) return;
  const point = viewer!.pick(...stagePoint(event));
  if (!point) return;
  picking.value.push(point);
  const count = picking.value.length;
  if (count === 3) {
    anchor.value = picking.value as FaceAnchor;
    picking.value = undefined;
    useAnchor.value = true;
    message.value = "已设置面部锚点";
  } else
    message.value =
      count === 1
        ? "请选择第一个尺度参考点（如左眼角）"
        : "请选择第二个尺度参考点（如右眼角）";
}
function selectCrop(event: MouseEvent) {
  const point = stagePoint(event).map((x) => MathUtils.clamp(x, 0, 1)) as [
    number,
    number,
  ];
  if (!cropStart.value) {
    cropStart.value = point;
    message.value = "请选择裁切框的另一角";
    return;
  }
  const [x, y] = cropStart.value;
  const [right, bottom] = point;
  const w = Math.abs(x - right),
    h = Math.abs(y - bottom);
  if (w * width.value < 128 || h * height.value < 128) {
    error.value = "裁切区域至少需要 128 × 128 像素";
    return;
  }
  crop.value = {
    x: Math.min(x, right),
    y: Math.min(y, bottom),
    width: w,
    height: h,
  };
  cropMode.value = "manual";
  choosingCrop.value = false;
  cropStart.value = undefined;
  message.value = "裁切框已设置";
  error.value = "";
}
function toggleCrop() {
  picking.value = undefined;
  choosingCrop.value = !choosingCrop.value;
  cropStart.value = undefined;
  message.value = choosingCrop.value ? "请依次点选裁切框的两个对角" : "";
}
function previewSize(max: number) {
  const w = Number(width.value),
    h = Number(height.value);
  if (
    !Number.isInteger(w) ||
    !Number.isInteger(h) ||
    Math.min(w, h) < 128 ||
    Math.max(w, h) > 8192 ||
    w * h > 34000000
  )
    throw Error("请先设置有效的输出尺寸");
  const scale = Math.max(
    128 / Math.min(w, h),
    Math.min(1, max / Math.max(w, h)),
  );
  return [Math.round(w * scale), Math.round(h * scale)] as const;
}
async function choosePreset(fullHead: boolean) {
  busy.value = true;
  clear();
  try {
    const [w, h] = previewSize(900);
    const found = await detectFace(
      await imageFromBlob(await viewer!.capture(w, h, false)),
    );
    crop.value = suggestCrop(found, fullHead);
    cropMode.value = fullHead ? "head" : "face";
    message.value = fullHead
      ? "请核对发型是否完整，必要时手动框选"
      : "已设置面部特写范围";
  } catch {
    fail("无法从当前视角估算头部位置，请手动框选");
  } finally {
    busy.value = false;
  }
}
function releasePreviews() {
  previews.value.forEach((p) => URL.revokeObjectURL(p.url));
  previews.value = [];
}
function frameDistance(frame: CameraFrame) {
  return new Vector3()
    .fromArray(frame.position)
    .distanceTo(new Vector3().fromArray(frame.target));
}
function focusSelection() {
  const values = [...selectedFocals.value].sort((a, b) => a - b);
  if (values.length < 2) throw Error("请至少选择两个焦段");
  return values;
}
async function generatePreviews() {
  busy.value = true;
  cancelled.value = false;
  clear();
  const base = snapshot();
  releasePreviews();
  comparisonBase = base;
  compareMode.value = "focals";
  try {
    const values = focusSelection();
    const [w, h] = previewSize(640);
    for (const [i, mm] of values.entries()) {
      if (cancelled.value) break;
      job.value = `焦段预览 ${i + 1}/${values.length}`;
      const result = viewer!.linkedFrame(
        base.frame,
        mm,
        base.useAnchor ? base.anchor : undefined,
      );
      const blob = await viewer!.capture(w, h, transparent.value, {
        frame: result.frame,
      });
      if (!cancelled.value)
        previews.value.push({ ...result, url: URL.createObjectURL(blob) });
    }
    if (cancelled.value) message.value = "已取消焦段预览";
  } catch (e) {
    fail(e);
  } finally {
    job.value = "";
    busy.value = false;
  }
}
async function usePreview(preview: Preview, high = false) {
  if (!comparisonBase) return;
  const saved = { ...comparisonBase, frame: preview.frame };
  if (high && saved.source !== "high") {
    saved.source = "high";
    saved.anchor = undefined;
    saved.useAnchor = false;
  }
  await applySnapshot(saved);
  compareMode.value = undefined;
}
async function showPhotoCompare() {
  busy.value = true;
  clear();
  renderFace.value = undefined;
  try {
    const [w, h] = previewSize(900);
    const image = await viewer!.capture(w, h, false);
    if (renderPhoto.value) URL.revokeObjectURL(renderPhoto.value);
    renderPhoto.value = URL.createObjectURL(image);
    compared.value = { aspect: w / h, height: h };
    compareMode.value = "photo";
    if (showErrors.value || showPoints.value) {
      try {
        face.value ??= await detectFace(photoImage.value!);
        if (showErrors.value)
          renderFace.value = await detectFace(await imageFromBlob(image));
      } catch (e) {
        if (showErrors.value) fail(e);
      }
    }
  } catch (e) {
    fail(e);
  } finally {
    busy.value = false;
  }
}
function selectPhotoCenter(event: MouseEvent) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const image = photoImage.value!;
  const ratio =
    image.naturalWidth / image.naturalHeight / (rect.width / rect.height);
  const w = Math.min(1, ratio),
    h = Math.min(1, 1 / ratio);
  photoCenter.value = {
    x: MathUtils.clamp(
      ((event.clientX - rect.left) / rect.width - (1 - w) / 2) / w,
      0,
      1,
    ),
    y: MathUtils.clamp(
      ((event.clientY - rect.top) / rect.height - (1 - h) / 2) / h,
      0,
      1,
    ),
  };
}
function samePose(a: Pose, b: Pose) {
  const close = (x: number[], y: number[]) =>
    x.length === y.length && x.every((n, i) => Math.abs(n - y[i]) < 1e-7);
  return (
    a.model === b.model &&
    (close(a.rotation, b.rotation) ||
      close(
        a.rotation,
        b.rotation.map((n) => -n),
      )) &&
    close(a.camera.position, b.camera.position) &&
    close(a.camera.target, b.camera.target) &&
    close(a.camera.up, b.camera.up) &&
    Math.abs(a.camera.fov - b.camera.fov) < 1e-7
  );
}
function metadata(
  frame: CameraFrame,
  w: number,
  h: number,
  region?: Crop,
  anchorMode: "face" | "target" | "fixed" = linkComposition.value
    ? "target"
    : "fixed",
) {
  const camera = viewer!.cameraFor(frame, w / h);
  const stored = region ?? { x: 0, y: 0, width: w, height: h };
  return new Blob(
    [
      JSON.stringify(
        {
          version: 1,
          model: modelName.value,
          modelVersion:
            typeof modelSource === "string"
              ? builtinModels[modelSource].version
              : null,
          rotation: viewer!.pose().rotation,
          camera: {
            position: frame.position,
            target: frame.target,
            up: frame.up,
            focal: frame.focal,
            focalConvention: "Three.js filmGauge 35 mm",
            distance: frameDistance(frame),
            verticalFov: camera.fov,
            horizontalFov: MathUtils.radToDeg(
              2 *
                Math.atan(
                  camera.aspect * Math.tan(MathUtils.degToRad(camera.fov / 2)),
                ),
            ),
          },
          anchor: anchorMode === "face" ? activeAnchor() : null,
          anchorMode,
          frame: { width: w, height: h },
          resolution: { width: stored.width, height: stored.height },
          exposure: exposure.value,
          background: transparent.value ? null : background.value,
          crop: region ?? null,
          type: region ? cropMode.value : "full",
          poseMatch: calibrated.value ? "baseline-set" : null,
          sourceRefinement:
            refinementRecord.value &&
            samePose(viewer!.pose(), refinementRecord.value.pose)
              ? refinementRecord.value
              : null,
          created: new Date().toISOString(),
        },
        null,
        2,
      ),
    ],
    { type: "application/json" },
  );
}
function fileStem(frame: CameraFrame, w: number, h: number, stamp: number) {
  const model = modelName.value
    .replace(/\.glb$/i, "")
    .replace(/[^a-z0-9_-]/gi, "_")
    .slice(0, 48);
  return `Rina_${model}_f${String(Number(frame.focal.toFixed(1)))
    .replace(".", "p")
    .padStart(3, "0")}_${stamp}_${w}x${h}`;
}
async function batchExport() {
  busy.value = true;
  cancelled.value = false;
  clear();
  let directory = false,
    completed = 0;
  let archive: BrowserArchive | undefined,
    failed = false;
  const stamp = Date.now();
  const sheetItems: { image: ImageBitmap; label: string }[] = [];
  try {
    const values = focusSelection();
    if (exportBridge) {
      directory = await exportBridge.open();
      if (!directory) return;
    } else {
      const { BrowserArchive } = await import("./web-export");
      archive = new BrowserArchive();
    }
    const write = async (blob: Blob, name: string) => {
      if (exportBridge)
        await exportBridge.write(name, await blob.arrayBuffer());
      else await archive!.add(blob, name);
    };
    const base = viewer!.frame(),
      w = Number(width.value),
      h = Number(height.value);
    const region = crop.value && pixelCrop(crop.value, w, h);
    for (const [i, mm] of values.entries()) {
      if (cancelled.value) break;
      job.value = `正在导出 ${i + 1}/${values.length} · ${mm} mm`;
      const { frame, anchored } = viewer!.linkedFrame(base, mm, activeAnchor());
      const png = await viewer!.capture(w, h, transparent.value, {
        frame,
        crop: region,
      });
      if (cancelled.value) break;
      const stem = fileStem(
        frame,
        region?.width ?? w,
        region?.height ?? h,
        stamp,
      );
      await write(png, stem + ".png");
      completed++;
      if (sidecar.value)
        await write(
          metadata(frame, w, h, region, anchored ? "face" : "target"),
          stem + ".json",
        );
      if (sheet.value && !cancelled.value) {
        const outputW = region?.width ?? w,
          outputH = region?.height ?? h;
        const scale = Math.min(1, 480 / outputW, 500 / outputH);
        sheetItems.push({
          image: await createImageBitmap(png, {
            resizeWidth: Math.max(1, Math.round(outputW * scale)),
            resizeHeight: Math.max(1, Math.round(outputH * scale)),
          }),
          label: `${mm} mm · ${frameDistance(frame).toFixed(2)} · ${anchored ? "面部锚点" : "观察中心"}`,
        });
      }
    }
    if (sheetItems.length && !cancelled.value) {
      const blob = await contactSheet(sheetItems);
      if (!cancelled.value) await write(blob, `Rina_contact_${stamp}.png`);
    }
    message.value = cancelled.value
      ? `已取消，保留已导出的 ${completed} 张 PNG`
      : `已导出 ${completed} 张 PNG`;
  } catch (e) {
    failed = true;
    fail(e);
    message.value = `已保存 ${completed} 张 PNG`;
  } finally {
    if (archive && completed > 0) {
      try {
        save(
          archive.finish(),
          `Rina_batch_${stamp}${cancelled.value || failed ? "_partial" : ""}.zip`,
        );
      } catch (e) {
        fail(e);
      }
    }
    sheetItems.forEach((item) => item.image.close());
    if (directory) await exportBridge?.close().catch(fail);
    job.value = "";
    busy.value = false;
  }
}
function syncPose() {
  const a = new Euler().setFromQuaternion(viewer!.pivot.quaternion, "YXZ");
  const deg = (n: number) => Number(MathUtils.radToDeg(n).toFixed(1));
  syncingAngles = true;
  Object.assign(angles, { pitch: deg(a.x), yaw: deg(a.y), roll: deg(a.z) });
  syncingAngles = false;
  syncCamera();
}
async function importPhoto(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (file) await loadPhoto(file);
}
function photoDragEnter(event: DragEvent) {
  if (!ready.value || !event.dataTransfer?.types.includes("Files")) return;
  photoDragDepth++;
  photoDragging.value = true;
}
function photoDragLeave() {
  photoDragDepth = Math.max(0, photoDragDepth - 1);
  if (!photoDragDepth) photoDragging.value = false;
}
function photoDragOver(event: DragEvent) {
  if (event.dataTransfer)
    event.dataTransfer.dropEffect = ready.value ? "copy" : "none";
}
async function dropPhoto(event: DragEvent) {
  photoDragDepth = 0;
  photoDragging.value = false;
  if (!ready.value) return;
  const files = event.dataTransfer?.files;
  if (!files?.length) return;
  if (files.length !== 1) {
    clear();
    fail(Error("请每次拖入一张参考照片"));
    return;
  }
  await loadPhoto(files[0]);
}
async function loadPhoto(file: File) {
  if (!ready.value) return;
  clear();
  busy.value = true;
  faceStatus.value = "正在读取照片…";
  try {
    if (
      !["image/png", "image/jpeg", "image/webp"].includes(file.type) &&
      !(file.type === "" && /\.(png|jpe?g|webp)$/i.test(file.name))
    )
      throw Error("请使用 PNG、JPEG 或 WebP 图片");
    if (file.size > 40 * 1024 * 1024) throw Error("请使用小于 40 MB 的照片");
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.src = url;
    try {
      await image.decode();
    } catch {
      URL.revokeObjectURL(url);
      throw Error("无法解码图片，请使用 PNG、JPEG 或 WebP");
    }
    if (photoUrl.value) URL.revokeObjectURL(photoUrl.value);
    photoUrl.value = url;
    photoName.value = file.name;
    photoImage.value = image;
    face.value = undefined;
    compareMode.value = undefined;
    zoomPhoto.value = 1;
    photoCenter.value = { x: 0.5, y: 0.5 };
    faceStatus.value = "照片已载入，点击自动匹配。";
  } catch (e) {
    fail(e);
    faceStatus.value = photoImage.value
      ? "图片读取失败，已保留原参考照片。"
      : "图片读取失败";
  } finally {
    busy.value = false;
  }
}
async function match() {
  if (!ready.value || !photoImage.value) return;
  busy.value = true;
  clear();
  faceStatus.value = "正在初始化本地识别…";
  await new Promise((r) =>
    requestAnimationFrame(() => requestAnimationFrame(r)),
  );
  try {
    const before = snapshot();
    const currentCamera = viewer!.pose().camera;
    const target = await detectFace(photoImage.value);
    face.value = target;
    faceStatus.value = "已检测 478 个关键点，正在匹配…";
    if (!calibration) {
      calibration = await calibrate(viewer!, true);
      calibrated.value = true;
    }
    viewer!.restore(matchedPose(calibration, target, currentCamera));
    refinementRecord.value = undefined;
    remember(before);
    syncPose();
    faceStatus.value = "姿态已匹配 · 可继续手动微调";
    message.value = "已应用初步朝向；请按照片微调角度、缩放和平移。";
  } catch (e) {
    fail(e);
    faceStatus.value = "匹配未完成，请检查照片或正面基准";
  } finally {
    busy.value = false;
  }
}
async function setBaseline() {
  if (!ready.value) return;
  busy.value = true;
  clear();
  faceStatus.value = "正在识别当前模型正面…";
  await new Promise((r) => requestAnimationFrame(r));
  try {
    calibration = await calibrate(viewer!, false);
    calibrated.value = true;
    faceStatus.value = "已将当前模型视角设为正面基准";
    message.value = "正面基准已更新，可重新自动匹配。";
  } catch (e) {
    fail(e);
    faceStatus.value = "基准识别失败，请放大并调整到正面";
  } finally {
    busy.value = false;
  }
}
async function refinementInitial(target: FaceResult) {
  const camera = viewer!.pose().camera;
  if (!calibration) {
    calibration = await calibrate(viewer!, true);
    calibrated.value = true;
  }
  return matchedPose(calibration, target, camera);
}
function applyRefinement(result: FitResult) {
  const before = snapshot();
  try {
    viewer!.restore(result.pose);
    viewer!.applyFrame(result.frame);
    syncPose();
    refinementRecord.value = {
      modelFingerprint: result.calibrationId,
      mode: result.mode,
      focal: result.frame.focal,
      pointCount: result.count,
      rms: result.rms,
      normalizedRms: result.normalizedRms,
      pose: viewer!.pose(),
    };
    remember(before);
    message.value = `已应用 ${result.frame.focal} mm 精细候选，可撤销；投影误差不代表真实姿态精度。`;
  } catch (e) {
    restoreSnapshot(before).catch(fail);
    fail(e);
  }
}
function photoAspect() {
  if (!photoImage.value) return;
  const image = photoImage.value;
  const scale = 2048 / Math.max(image.naturalWidth, image.naturalHeight);
  width.value = Math.max(128, Math.round(image.naturalWidth * scale));
  height.value = Math.max(128, Math.round(image.naturalHeight * scale));
}
function reset() {
  adjust(() => {
    viewer!.setRotation(0, 0, 0);
    Object.assign(angles, { pitch: 0, yaw: 0, roll: 0 });
    viewer!.resetCamera();
  });
}
function preset(yaw: number) {
  adjust(() => {
    viewer!.setRotation(0, yaw, 0);
    Object.assign(angles, { pitch: 0, yaw, roll: 0 });
  });
}
function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
async function capture() {
  if (!ready.value) return;
  busy.value = true;
  clear();
  try {
    const w = Number(width.value),
      h = Number(height.value);
    const frame = viewer!.frame();
    const region = crop.value && pixelCrop(crop.value, w, h);
    const blob = await viewer!.capture(w, h, transparent.value, {
      crop: region,
    });
    const outputW = region?.width ?? w,
      outputH = region?.height ?? h;
    const stem = fileStem(frame, outputW, outputH, Date.now());
    save(blob, stem + ".png");
    if (sidecar.value) save(metadata(frame, w, h, region), stem + ".json");
    message.value = `已导出 ${outputW} × ${outputH} PNG`;
  } catch (e) {
    fail(e);
  } finally {
    busy.value = false;
  }
}
function savePose() {
  if (viewer)
    save(
      new Blob([JSON.stringify(viewer.pose(), null, 2)], {
        type: "application/json",
      }),
      "rina-pose.json",
    );
}
async function restorePose(e: Event) {
  const input = e.target as HTMLInputElement;
  try {
    const f = input.files?.[0];
    if (!f) return;
    clear();
    const before = snapshot();
    viewer!.restore(JSON.parse(await f.text()));
    syncPose();
    remember(before);
    message.value = "已恢复姿态（应用于当前模型）";
  } catch (e) {
    fail(e);
  } finally {
    input.value = "";
  }
}
watch(
  angles,
  () => {
    if (!syncingAngles)
      viewer?.setRotation(
        Number(angles.pitch) || 0,
        Number(angles.yaw) || 0,
        Number(angles.roll) || 0,
      );
  },
  { flush: "sync" },
);
watch([background, exposure, grid, axes], () =>
  viewer?.setAppearance(
    background.value,
    exposure.value,
    grid.value,
    axes.value,
  ),
);
watch(
  busy,
  (value) => {
    if (viewer) viewer.controls.enabled = !value;
  },
  { flush: "sync" },
);
watch(
  [outputAspect, () => area.width, () => area.height],
  () => {
    viewer?.setAspect(outputAspect.value);
    syncCamera();
  },
  { flush: "post" },
);
watch(
  [
    focal,
    linkComposition,
    background,
    exposure,
    grid,
    axes,
    transparent,
    width,
    height,
    opacity,
    showPoints,
  ],
  () => {
    writeSettings({
      focal: focal.value,
      linkComposition: linkComposition.value,
      background: background.value,
      exposure: exposure.value,
      grid: grid.value,
      axes: axes.value,
      transparent: transparent.value,
      width: width.value,
      height: height.value,
      opacity: opacity.value,
      showPoints: showPoints.value,
    });
  },
  { flush: "sync" },
);
onMounted(async () => {
  try {
    viewer = new Viewer(host.value!);
    viewer.setAspect(outputAspect.value);
    viewer.controls.addEventListener("change", syncCamera);
    viewer.onDistanceLimit = () => {
      syncCamera();
      message.value = "已达到模型附近的相机距离限制";
    };
    viewer.controls.addEventListener("start", () => {
      if (ready.value) interactionStart = snapshot();
    });
    viewer.controls.addEventListener("end", () => {
      const before = interactionStart;
      interactionStart = undefined;
      if (before) requestAnimationFrame(() => remember(before));
    });
    viewer.setFocal(focal.value);
    viewer.setAppearance(
      background.value,
      exposure.value,
      grid.value,
      axes.value,
    );
    syncCamera();
    await loadDefaultModel();
  } catch (e) {
    fail(e);
  }
});
onMounted(() => {
  areaObserver = new ResizeObserver(([e]) => {
    area.width = e.contentRect.width;
    area.height = e.contentRect.height;
  });
  areaObserver.observe(viewportArea.value!);
});
onBeforeUnmount(() => {
  releasePreviews();
  if (renderPhoto.value) URL.revokeObjectURL(renderPhoto.value);
  areaObserver?.disconnect();
  viewer?.dispose();
  closeDetector();
  if (photoUrl.value) URL.revokeObjectURL(photoUrl.value);
});
</script>

<template>
  <div class="app-shell">
    <header>
      <div class="brand">
        <span class="logo">R</span>
        <div>
          <strong>RINA <span>3D POSER</span></strong
          ><small>让每一个视角，都恰到好处。</small>
        </div>
        <span class="version">V0.5.1 · {{ desktop ? "桌面版" : "Web" }}</span>
      </div>
      <div class="header-actions">
        <button :disabled="!ready" @click="poseInput?.click()">载入姿态</button
        ><button :disabled="!ready" @click="savePose">保存姿态</button
        ><button class="primary" :disabled="!ready" @click="capture">
          {{ busy ? "正在导出…" : "导出 PNG ↗" }}
        </button>
      </div>
    </header>
    <main>
      <aside class="left-panel panel" :inert="busy">
        <div class="section-heading">
          <span>01</span>
          <h2>模型资源</h2>
        </div>
        <p class="muted">从模型开始，找到你需要的角度。</p>
        <button
          class="model-card"
          :class="{ selected: modelSource === 'low' && modelName }"
          :disabled="loading || busy"
          @click="loadDefaultModel"
        >
          <span class="model-icon">◇</span
          ><span
            ><b>Rina · 轻量模型</b
            ><small
              >{{ builtinModels.low.version }} · {{ builtinModels.low.size }} ·
              默认</small
            ></span
          ><i>↗</i>
        </button>
        <button
          class="model-card"
          :class="{ selected: modelSource === 'high' && modelName }"
          :disabled="loading || busy"
          @click="loadBuiltinModel('high')"
        >
          <span class="model-icon">◈</span
          ><span
            ><b>Rina · 高清模型</b
            ><small
              >{{ builtinModels.high.version }} ·
              {{ builtinModels.high.size }} · 按需</small
            ></span
          ><i>↗</i>
        </button>
        <button
          class="import-button"
          :disabled="loading || busy"
          @click="modelInput?.click()"
        >
          ＋ 导入其他 GLB
        </button>
        <div class="divider"></div>
        <div class="section-heading">
          <span>02</span>
          <h2>照片匹配</h2>
          <span class="local-badge">本地运行</span>
        </div>
        <div
          class="photo-dropzone"
          :class="{ 'drag-over': photoDragging }"
          role="group"
          aria-label="参考照片导入区域"
          :aria-disabled="!ready"
          @dragenter.prevent.stop="photoDragEnter"
          @dragover.prevent.stop="photoDragOver"
          @dragleave.prevent.stop="photoDragLeave"
          @drop.prevent.stop="dropPhoto"
        >
          <button
            class="import-button"
            :disabled="!ready"
            @click="photoInput?.click()"
          >
            {{ photoDragging ? "松开以导入图片" : "＋ 导入参考照片" }}
            <small>或将 PNG / JPG / WebP 拖到这里</small>
          </button>
          <div
            v-if="photoUrl"
            class="photo-preview"
            :style="{
              '--photo-aspect': photoImage
                ? photoImage.naturalWidth / photoImage.naturalHeight
                : 1,
            }"
          >
            <img :src="photoUrl" alt="目标参考照片" draggable="false" /><svg
              v-if="face && showPoints"
              viewBox="0 0 1 1"
              preserveAspectRatio="none"
            >
              <circle
                v-for="(p, i) in face.points"
                :key="i"
                :cx="p.x"
                :cy="p.y"
                r="0.0025"
              />
            </svg>
          </div>
          <div v-if="photoUrl" class="photo-filename">{{ photoName }}</div>
        </div>
        <p class="face-status" role="status" data-testid="face-status">
          {{ faceStatus }}
        </p>
        <button
          class="primary match-button"
          :disabled="!ready || !photoImage"
          @click="match"
        >
          {{ busy ? "正在处理…" : "自动匹配朝向" }}
        </button>
        <button class="baseline-button" :disabled="!ready" @click="setBaseline">
          {{
            calibrated ? "✓ 已有正面基准 · 重新设置" : "将当前视角设为正面基准"
          }}
        </button>
        <FaceRefinement
          v-if="viewer && modelName"
          :key="viewer.modelFingerprint"
          :viewer="viewer"
          :photo="photoImage"
          :aspect="outputAspect"
          :disabled="!ready"
          :initial="refinementInitial"
          @lock="busy = $event"
          @apply="applyRefinement"
          @aspect="photoAspect"
        />
        <div v-if="photoUrl" class="photo-options">
          <label><input v-model="showPoints" type="checkbox" />显示关键点</label
          ><label><input v-model="overlay" type="checkbox" />叠加对照</label
          ><template v-if="overlay"
            ><input
              v-model.number="opacity"
              aria-label="照片叠加透明度"
              type="range"
              min="0"
              max="1"
              step="0.05"
            /><button @click="photoAspect">画布采用照片比例</button></template
          >
        </div>
        <p class="tiny muted">
          匹配头部相对朝向；构图、焦距和脸型差异需人工微调。照片不会上传。
        </p>
        <div class="divider"></div>
        <div class="section-heading">
          <span>03</span>
          <h2>标准视角</h2>
        </div>
        <div class="preset-grid">
          <button :disabled="!ready" @click="preset(0)">正面</button
          ><button :disabled="!ready" @click="preset(180)">背面</button
          ><button :disabled="!ready" @click="preset(45)">左前 45°</button
          ><button :disabled="!ready" @click="preset(-45)">右前 45°</button
          ><button :disabled="!ready" @click="preset(90)">左侧</button
          ><button :disabled="!ready" @click="preset(-90)">右侧</button>
        </div>
        <details class="help">
          <summary class="eyebrow">操作提示</summary>
          <p>
            左键拖动 · 自由环绕<br />右键拖动 · 平移画面<br />滚轮 · 拉近 / 拉远
          </p>
          <p>在侧倾滑块中调整 Z 轴，或拖动视口边缘进行自由倾斜。</p>
          <small>模型整体旋转；不改变骨骼或表情。</small>
        </details>
      </aside>
      <section class="workspace">
        <div class="workspace-toolbar">
          <div>
            <span class="status-dot"></span> 实时视口
            <span class="muted">/ PERSPECTIVE</span>
          </div>
          <button :disabled="!ready" @click="reset">重置视角 ⟲</button>
        </div>
        <div ref="viewportArea" class="viewport-area">
          <div class="stage" :style="stageStyle">
            <div ref="host" class="render-host" data-testid="viewport"></div>
            <button
              v-if="picking"
              class="pick-layer"
              aria-label="在模型上选取锚点"
              @click="selectPoint"
            ></button>
            <button
              v-else-if="choosingCrop"
              class="pick-layer"
              aria-label="在视口中选取裁切范围"
              @click="selectCrop"
            ></button>
            <div
              v-if="crop"
              class="crop-frame"
              :style="{
                left: crop.x * 100 + '%',
                top: crop.y * 100 + '%',
                width: crop.width * 100 + '%',
                height: crop.height * 100 + '%',
              }"
            ></div>
            <img
              v-if="photoUrl && overlay"
              :src="photoUrl"
              class="photo-overlay"
              :style="{ opacity }"
              alt="照片叠加对照"
            />
            <div class="stage-label">
              RINA STUDIO <span>· {{ width }} × {{ height }}</span>
            </div>
            <div v-if="loading" class="loading">
              <span class="spinner"></span><b>正在加载模型</b
              ><small>{{
                progress ? progress + "%" : "解析几何与贴图…"
              }}</small>
            </div>
          </div>
          <div v-if="compareMode" class="reference-panel">
            <div class="reference-toolbar">
              <strong>{{
                compareMode === "focals" ? "焦段对比" : "参考照片与当前渲染"
              }}</strong>
              <button :disabled="busy" @click="compareMode = undefined">
                返回实时视口
              </button>
            </div>
            <div
              v-if="compareMode === 'focals'"
              class="reference-grid focal-comparison"
            >
              <article v-for="item in previews" :key="item.frame.focal">
                <img :src="item.url" :alt="item.frame.focal + ' mm 渲染'" />
                <p>
                  {{ item.frame.focal }} mm ·
                  {{ frameDistance(item.frame).toFixed(2) }} 场景单位 ·
                  {{ item.anchored ? "面部锚点" : "观察中心" }}
                </p>
                <div class="size-presets">
                  <button :disabled="busy" @click="usePreview(item)">
                    应用视角
                  </button>
                  <button
                    v-if="comparisonBase?.source !== 'high'"
                    :disabled="busy"
                    @click="usePreview(item, true)"
                  >
                    使用高清模型
                  </button>
                </div>
              </article>
            </div>
            <div v-else class="reference-grid photo-comparison">
              <article>
                <div
                  class="reference-image"
                  :style="{ aspectRatio: compared.aspect }"
                >
                  <img
                    v-if="showComparePhoto"
                    :src="photoUrl"
                    alt="参考照片"
                    :style="{
                      opacity: comparisonOpacity,
                      transform: 'scale(' + zoomPhoto + ')',
                      transformOrigin: zoomOrigin,
                    }"
                  />
                  <button
                    class="pick-layer"
                    aria-label="选取参考照片放大中心"
                    @click="selectPhotoCenter"
                  ></button>
                  <svg
                    v-if="
                      showComparePhoto &&
                      zoomPhoto === 1 &&
                      showPoints &&
                      face &&
                      photoImage
                    "
                    class="comparison-vectors"
                    viewBox="0 0 1000 1000"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                  >
                    <circle
                      v-for="(point, i) in face.points"
                      :key="i"
                      :cx="
                        1000 *
                        containCoordinates(
                          point,
                          photoImage.naturalWidth / photoImage.naturalHeight,
                          compared.aspect,
                        ).x
                      "
                      :cy="
                        1000 *
                        containCoordinates(
                          point,
                          photoImage.naturalWidth / photoImage.naturalHeight,
                          compared.aspect,
                        ).y
                      "
                      r="2"
                    />
                    <circle
                      v-if="centerMarker"
                      class="center-marker"
                      :cx="centerMarker.x * 1000"
                      :cy="centerMarker.y * 1000"
                      r="7"
                    />
                  </svg>
                </div>
                <label
                  >照片局部放大
                  <input
                    v-model.number="zoomPhoto"
                    aria-label="照片局部放大"
                    type="range"
                    min="1"
                    max="4"
                    step="0.1"
                  />
                </label>
                <label
                  >照片透明度
                  <input
                    v-model.number="comparisonOpacity"
                    aria-label="对照照片透明度"
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                  />
                </label>
                <label class="checkbox-row"
                  ><input
                    v-model="showComparePhoto"
                    type="checkbox"
                  />显示参考照片</label
                >
                <label class="checkbox-row"
                  ><input v-model="linkedZoom" type="checkbox" />联动放大</label
                >
                <label class="checkbox-row"
                  ><input
                    v-model="showPoints"
                    type="checkbox"
                  />显示对照关键点</label
                >
              </article>
              <article>
                <div
                  class="reference-image"
                  :style="{ aspectRatio: compared.aspect }"
                >
                  <img
                    :src="renderPhoto"
                    alt="当前渲染"
                    :style="{
                      transform: 'scale(' + (linkedZoom ? zoomPhoto : 1) + ')',
                      transformOrigin: zoomOrigin,
                    }"
                  />
                  <svg
                    v-if="diagnostic && (!linkedZoom || zoomPhoto === 1)"
                    class="comparison-vectors"
                    viewBox="0 0 1000 1000"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                  >
                    <g v-for="(line, i) in diagnostic.vectors" :key="i">
                      <line
                        :x1="line.x1 * 1000"
                        :y1="line.y1 * 1000"
                        :x2="line.x2 * 1000"
                        :y2="line.y2 * 1000"
                      />
                      <circle :cx="line.x2 * 1000" :cy="line.y2 * 1000" r="4" />
                    </g>
                  </svg>
                </div>
                <label class="checkbox-row"
                  ><input
                    v-model="showErrors"
                    type="checkbox"
                    :disabled="busy"
                    @change="showErrors && showPhotoCompare()"
                  />关键点误差</label
                >
                <label v-if="showErrors" class="checkbox-row"
                  ><input
                    v-model="alignErrors"
                    type="checkbox"
                  />相似变换诊断</label
                >
                <p v-if="diagnostic" class="tiny muted">
                  {{ alignErrors ? "对齐后" : "原始投影" }} RMS
                  {{ (diagnostic.rms * 100).toFixed(1) }}%（相对目标眼角间距）·
                  {{ (diagnostic.relativeHeight * compared.height).toFixed(1) }}
                  像素
                </p>
                <p v-else-if="showErrors && !busy" class="tiny muted">
                  当前画面无法可靠计算误差
                </p>
              </article>
            </div>
          </div>
        </div>
        <div class="workspace-footer">
          <span class="filename"
            >{{ modelName || "尚未载入"
            }}<span v-if="triangles">
              · {{ Math.round(triangles).toLocaleString() }} 面</span
            ></span
          ><span
            >Y {{ Number(angles.yaw).toFixed(1) }}° · X
            {{ Number(angles.pitch).toFixed(1) }}° · Z
            {{ Number(angles.roll).toFixed(1) }}°</span
          >
        </div>
        <div class="notice" :class="{ error }" role="status">
          {{ error || message || "调整姿态，准备导出。" }}
        </div>
        <div v-if="job" class="reference-toolbar" aria-live="polite">
          <span>{{ job }}</span>
          <button :disabled="cancelled" @click="cancelled = true">取消</button>
        </div>
      </section>
      <aside class="right-panel panel" :inert="busy">
        <div class="section-heading">
          <span>03</span>
          <h2>姿态调整</h2>
          <button class="text-button" :disabled="!ready" @click="preset(0)">
            归零
          </button>
        </div>
        <p class="muted">旋转模型 · Y → X → Z</p>
        <div v-for="f in fields" :key="f.key" class="angle-control">
          <div class="field-label">
            <label :for="f.key"
              >{{ f.label }}
              <span class="axis" :class="f.key">{{ f.axis }}</span></label
            >
            <div class="angle-actions">
              <button
                class="axis-reset"
                :aria-label="f.axis + '轴归零'"
                :disabled="!ready"
                @click="
                  adjust(() => {
                    angles[f.key] = 0;
                  })
                "
              >
                归零
              </button>
              <div class="number-unit">
                <input
                  :id="f.key"
                  v-model.number="angles[f.key]"
                  @focus="interactionStart = snapshot()"
                  @blur="endFocal"
                  :aria-label="f.label"
                  :disabled="!ready"
                  type="number"
                  :min="f.min"
                  :max="f.max"
                  step="1"
                />°
              </div>
            </div>
          </div>
          <input
            v-model.number="angles[f.key]"
            @pointerdown="interactionStart = snapshot()"
            @change="endFocal"
            @pointercancel="endFocal"
            :aria-label="f.label + '滑块'"
            :disabled="!ready"
            type="range"
            :min="f.min"
            :max="f.max"
            step="0.5"
          />
          <div class="range-labels">
            <span>−180°</span><span>0°</span><span>180°</span>
          </div>
        </div>
        <div class="divider"></div>
        <h2>相机与场景</h2>
        <div class="field-label">
          <label for="focal">焦距 <small>Three.js 35 mm 参考</small></label>
          <div class="number-unit">
            <input
              id="focal"
              :disabled="busy"
              :value="focal"
              @change="
                setFocal(Number(($event.target as HTMLInputElement).value))
              "
              type="number"
              min="15"
              max="200"
            />mm
          </div>
        </div>
        <input
          :value="focal"
          @pointerdown="beginFocal"
          @input="setFocal(Number(($event.target as HTMLInputElement).value))"
          @change="endFocal"
          @pointercancel="endFocal"
          aria-label="焦距滑块"
          :disabled="busy"
          type="range"
          min="15"
          max="200"
        />
        <div class="focal-presets" role="group" aria-label="经典焦段">
          <button
            v-for="mm in focalPresets"
            :key="mm"
            :aria-label="mm + 'mm'"
            :disabled="busy"
            :aria-pressed="Math.abs(focal - mm) < 0.05"
            @click="setFocal(mm)"
          >
            {{ mm }}<small>mm</small>
          </button>
        </div>
        <label
          class="checkbox-row"
          title="调整焦距时移动相机，保持参考平面占比"
        >
          <input v-model="linkComposition" type="checkbox" />保持构图
        </label>
        <div class="field-label">
          <label for="camera-distance"
            >观察中心距离 <small>场景单位</small></label
          >
          <input
            id="camera-distance"
            class="compact"
            type="number"
            min="0.05"
            max="200"
            step="0.01"
            :value="distance.toFixed(2)"
            :disabled="!ready"
            @change="
              changeDistance(Number(($event.target as HTMLInputElement).value))
            "
          />
        </div>
        <input
          type="range"
          aria-label="相机距离滑块"
          :disabled="!ready"
          min="-2.995732"
          max="5.298317"
          step="0.005"
          :value="Math.log(distance)"
          @pointerdown="interactionStart = snapshot()"
          @input="
            changeDistance(
              Math.exp(Number(($event.target as HTMLInputElement).value)),
            )
          "
          @change="endFocal"
          @pointercancel="endFocal"
        />
        <div class="size-presets">
          <button :disabled="!ready" @click="changeDistance(defaultDistance)">
            恢复默认距离
          </button>
          <button
            :disabled="!ready"
            @click="
              choosingCrop = false;
              picking = picking ? undefined : [];
              message = picking ? '请在模型上点选面部中心' : '';
            "
          >
            {{ picking ? "取消选点" : "选取面部锚点" }}
          </button>
        </div>
        <label v-if="anchor" class="checkbox-row"
          ><input v-model="useAnchor" type="checkbox" />使用面部锚点</label
        >
        <p class="tiny muted">
          水平 {{ fov.horizontal.toFixed(1) }}° · 垂直
          {{ fov.vertical.toFixed(1) }}°
        </p>
        <div class="size-presets">
          <button :disabled="!ready" @click="slots.A = snapshot()">
            保存 A
          </button>
          <button :disabled="!ready" @click="slots.B = snapshot()">
            保存 B
          </button>
          <button
            :disabled="!ready || !slots.A"
            @click="slots.A && applySnapshot(slots.A)"
          >
            恢复 A
          </button>
          <button
            :disabled="!ready || !slots.B"
            @click="slots.B && applySnapshot(slots.B)"
          >
            恢复 B
          </button>
        </div>
        <button
          class="undo-adjustment"
          :disabled="!ready || !historyCount"
          @click="applySnapshot(history[history.length - 1], true)"
        >
          撤销上次调整
        </button>
        <div class="roll-buttons">
          <span>相机侧倾</span
          ><button
            :disabled="!ready"
            @click="adjust(() => viewer?.rollCamera(-5))"
          >
            ↶ −5°</button
          ><button
            :disabled="!ready"
            @click="adjust(() => viewer?.rollCamera(5))"
          >
            ↷ +5°
          </button>
        </div>
        <div class="field-label">
          <label for="exposure">曝光</label
          ><input
            id="exposure"
            v-model.number="exposure"
            class="compact"
            type="number"
            min="0.1"
            max="3"
            step="0.1"
          />
        </div>
        <input
          v-model.number="exposure"
          aria-label="曝光滑块"
          type="range"
          min="0.1"
          max="3"
          step="0.05"
        />
        <div class="field-label">
          <label for="background">背景颜色</label
          ><input id="background" v-model="background" type="color" />
        </div>
        <div class="checks">
          <label><input v-model="grid" type="checkbox" />辅助网格</label
          ><label><input v-model="axes" type="checkbox" />坐标轴</label>
        </div>
        <div class="divider"></div>
        <div class="section-heading">
          <span>04</span>
          <h2>高清输出</h2>
        </div>
        <div class="resolution">
          <input
            v-model.number="width"
            aria-label="截图宽度"
            type="number"
            min="128"
            max="8192"
          /><span>×</span
          ><input
            v-model.number="height"
            aria-label="截图高度"
            type="number"
            min="128"
            max="8192"
          />
        </div>
        <div class="size-presets">
          <button
            @click="
              width = 1536;
              height = 2048;
            "
          >
            3:4</button
          ><button
            @click="
              width = 2048;
              height = 2048;
            "
          >
            1:1</button
          ><button
            @click="
              width = 3840;
              height = 2160;
            "
          >
            4K
          </button>
        </div>
        <label class="checkbox-row"
          ><input v-model="transparent" type="checkbox" />透明背景 PNG</label
        >
        <div class="size-presets">
          <button
            :aria-pressed="!crop"
            @click="
              crop = undefined;
              cropMode = undefined;
              choosingCrop = false;
            "
          >
            整图
          </button>
          <button
            :aria-pressed="cropMode === 'head'"
            :disabled="!ready"
            @click="choosePreset(true)"
          >
            完整头部与发型
          </button>
          <button
            :aria-pressed="cropMode === 'face'"
            :disabled="!ready"
            @click="choosePreset(false)"
          >
            面部特写
          </button>
          <button
            :aria-pressed="choosingCrop"
            :disabled="!ready"
            @click="toggleCrop"
          >
            {{ choosingCrop ? "取消框选" : "手动框选" }}
          </button>
        </div>
        <label class="checkbox-row"
          ><input v-model="sidecar" type="checkbox" />同时保存 JSON 参数</label
        >
        <p class="tiny muted">导出不含界面、网格与坐标轴。</p>
        <div class="divider"></div>
        <h2>对照与批量输出</h2>
        <p v-if="!desktop" class="tiny muted">
          批量结果打包为一个 ZIP 下载，包含所选 PNG、JSON
          和联系表。照片及计算留在本机。
        </p>
        <button :disabled="!ready || !photoUrl" @click="showPhotoCompare">
          并排对照照片
        </button>
        <div class="checks focal-options">
          <label v-for="mm in focalPresets" :key="mm">
            <input v-model="selectedFocals" type="checkbox" :value="mm" />{{
              mm
            }}
            mm
          </label>
        </div>
        <label class="checkbox-row"
          ><input v-model="sheet" type="checkbox" />生成焦段联系表</label
        >
        <div class="size-presets">
          <button
            :disabled="!ready || selectedFocals.length < 2"
            @click="generatePreviews"
          >
            生成焦段预览
          </button>
          <button
            :disabled="!ready || selectedFocals.length < 2"
            @click="batchExport"
          >
            批量导出
          </button>
        </div>
      </aside>
    </main>
    <input
      ref="modelInput"
      hidden
      type="file"
      accept=".glb"
      @change="importModel"
    /><input
      ref="poseInput"
      aria-label="载入姿态文件"
      hidden
      type="file"
      accept=".json"
      @change="restorePose"
    /><input
      ref="photoInput"
      hidden
      type="file"
      accept="image/png,image/jpeg,image/webp"
      @change="importPhoto"
    />
  </div>
</template>
