<script setup lang="ts">
import { ref, computed, nextTick, onBeforeUnmount, watch } from "vue";
import { Box3, Quaternion, Vector3 } from "three";
import type { Viewer, CameraFrame, Pose } from "./viewer";
import { detectFace, imageFromBlob, type FaceResult } from "./face";
import {
  emptyCalibration,
  landmarkDefinitions,
  parseCalibration,
  readCalibration,
  saveCalibration,
  validatePoints,
  type FaceCalibration,
} from "./calibration";
import { fitPose, type FitResult, type TargetPoint } from "./pose-fit";
const props = defineProps<{
  viewer: Viewer;
  photo?: HTMLImageElement;
  aspect: number;
  disabled: boolean;
  initial: (face: FaceResult) => Promise<Pose>;
}>();
const emit = defineEmits<{ lock: [boolean]; apply: [FitResult]; aspect: [] }>();
const dialog = ref<HTMLDialogElement>(),
  fileInput = ref<HTMLInputElement>();
const opened = ref(false),
  tab = ref<"calibration" | "fit">("calibration"),
  working = ref(false),
  error = ref(""),
  status = ref("");
const document = ref<FaceCalibration>(),
  selected = ref(0),
  calImage = ref(""),
  saved = ref("");
const calFrame = ref<CameraFrame>();
let closing = false;
let controller: AbortController | undefined;
const pointHistory: FaceCalibration["points"][] = [];
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const mode = ref<"different" | "same">("different"),
  lensMode = ref<"fixed" | "candidates">("fixed"),
  focals = ref([35, 50, 85]),
  useInitial = ref(true);
const targets = ref<TargetPoint[]>([]),
  targetSelected = ref(0);
type Candidate = { result: FitResult; url: string };
const candidates = ref<Candidate[]>([]);
const focusIndex = ref<number>();
const showTargetPoints = ref(true);
const visibleCandidates = computed(() =>
  focusIndex.value === undefined
    ? candidates.value
    : [candidates.value[focusIndex.value]].filter(Boolean),
);
const dirty = computed(
  () => document.value && JSON.stringify(document.value.points) !== saved.value,
);
const calibrationIssue = computed(() => {
  try {
    if (!document.value) return "尚未载入标定";
    validatePoints(
      parseCalibration(document.value, props.viewer.modelFingerprint),
    );
    return "";
  } catch (e) {
    return (e as Error).message;
  }
});
const valid = computed(() => !calibrationIssue.value);
const photoAspect = computed(() =>
  props.photo
    ? props.photo.naturalWidth / props.photo.naturalHeight
    : props.aspect,
);
const aspectMatches = computed(
  () => Math.abs(props.aspect / photoAspect.value - 1) < 0.005,
);
const marked = computed(
  () => document.value?.points.filter((p) => p.position).length ?? 0,
);
const markers = computed(() => {
  if (!document.value || !calFrame.value || !props.viewer.model) return [];
  props.viewer.pivot.updateWorldMatrix(true, true);
  const camera = props.viewer.cameraFor(calFrame.value);
  return document.value.points.flatMap((p, i) => {
    if (!p.position) return [];
    const v = props.viewer
      .model!.localToWorld(new Vector3().fromArray(p.position))
      .project(camera);
    return v.z < 1 && v.z > -1 && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1
      ? [{ x: (v.x + 1) / 2, y: (1 - v.y) / 2, i }]
      : [];
  });
});
function fail(e: unknown) {
  error.value = e instanceof Error ? e.message : String(e);
}
function release() {
  candidates.value.forEach((c) => URL.revokeObjectURL(c.url));
  candidates.value = [];
  focusIndex.value = undefined;
}
watch(
  () => props.photo,
  () => {
    release();
    targets.value = [];
  },
);
watch(() => document.value?.points, release, { deep: true });
watch(
  () => props.aspect,
  () => {
    release();
    if (opened.value && !working.value) void task(renderCalibration);
  },
);
function finishClose() {
  dialog.value?.close();
  opened.value = false;
  closing = false;
  release();
  if (calImage.value) {
    URL.revokeObjectURL(calImage.value);
    calImage.value = "";
  }
  emit("lock", false);
}
function close() {
  if (working.value) {
    closing = true;
    controller?.abort();
    status.value = "正在取消，请稍候…";
  } else finishClose();
}
async function task(action: () => Promise<void>) {
  if (working.value) return;
  working.value = true;
  error.value = "";
  try {
    await action();
  } catch (e) {
    if ((e as Error)?.name === "AbortError")
      status.value = "已取消；实时姿态未改变";
    else {
      fail(e);
      status.value = "操作未完成，详情见提示；实时姿态未改变";
    }
  } finally {
    working.value = false;
    if (closing) finishClose();
  }
}
function previewSize(maxHeight: number) {
  let h = maxHeight,
    w = h * props.aspect;
  const down = Math.min(1, 1200 / Math.max(w, h));
  w *= down;
  h *= down;
  const up = Math.max(1, 128 / Math.min(w, h));
  return [Math.round(w * up), Math.round(h * up)] as const;
}
async function renderCalibration() {
  if (!calFrame.value) return;
  const [w, h] = previewSize(900);
  calFrame.value = { ...calFrame.value, aspect: w / h };
  const blob = await props.viewer.capture(w, h, false, {
    frame: clone(calFrame.value),
  });
  const url = URL.createObjectURL(blob);
  if (calImage.value) URL.revokeObjectURL(calImage.value);
  calImage.value = url;
}
async function open() {
  if (props.disabled) return;
  opened.value = true;
  emit("lock", true);
  await nextTick();
  dialog.value!.showModal();
  await task(async () => {
    if (!document.value) {
      try {
        document.value = await readCalibration(props.viewer.modelFingerprint);
      } catch (e) {
        fail(e);
      }
      document.value ??= emptyCalibration(
        props.viewer.modelFingerprint,
        props.viewer.modelName,
      );
      saved.value = JSON.stringify(document.value.points);
    }
    tab.value = valid.value ? "fit" : "calibration";
    calFrame.value = clone(props.viewer.frame());
    await renderCalibration();
    status.value = valid.value
      ? dirty.value
        ? "当前会话草稿可用于试算，尚未保存到本机"
        : "已载入当前模型的本地标定"
      : "先将模型调到正面，再依次标记五官。左右按人物自身定义。";
  });
}
function rememberPoints() {
  if (document.value) {
    pointHistory.push(clone(document.value.points));
    if (pointHistory.length > 30) pointHistory.shift();
  }
}
function undoPoint() {
  const points = pointHistory.pop();
  if (points && document.value) document.value.points = points;
}
function coordinates(event: MouseEvent) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  return [
    (event.clientX - rect.left) / rect.width,
    (event.clientY - rect.top) / rect.height,
  ] as const;
}
function selectPoint(event: MouseEvent) {
  if (working.value || !calFrame.value || !document.value) return;
  error.value = "";
  const [x, y] = coordinates(event),
    position = props.viewer.pick(x, y, clone(calFrame.value));
  if (!position) {
    error.value = "没有点中模型表面，请重新点击";
    return;
  }
  rememberPoints();
  document.value.points[selected.value].position = position;
  const next = document.value.points.findIndex(
    (p, i) => i > selected.value && !p.position,
  );
  if (next >= 0) selected.value = next;
  status.value = "三维点已记录；保存前请检查编号位置。";
}
async function autoMark() {
  await task(async () => {
    if (!document.value || !calFrame.value) return;
    controller = new AbortController();
    const [w, h] = previewSize(900);
    const frame = clone(calFrame.value),
      image = await imageFromBlob(
        await props.viewer.capture(w, h, false, { frame }),
      );
    const face = await detectFace(image);
    const nextPoints = clone(document.value.points);
    for (const [i, p] of nextPoints.entries()) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (controller.signal.aborted)
        throw new DOMException("已取消初标", "AbortError");
      status.value = `正在自动初标 ${i + 1}/${nextPoints.length}…`;
      const point = face.points[p.index];
      if (
        point &&
        point.x >= 0 &&
        point.x <= 1 &&
        point.y >= 0 &&
        point.y <= 1
      ) {
        const hit = props.viewer.pick(point.x, point.y, frame);
        if (hit) p.position = hit;
      }
    }
    if (controller.signal.aborted)
      throw new DOMException("已取消初标", "AbortError");
    rememberPoints();
    document.value.points = nextPoints;
    status.value = "自动初标完成，需逐点人工检查；可点选名称后在图中重选。";
  });
}
async function turn(yaw: number, pitch = 0, scale = 1) {
  await task(async () => {
    if (!calFrame.value) return;
    const f = clone(calFrame.value),
      target = new Vector3().fromArray(f.target),
      offset = new Vector3().fromArray(f.position).sub(target),
      up = new Vector3().fromArray(f.up);
    offset.applyAxisAngle(up, (yaw * Math.PI) / 180);
    const right = new Vector3().crossVectors(up, offset).normalize();
    const q = new Quaternion().setFromAxisAngle(right, (pitch * Math.PI) / 180);
    offset.applyQuaternion(q).multiplyScalar(scale);
    up.applyQuaternion(q);
    f.position = target.add(offset).toArray();
    f.up = up.toArray();
    calFrame.value = f;
    await renderCalibration();
  });
}
async function save() {
  await task(async () => {
    document.value = await saveCalibration(clone(document.value!));
    saved.value = JSON.stringify(document.value.points);
    status.value = "标定已保存到本机；同一模型下次打开可复用";
  });
}
function download(value: unknown, name: string) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }),
  );
  const a = window.document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
async function importFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  await task(async () => {
    if (file.size > 256000) throw Error("标定文件过大");
    const value = parseCalibration(
      JSON.parse(await file.text()),
      props.viewer.modelFingerprint,
    );
    rememberPoints();
    document.value = value;
    status.value = "已导入标定，请检查后保存到本机";
  });
  input.value = "";
}
async function detectTarget() {
  if (!props.photo) throw Error("请先导入单人参考照片");
  const detected = await detectFace(props.photo);
  targets.value = landmarkDefinitions.map((p) => ({
    id: p.id,
    x: detected.points[p.index].x,
    y: detected.points[p.index].y,
    enabled: true,
  }));
  return detected;
}
function correctTarget(event: MouseEvent) {
  if (working.value || !targets.value.length) return;
  const [x, y] = coordinates(event);
  targets.value[targetSelected.value] = {
    ...targets.value[targetSelected.value],
    x,
    y,
  };
  release();
  status.value = "照片点已修正，请重新生成候选";
}
async function generate() {
  await task(async () => {
    if (!document.value) throw Error("请先完成标定");
    validatePoints(document.value);
    if (!props.photo) throw Error("请先导入单人参考照片");
    if (!aspectMatches.value)
      throw Error("照片与画布比例不同，请先点击「采用照片画幅」");
    const values =
      lensMode.value === "fixed"
        ? [props.viewer.frame().focal]
        : [...focals.value].sort((a, b) => a - b);
    if (
      lensMode.value === "candidates" &&
      (values.length < 2 || values.length > 5)
    )
      throw Error("请选择 2～5 个候选焦段");
    controller = new AbortController();
    release();
    const detected = targets.value.length ? undefined : await detectTarget();
    const face =
      detected ??
      (useInitial.value ? await detectFace(props.photo) : undefined);
    const pose =
      useInitial.value && face
        ? await props.initial(face)
        : props.viewer.pose();
    const base = clone(props.viewer.frame());
    const points = document.value.points.map((p) =>
      p.position
        ? new Vector3()
            .fromArray(p.position)
            .applyMatrix4(props.viewer.model!.matrix)
            .toArray()
        : [0, 0, 0],
    );
    for (const mm of values) {
      if (controller.signal.aborted)
        throw new DOMException("已取消精细匹配", "AbortError");
      status.value = `正在生成 ${mm} mm 候选…`;
      const frame = {
        ...base,
        focal: mm,
        fov: props.viewer.cameraFor({ ...base, focal: mm }).fov,
      };
      const result = await fitPose(
        {
          calibration: clone(document.value),
          points,
          targets: clone(targets.value),
          pose: clone(pose),
          frame,
          mode: mode.value,
        },
        controller.signal,
      );
      props.viewer.pivot.updateWorldMatrix(true, true);
      const bounds = new Box3().setFromObject(props.viewer.model!);
      if (bounds.containsPoint(new Vector3().fromArray(result.frame.position)))
        throw Error("候选机位可能进入模型，请调整参考或初始视角");
      const original = props.viewer.pivot.quaternion.clone();
      let blob: Blob;
      try {
        props.viewer.pivot.quaternion.fromArray(result.pose.rotation);
        props.viewer.invalidate();
        const [w, h] = previewSize(720);
        blob = await props.viewer.capture(w, h, false, { frame: result.frame });
      } finally {
        props.viewer.pivot.quaternion.copy(original);
        props.viewer.invalidate();
      }
      if (controller.signal.aborted)
        throw new DOMException("已取消精细匹配", "AbortError");
      candidates.value.push({ result, url: URL.createObjectURL(blob) });
    }
    status.value = "候选已生成；请比较照片与模型，确认后再应用。";
  });
  if (controller?.signal.aborted) release();
}
function apply(candidate: Candidate) {
  emit("apply", clone(candidate.result));
  finishClose();
}
function exportResult(candidate: Candidate) {
  download(
    {
      version: 1,
      algorithm: "bounded-perspective-lm-v1",
      calibration: clone(document.value),
      targetPoints: clone(targets.value),
      model: props.viewer.modelName,
      photoSize: props.photo
        ? { width: props.photo.naturalWidth, height: props.photo.naturalHeight }
        : undefined,
      result: candidate.result,
      note: "拟合误差不等于真实姿态精度；焦段为候选而非原照片真实焦距",
    },
    `Rina_refinement_${candidate.result.frame.focal}mm.json`,
  );
}
onBeforeUnmount(() => {
  controller?.abort();
  release();
  if (calImage.value) URL.revokeObjectURL(calImage.value);
  if (opened.value) emit("lock", false);
});
</script>

<template>
  <button class="baseline-button" :disabled="disabled" @click="open">
    面部标定 / 精细匹配
  </button>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="refinement-dialog"
      aria-label="面部标定与精细匹配"
      @cancel.prevent="close"
    >
      <header class="refinement-header">
        <div>
          <strong>面部标定与精细匹配</strong
          ><small
            >{{ viewer.modelName }} ·
            {{ viewer.modelFingerprint.slice(0, 12) }}</small
          >
        </div>
        <button @click="close">{{ working ? "取消并关闭" : "关闭" }}</button>
      </header>
      <div class="refinement-tabs">
        <button
          :aria-pressed="tab === 'calibration'"
          :disabled="working"
          @click="tab = 'calibration'"
        >
          1 · 模型标定</button
        ><button
          :aria-pressed="tab === 'fit'"
          :disabled="working"
          @click="tab = 'fit'"
        >
          2 · 精细匹配</button
        ><span>{{
          dirty
            ? "有未保存的标定修改"
            : valid
              ? "当前模型标定可用"
              : "尚未完成标定"
        }}</span>
      </div>
      <div v-if="error" class="refinement-error" role="alert">{{ error }}</div>
      <p class="refinement-status" role="status">{{ status }}</p>
      <div v-if="tab === 'calibration'" class="refinement-layout">
        <section>
          <div class="refinement-image" :style="{ aspectRatio: aspect }">
            <img v-if="calImage" :src="calImage" alt="模型标定视图" /><button
              class="pick-layer"
              :disabled="working"
              aria-label="在模型标定视图中点选五官"
              @click="selectPoint"
            ></button
            ><svg viewBox="0 0 1000 1000" preserveAspectRatio="none">
              <g v-for="m in markers" :key="m.i">
                <circle
                  :cx="m.x * 1000"
                  :cy="m.y * 1000"
                  :r="m.i === selected ? 9 : 6"
                  :class="{ selected: m.i === selected }"
                />
                <text :x="m.x * 1000 + 10" :y="m.y * 1000 - 8">
                  {{ m.i + 1 }}
                </text>
              </g>
            </svg>
          </div>
          <div class="refinement-buttons">
            <button :disabled="working" @click="turn(-15)">左看 15°</button
            ><button :disabled="working" @click="turn(15)">右看 15°</button
            ><button :disabled="working" @click="turn(0, 10)">上看</button
            ><button :disabled="working" @click="turn(0, -10)">下看</button
            ><button :disabled="working" @click="turn(0, 0, 0.85)">放大</button
            ><button :disabled="working" @click="turn(0, 0, 1.18)">缩小</button>
          </div>
          <p class="muted">
            只改变标定预览机位，不改变实时视角。标记可能被面部或头发遮挡，请旋转检查。
          </p>
        </section>
        <section v-if="document">
          <p>
            已标记 {{ marked }} / {{ landmarkDefinitions.length }} ·
            选中名称后点击模型表面重选。左右按人物自身定义。
          </p>
          <div class="calibration-list">
            <div
              v-for="(point, i) in document.points"
              :key="point.id"
              :class="{ selected: selected === i }"
            >
              <button :disabled="working" @click="selected = i">
                {{ i + 1 }}. {{ landmarkDefinitions[i].label }}
                {{ point.position ? "✓" : "○" }}</button
              ><input
                v-model="point.enabled"
                :disabled="working"
                type="checkbox"
                :aria-label="landmarkDefinitions[i].label + '参与拟合'"
              /><input
                v-model.number="point.weight"
                :disabled="working"
                type="number"
                min="0.05"
                max="5"
                step="0.1"
                :aria-label="landmarkDefinitions[i].label + '权重'"
              />
            </div>
          </div>
          <div class="refinement-buttons">
            <button :disabled="working" @click="autoMark">
              自动初标（需校正）</button
            ><button
              :disabled="working || !pointHistory.length"
              @click="undoPoint"
            >
              撤销点选</button
            ><button
              class="primary"
              :disabled="working || !valid"
              @click="save"
            >
              保存模型标定</button
            ><button :disabled="working" @click="fileInput?.click()">
              导入标定 JSON</button
            ><button
              :disabled="working || !valid"
              @click="download(document, 'Rina_face_calibration.json')"
            >
              导出标定 JSON
            </button>
          </div>
          <p v-if="calibrationIssue" class="refinement-error">
            {{ calibrationIssue }}
          </p>
          <p class="muted">
            至少 8
            个有效点，保留左右外眼角、鼻根和鼻尖。高低模单独标定，文件内容变化后原标定不再适用。
          </p>
        </section>
      </div>
      <div v-else class="refinement-layout fit-layout">
        <section>
          <div
            v-if="photo"
            class="refinement-image target-image"
            :style="{ aspectRatio: photoAspect }"
          >
            <img :src="photo.src" alt="精细匹配参考照片" /><button
              class="pick-layer"
              :disabled="working || !targets.length"
              aria-label="修正参考照片五官位置"
              @click="correctTarget"
            ></button
            ><svg
              v-if="showTargetPoints"
              viewBox="0 0 1000 1000"
              preserveAspectRatio="none"
            >
              <g v-for="(p, i) in targets" :key="p.id">
                <circle
                  v-if="p.enabled"
                  :cx="p.x * 1000"
                  :cy="p.y * 1000"
                  :r="i === targetSelected ? 9 : 6"
                  :class="{ selected: i === targetSelected }"
                />
                <text v-if="p.enabled" :x="p.x * 1000 + 10" :y="p.y * 1000 - 8">
                  {{ i + 1 }}
                </text>
              </g>
            </svg>
          </div>
          <p v-else>请先关闭面板，导入单人参考照片。</p>
          <div class="refinement-buttons">
            <button
              :disabled="working || !photo"
              @click="
                task(async () => {
                  await detectTarget();
                  release();
                  status = '照片点已识别，可修正或禁用';
                })
              "
            >
              识别 / 重置照片点</button
            ><button :disabled="working || !photo" @click="emit('aspect')">
              采用照片画幅
            </button>
            <label
              ><input
                v-model="showTargetPoints"
                type="checkbox"
              />显示照片标记</label
            >
          </div>
          <div v-if="targets.length" class="target-list">
            <label v-for="(point, i) in targets" :key="point.id"
              ><input
                v-model="point.enabled"
                :disabled="working"
                type="checkbox"
                @change="release"
              /><button
                :disabled="working"
                :aria-pressed="targetSelected === i"
                @click="targetSelected = i"
              >
                {{ i + 1 }}. {{ landmarkDefinitions[i].label }}
              </button></label
            >
          </div>
          <p class="muted">
            选中名称后点击照片修正。照片使用原始取景坐标，不使用并排诊断的对齐变换。
          </p>
        </section>
        <section>
          <p v-if="!valid" class="refinement-error">
            当前模型尚无有效标定，请先完成并检查模型标定。
          </p>
          <label
            >人物关系
            <select v-model="mode" :disabled="working" @change="release">
              <option value="different">保留人物差异（默认）</option>
              <option value="same">同人物参考</option>
            </select></label
          >
          <label
            >相机模式
            <select v-model="lensMode" :disabled="working" @change="release">
              <option value="fixed">锁定当前焦距</option>
              <option value="candidates">比较多个焦段</option>
            </select></label
          >
          <label
            ><input
              v-model="useInitial"
              :disabled="working"
              type="checkbox"
              @change="release"
            />先估计初步朝向（关闭则使用当前姿态）</label
          >
          <div v-if="lensMode === 'candidates'" class="refinement-buttons">
            <label v-for="mm in [24, 35, 50, 85, 135]" :key="mm"
              ><input
                v-model="focals"
                :disabled="working"
                type="checkbox"
                :value="mm"
                @change="release"
              />{{ mm }} mm</label
            >
          </div>
          <p v-if="!aspectMatches" class="refinement-error">
            照片与画布比例不同，请先采用照片画幅，再生成候选。
          </p>
          <div class="refinement-buttons">
            <button
              class="primary"
              :disabled="working || !valid || !photo || !aspectMatches"
              @click="generate"
            >
              生成精细候选</button
            ><button v-if="working" @click="controller?.abort()">
              取消计算</button
            ><button
              v-if="candidates.length"
              :disabled="working"
              @click="release"
            >
              丢弃候选
            </button>
          </div>
          <p class="muted">
            只在初始朝向附近优化（最多
            25°），不改变脸型。候选焦段不是照片真实焦距；点误差更小不保证姿态更准确。
          </p>
          <button
            v-if="focusIndex !== undefined"
            :disabled="working"
            @click="focusIndex = undefined"
          >
            返回全部候选
          </button>
          <div
            class="refinement-candidates"
            :class="{ expanded: visibleCandidates.length === 1 }"
          >
            <article v-for="(candidate, i) in visibleCandidates" :key="i">
              <img
                :src="candidate.url"
                :alt="candidate.result.frame.focal + ' mm 精细候选'"
              />
              <p>
                {{ candidate.result.frame.focal }} mm ·
                {{ candidate.result.count }} 点<br />加权投影 RMS
                {{
                  (candidate.result.rms * (photo?.naturalHeight ?? 1)).toFixed(
                    1,
                  )
                }}
                px · 眼距归一化
                {{
                  (candidate.result.normalizedRms * 100).toFixed(1)
                }}%<br />初始 RMS
                {{
                  (
                    candidate.result.beforeRms * (photo?.naturalHeight ?? 1)
                  ).toFixed(1)
                }}
                px
              </p>
              <p v-if="candidate.result.warning" class="refinement-error">
                {{ candidate.result.warning }}
              </p>
              <button :disabled="working" @click="apply(candidate)">
                应用精细候选</button
              ><button :disabled="working" @click="exportResult(candidate)">
                导出候选参数
              </button>
              <button
                v-if="candidates.length > 1 && focusIndex === undefined"
                :disabled="working"
                :aria-label="
                  '放大 ' + candidate.result.frame.focal + ' mm 候选'
                "
                @click="focusIndex = i"
              >
                放大对照
              </button>
            </article>
          </div>
        </section>
      </div>
      <input
        ref="fileInput"
        aria-label="导入模型标定文件"
        hidden
        type="file"
        accept=".json"
        @change="importFile"
      />
    </dialog>
  </Teleport>
</template>

<style>
.refinement-dialog {
  width: min(1180px, 94vw);
  max-height: 94vh;
  padding: 0;
  border: 1px solid #53665e;
  border-radius: 12px;
  background: #191f26;
  color: #dce6e0;
  overflow: auto;
}
.refinement-dialog::backdrop {
  background: #080d13c9;
}
.refinement-header {
  position: sticky;
  top: 0;
  z-index: 4;
  padding: 16px 22px;
  height: auto;
  min-height: 72px;
  background: #20282e;
}
.refinement-header small {
  display: block;
  color: #98ab9e;
  font-size: 10px;
  margin-top: 6px;
}
.refinement-tabs {
  display: flex;
  gap: 12px;
  align-items: center;
  padding: 16px 22px 0;
}
.refinement-tabs span {
  font-size: 11px;
  color: #a7c1af;
  margin-left: auto;
}
.refinement-tabs button[aria-pressed="true"],
.target-list button[aria-pressed="true"] {
  border-color: #b5dfce;
  background: #30443b;
}
.refinement-status {
  margin: 14px 22px;
  color: #afd4bd;
  font-size: 12px;
  min-height: 18px;
}
.refinement-error {
  color: #f5b3aa;
  font-size: 11px;
  line-height: 1.8;
  margin: 10px 22px;
}
.refinement-layout {
  display: grid;
  grid-template-columns: minmax(250px, 1fr) minmax(350px, 1fr);
  gap: 25px;
  padding: 0 22px 22px;
}
.refinement-layout > section {
  min-width: 0;
}
.refinement-image {
  position: relative;
  width: 100%;
  overflow: hidden;
  background: #131b23;
}
.refinement-image img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: fill;
}
.refinement-image svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 2;
  fill: #9bf4c1;
  stroke: #102f20;
  stroke-width: 1;
}
.refinement-image text {
  font-size: 24px;
  stroke: #101a16;
  stroke-width: 2;
  paint-order: stroke;
  fill: white;
}
.refinement-image circle.selected {
  fill: #fff185;
}
.refinement-image .pick-layer {
  inset: 0;
  z-index: 1;
  cursor: crosshair;
}
.refinement-buttons {
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
  margin: 12px 0;
}
.refinement-buttons button {
  font-size: 11px;
  padding: 8px;
}
.calibration-list > div {
  display: flex;
  align-items: center;
  border: 1px solid #2f3e43;
  border-radius: 5px;
  margin: 5px 0;
  padding-right: 7px;
  gap: 7px;
}
.calibration-list > div.selected {
  border-color: #b5dfce;
}
.calibration-list button {
  text-align: left;
  flex: 1;
  background: transparent;
  border: 0;
  font-size: 11px;
  padding: 8px;
}
.calibration-list input[type="number"] {
  width: 45px;
}
.fit-layout > section > label {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 12px 0;
}
.fit-layout select {
  padding: 7px;
  border: 1px solid #4c5f57;
  border-radius: 5px;
  max-width: 230px;
  background: #24302e;
  color: #dce6e0;
}
.refinement-candidates {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  margin-top: 15px;
}
.refinement-candidates article {
  border: 1px solid #3f5549;
  border-radius: 7px;
  padding: 10px;
  font-size: 10px;
  line-height: 1.7;
}
.refinement-candidates img {
  display: block;
  width: 100%;
  max-height: 260px;
  object-fit: contain;
  background: #101820;
}
.refinement-candidates button {
  font-size: 10px;
  margin: 4px 4px 0 0;
  padding: 7px;
}
.refinement-candidates.expanded {
  grid-template-columns: 1fr;
}
.refinement-candidates.expanded img {
  max-height: none;
}
.target-list {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 3px;
  margin-top: 12px;
}
.target-list label {
  display: flex;
  align-items: center;
}
.target-list button {
  font-size: 10px;
  padding: 5px;
  background: transparent;
  border-color: transparent;
}
.refinement-layout .refinement-error {
  margin: 10px 0;
}
.refinement-layout .muted {
  line-height: 1.8;
}
@media (max-width: 900px) {
  .refinement-layout {
    grid-template-columns: 1fr;
  }
  .refinement-image {
    max-width: 450px;
  }
  .refinement-tabs {
    flex-wrap: wrap;
  }
}
</style>
