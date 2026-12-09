<script setup lang="ts">
import {
  ref,
  reactive,
  watch,
  onMounted,
  onBeforeUnmount,
  computed,
} from "vue";
import { Euler, MathUtils } from "three";
import { Viewer } from "./viewer";
import { builtinModels, type BuiltinModel } from "./models";
import { readSettings, writeSettings } from "./settings";
const settings = readSettings();
const focalPresets = [24, 35, 50, 85, 135];
import {
  detectFace,
  calibrate,
  matchedPose,
  closeDetector,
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
const focal = ref(settings.focal),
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
const stageStyle = computed(() => {
  const aspect =
    Number(width.value) > 0 && Number(height.value) > 0
      ? Number(width.value) / Number(height.value)
      : 0.75;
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
let calibration: Calibration | undefined;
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
async function load(url: string, name: string) {
  if (loading.value || busy.value) return;
  loading.value = true;
  progress.value = 0;
  clear();
  try {
    await viewer!.load(url, name, (p) => (progress.value = p));
    modelName.value = name;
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
function builtin(kind: BuiltinModel) {
  const root = location.protocol === "rina:" ? "rina://models/" : "/models/";
  const name = builtinModels[kind].file;
  return load(root + name, name);
}
async function importModel(e: Event) {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  if (!f) return;
  const url = URL.createObjectURL(f);
  try {
    await load(url, f.name);
  } finally {
    URL.revokeObjectURL(url);
    input.value = "";
  }
}
function syncCamera() {
  if (viewer) focal.value = Number(viewer.camera.getFocalLength().toFixed(1));
}
function setFocal(value: number) {
  focal.value = Math.min(200, Math.max(15, Number(value) || 61));
  viewer?.setFocal(focal.value);
}
function syncPose() {
  const a = new Euler().setFromQuaternion(viewer!.pivot.quaternion, "YXZ");
  const deg = (n: number) => Number(MathUtils.radToDeg(n).toFixed(1));
  Object.assign(angles, { pitch: deg(a.x), yaw: deg(a.y), roll: deg(a.z) });
  syncCamera();
}
async function importPhoto(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  clear();
  face.value = undefined;
  faceStatus.value = "正在读取照片…";
  try {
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
    faceStatus.value = "照片已载入，点击自动匹配。";
  } catch (e) {
    fail(e);
    faceStatus.value = "图片读取失败";
  } finally {
    input.value = "";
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
    const currentCamera = viewer!.pose().camera;
    const target = await detectFace(photoImage.value);
    face.value = target;
    faceStatus.value = "已检测 478 个关键点，正在匹配…";
    if (!calibration) {
      calibration = await calibrate(viewer!, true);
      calibrated.value = true;
    }
    viewer!.restore(matchedPose(calibration, target, currentCamera));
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
function photoAspect() {
  if (!photoImage.value) return;
  const image = photoImage.value;
  const scale = 2048 / Math.max(image.naturalWidth, image.naturalHeight);
  width.value = Math.max(128, Math.round(image.naturalWidth * scale));
  height.value = Math.max(128, Math.round(image.naturalHeight * scale));
}
function reset() {
  Object.assign(angles, { pitch: 0, yaw: 0, roll: 0 });
  viewer?.resetCamera();
  syncCamera();
}
function preset(yaw: number) {
  Object.assign(angles, { pitch: 0, yaw, roll: 0 });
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
    const blob = await viewer!.capture(
      Number(width.value),
      Number(height.value),
      transparent.value,
    );
    save(blob, `Rina_${Date.now()}_${width.value}x${height.value}.png`);
    message.value = `已导出 ${width.value} × ${height.value} PNG`;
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
    viewer!.restore(JSON.parse(await f.text()));
    const a = new Euler().setFromQuaternion(viewer!.pivot.quaternion, "YXZ");
    Object.assign(angles, {
      pitch: MathUtils.radToDeg(a.x),
      yaw: MathUtils.radToDeg(a.y),
      roll: MathUtils.radToDeg(a.z),
    });
    syncCamera();
    message.value = "已恢复姿态（应用于当前模型）";
  } catch (e) {
    fail(e);
  } finally {
    input.value = "";
  }
}
watch(angles, () =>
  viewer?.setRotation(
    Number(angles.pitch) || 0,
    Number(angles.yaw) || 0,
    Number(angles.roll) || 0,
  ),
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
  [
    focal,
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
    viewer.setFocal(focal.value);
    viewer.setAppearance(
      background.value,
      exposure.value,
      grid.value,
      axes.value,
    );
    syncCamera();
    await builtin("low");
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
watch(busy, (v) => {
  if (viewer) viewer.controls.enabled = !v;
});
onBeforeUnmount(() => {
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
        <span class="version">V0.2.2</span>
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
      <aside class="left-panel panel">
        <div class="section-heading">
          <span>01</span>
          <h2>模型资源</h2>
        </div>
        <p class="muted">从模型开始，找到你需要的角度。</p>
        <button
          class="model-card"
          :class="{ selected: modelName === builtinModels.low.file }"
          :disabled="loading || busy"
          @click="builtin('low')"
        >
          <span class="model-icon">◇</span
          ><span
            ><b>Rina · 轻量模型</b
            ><small
              >{{ builtinModels.low.version }} · {{ builtinModels.low.size }} ·
              快速预览</small
            ></span
          ><i>↗</i>
        </button>
        <button
          class="model-card"
          :class="{ selected: modelName === builtinModels.high.file }"
          :disabled="loading || busy"
          @click="builtin('high')"
        >
          <span class="model-icon">◈</span
          ><span
            ><b>Rina · 高清模型</b
            ><small
              >{{ builtinModels.high.version }} ·
              {{ builtinModels.high.size }} · 细节输出</small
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
        <button
          class="import-button"
          :disabled="!ready"
          @click="photoInput?.click()"
        >
          ＋ 导入参考照片
        </button>
        <div v-if="photoUrl" class="photo-preview">
          <img :src="photoUrl" alt="目标参考照片" /><svg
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
          ><button :disabled="!ready" @click="preset(45)">左前 45°</button
          ><button :disabled="!ready" @click="preset(-45)">右前 45°</button
          ><button :disabled="!ready" @click="preset(90)">左侧</button
          ><button :disabled="!ready" @click="preset(-90)">右侧</button
          ><button :disabled="!ready" @click="preset(180)">背面</button>
        </div>
        <div class="help">
          <span class="eyebrow">操作提示</span>
          <p>
            左键拖动 · 自由环绕<br />右键拖动 · 平移画面<br />滚轮 · 拉近 / 拉远
          </p>
          <p>在侧倾滑块中调整 Z 轴，或拖动视口边缘进行自由倾斜。</p>
          <small>模型整体旋转；不改变骨骼或表情。</small>
        </div>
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
      </section>
      <aside class="right-panel panel">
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
                @click="angles[f.key] = 0"
              >
                归零
              </button>
              <div class="number-unit">
                <input
                  :id="f.key"
                  v-model.number="angles[f.key]"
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
          <label for="focal">焦距 <small>35 mm 画幅</small></label>
          <div class="number-unit">
            <input
              id="focal"
              :disabled="busy"
              v-model.number="focal"
              @change="setFocal(focal)"
              type="number"
              min="15"
              max="200"
            />mm
          </div>
        </div>
        <input
          v-model.number="focal"
          @input="setFocal(focal)"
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
        <div class="roll-buttons">
          <span>相机侧倾</span
          ><button :disabled="!ready" @click="viewer?.rollCamera(-5)">
            ↶ −5°</button
          ><button :disabled="!ready" @click="viewer?.rollCamera(5)">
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
        <p class="tiny muted">导出不含界面、网格与坐标轴。</p>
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
