import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { TrackballControls } from "three/addons/controls/TrackballControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
export interface Pose {
  version: 1;
  model: string;
  rotation: number[];
  camera: { position: number[]; up: number[]; target: number[]; fov: number };
}
export type FaceAnchor = [number[], number[], number[]];
export type Crop = { x: number; y: number; width: number; height: number };
export type CameraFrame = Pose["camera"] & { focal: number; aspect: number };
export const defaultDistance = 4.2;
export const minDistance = 0.05;
export const maxDistance = 200;

export class Viewer {
  scene = new T.Scene();
  camera = new T.PerspectiveCamera(32, 1, 0.01, 1000);
  renderer = new T.WebGLRenderer({
    antialias: true,
    alpha: true,
    preserveDrawingBuffer: true,
  });
  pivot = new T.Group();
  controls: TrackballControls;
  model?: T.Group;
  grid = new T.GridHelper(10, 20, 0x58616d, 0x303943);
  axes = new T.AxesHelper(1.4);
  modelName = "";
  modelFingerprint = "";
  triangles = 0;
  private pmrem: T.PMREMGenerator;
  private environment: T.WebGLRenderTarget;
  private draco = new DRACOLoader();
  private resizeObserver: ResizeObserver;
  private animationFrame = 0;
  private aspectOverride?: number;
  private dirty = true;
  private ticket = 0;
  private focalLength = 61;
  private homeCameraHeight = 0;
  onDistanceLimit?: () => void;
  constructor(public host: HTMLElement) {
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.outputColorSpace = T.SRGBColorSpace;
    this.renderer.toneMapping = T.ACESFilmicToneMapping;
    host.append(this.renderer.domElement);
    this.scene.background = new T.Color("#202630");
    this.pmrem = new T.PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    this.environment = this.pmrem.fromScene(room, 0.04);
    room.dispose();
    this.scene.environment = this.environment.texture;
    this.scene.add(this.pivot, this.grid, this.axes);
    this.grid.position.y = -1.02;
    this.axes.position.set(-1.3, -1, 0);
    this.axes.visible = false;
    const key = new T.DirectionalLight(0xfff2e6, 2.2);
    key.position.set(3, 5, 5);
    this.scene.add(key, new T.HemisphereLight(0xddeaff, 0x44404a, 1.4));
    this.controls = new TrackballControls(
      this.camera,
      this.renderer.domElement,
    );
    this.controls.rotateSpeed = 2.4;
    this.controls.zoomSpeed = 1.1;
    this.controls.panSpeed = 0.7;
    this.controls.staticMoving = true;
    this.controls.minDistance = minDistance;
    this.controls.maxDistance = maxDistance;
    this.controls.addEventListener("change", () => this.invalidate());
    this.resetCamera();
    this.draco.setDecoderPath("./draco/");
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(host);
    this.resize();
    const previousPosition = new T.Vector3();
    const previousTarget = new T.Vector3();
    const previousUp = new T.Vector3();
    const loop = () => {
      this.animationFrame = requestAnimationFrame(loop);
      previousPosition.copy(this.camera.position);
      previousTarget.copy(this.controls.target);
      previousUp.copy(this.camera.up);
      this.controls.update();
      if (
        this.model &&
        !previousPosition.equals(this.camera.position) &&
        this.camera.position.lengthSq() < 6.25
      ) {
        const bounds = this.modelBounds();
        if (
          bounds.containsPoint(this.camera.position) &&
          !bounds.containsPoint(previousPosition)
        ) {
          this.camera.position.copy(previousPosition);
          this.controls.target.copy(previousTarget);
          this.camera.up.copy(previousUp);
          this.camera.lookAt(previousTarget);
          this.invalidate();
          this.onDistanceLimit?.();
        }
      }
      if (this.dirty) {
        this.renderer.render(this.scene, this.camera);
        this.dirty = false;
      }
    };
    loop();
  }
  invalidate() {
    this.dirty = true;
  }
  resize() {
    const w = this.host.clientWidth,
      h = this.host.clientHeight;
    if (!w || !h) return;
    const mm = this.focalLength;
    this.renderer.setSize(w, h);
    this.camera.aspect = this.aspectOverride ?? w / h;
    this.camera.setFocalLength(mm);
    this.controls.handleResize();
    this.invalidate();
  }
  setAspect(aspect: number) {
    this.aspectOverride = aspect;
    this.resize();
  }
  disposeObject(root: T.Object3D) {
    const textures = new Set<T.Texture>();
    root.traverse((o) => {
      if (o instanceof T.Mesh) {
        o.geometry.dispose();
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
          for (const value of Object.values(m))
            if (value instanceof T.Texture) textures.add(value);
          m.dispose();
        }
      }
    });
    textures.forEach((t) => t.dispose());
  }
  async load(
    url: string,
    name: string,
    onProgress: (p: number) => void = () => {},
    homeCameraHeight = 0,
  ) {
    const token = ++this.ticket;
    const loader = new GLTFLoader().setDRACOLoader(this.draco);
    const bytes = (await new T.FileLoader()
      .setResponseType("arraybuffer")
      .loadAsync(url, (e) =>
        onProgress(e.total ? Math.round((e.loaded / e.total) * 100) : 0),
      )) as ArrayBuffer;
    const fingerprint = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("");
    const basePath = url.startsWith("blob:")
      ? ""
      : T.LoaderUtils.extractUrlBase(url);
    const gltf = await loader.parseAsync(bytes, basePath);
    if (token !== this.ticket) {
      this.disposeObject(gltf.scene);
      return;
    }
    const object = gltf.scene;
    const box = new T.Box3().setFromObject(object);
    const size = box.getSize(new T.Vector3());
    if (
      box.isEmpty() ||
      !Number.isFinite(size.length()) ||
      size.length() === 0
    ) {
      this.disposeObject(object);
      throw Error("模型没有可显示的几何体");
    }
    const scale = 2 / Math.max(size.x, size.y, size.z);
    const center = box.getCenter(new T.Vector3());
    object.scale.multiplyScalar(scale);
    object.position.sub(center.multiplyScalar(scale));
    if (this.model) {
      this.pivot.remove(this.model);
      this.disposeObject(this.model);
    }
    this.model = object;
    this.modelName = name;
    this.modelFingerprint = fingerprint;
    this.homeCameraHeight = homeCameraHeight;
    this.pivot.add(object);
    this.pivot.quaternion.identity();
    this.triangles = 0;
    object.traverse((o) => {
      if (o instanceof T.Mesh)
        this.triangles +=
          (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3;
    });
    this.resetCamera();
    this.invalidate();
  }
  setRotation(pitch: number, yaw: number, roll: number) {
    this.pivot.quaternion.setFromEuler(
      new T.Euler(
        T.MathUtils.degToRad(pitch),
        T.MathUtils.degToRad(yaw),
        T.MathUtils.degToRad(roll),
        "YXZ",
      ),
    );
    this.invalidate();
  }
  resetCamera(height = this.homeCameraHeight) {
    // Keep the optical center at eye height and the bust centered in the frame.
    const depth = Math.sqrt(defaultDistance ** 2 - height ** 2);
    this.camera.position.set(0, height, depth);
    this.camera.up.set(0, 1, 0);
    this.controls.target.set(0, 0, 0);
    this.camera.lookAt(this.controls.target);
    this.controls.update();
    this.invalidate();
  }
  setFocal(mm: number) {
    if (!Number.isFinite(mm) || mm < 15 || mm > 200) return;
    this.focalLength = mm;
    this.camera.setFocalLength(mm);
    this.invalidate();
  }
  frame(): CameraFrame {
    return {
      ...this.pose().camera,
      focal: this.focalLength,
      aspect: this.camera.aspect,
    };
  }
  get distance() {
    return this.camera.position.distanceTo(this.controls.target);
  }
  cameraFor(frame: CameraFrame, aspect = frame.aspect) {
    const camera = this.camera.clone();
    camera.aspect = aspect;
    camera.position.fromArray(frame.position);
    camera.up.fromArray(frame.up);
    camera.lookAt(new T.Vector3().fromArray(frame.target));
    camera.setFocalLength(frame.focal);
    camera.updateMatrixWorld();
    return camera;
  }
  applyFrame(frame: CameraFrame) {
    const camera = this.cameraFor(frame, this.camera.aspect);
    this.restore({ ...this.pose(), camera: { ...frame, fov: camera.fov } });
  }
  private validDistance(position: T.Vector3, target: T.Vector3) {
    const d = position.distanceTo(target);
    if (!Number.isFinite(d) || d < minDistance || d > maxDistance)
      throw Error("相机距离超出可用范围");
    if (this.model) {
      if (this.modelBounds().containsPoint(position))
        throw Error("相机距离过近，可能进入模型");
    }
  }
  private modelBounds() {
    return new T.Box3()
      .setFromObject(this.model!)
      .expandByScalar(this.camera.near);
  }
  setDistance(distance: number) {
    if (
      !Number.isFinite(distance) ||
      distance < minDistance ||
      distance > maxDistance
    )
      throw Error("相机距离超出可用范围");
    const offset = this.camera.position.clone().sub(this.controls.target);
    const position = this.controls.target
      .clone()
      .add(offset.setLength(distance));
    this.validDistance(position, this.controls.target);
    this.applyFrame({ ...this.frame(), position: position.toArray() });
  }
  pick(x: number, y: number, frame?: CameraFrame) {
    if (!this.model) return;
    const camera = frame ? this.cameraFor(frame) : this.camera;
    camera.updateMatrixWorld();
    this.pivot.updateWorldMatrix(true, true);
    const ray = new T.Raycaster();
    ray.setFromCamera(new T.Vector2(x * 2 - 1, 1 - y * 2), camera);
    const hit = ray.intersectObject(this.model, true)[0];
    if (hit) return this.model.worldToLocal(hit.point.clone()).toArray();
  }
  linkedFrame(base: CameraFrame, focal: number, anchor?: FaceAnchor) {
    const original = this.cameraFor(base);
    const camera = this.cameraFor({ ...base, focal });
    const target = new T.Vector3().fromArray(base.target);
    const offset = original.position.clone().sub(target);
    const ratio = focal / base.focal;
    if (!Number.isFinite(ratio) || focal < 15 || focal > 200)
      throw Error("焦距超出可用范围");
    camera.position.copy(target).addScaledVector(offset, ratio);
    this.validDistance(camera.position, target);
    camera.updateMatrixWorld();
    const makeFrame = () => ({
      ...base,
      focal,
      fov: camera.fov,
      position: camera.position.toArray(),
      target: target.toArray(),
    });
    const basic = makeFrame();
    if (!anchor || !this.model) return { frame: basic, anchored: false };
    this.model.updateWorldMatrix(true, false);
    const points = anchor.map((p) =>
      this.model!.localToWorld(new T.Vector3().fromArray(p)),
    );
    const project = (cam: T.PerspectiveCamera) =>
      points.map((p) => p.clone().project(cam));
    const visible = (cam: T.PerspectiveCamera) => {
      const ray = new T.Raycaster();
      return points.every((p) => {
        const ndc = p.clone().project(cam);
        if (Math.abs(ndc.x) > 1 || Math.abs(ndc.y) > 1 || Math.abs(ndc.z) > 1)
          return false;
        const direction = p.clone().sub(cam.position);
        ray.set(cam.position, direction.clone().normalize());
        ray.far = Math.max(0, direction.length() - 0.001);
        return !ray.intersectObject(this.model!, true).length;
      });
    };
    const scale = (p: T.Vector3[]) =>
      Math.hypot((p[1].x - p[2].x) * base.aspect, p[1].y - p[2].y);
    const desired = project(original);
    const wanted = scale(desired);
    if (wanted < 0.005 || !visible(original))
      return { frame: basic, anchored: false };
    const forward = original.getWorldDirection(new T.Vector3());
    const right = new T.Vector3().setFromMatrixColumn(original.matrixWorld, 0);
    const up = new T.Vector3().setFromMatrixColumn(original.matrixWorld, 1);
    const slope = Math.tan(T.MathUtils.degToRad(camera.fov / 2));
    for (let i = 0; i < 16; i++) {
      const depth = points[0].clone().sub(camera.position).dot(forward);
      if (depth <= camera.near) break;
      const current = project(camera);
      const translation = right
        .clone()
        .multiplyScalar(
          (current[0].x - desired[0].x) * depth * slope * base.aspect,
        )
        .addScaledVector(up, (current[0].y - desired[0].y) * depth * slope);
      camera.position.add(translation);
      target.add(translation);
      camera.updateMatrixWorld();
      const error = scale(project(camera)) / wanted - 1;
      if (Math.abs(error) <= 0.01) {
        if (!visible(camera)) break;
        try {
          this.validDistance(camera.position, target);
          return { frame: makeFrame(), anchored: true };
        } catch {
          break;
        }
      }
      camera.position.addScaledVector(forward, -depth * error);
      camera.updateMatrixWorld();
    }
    return { frame: basic, anchored: false };
  }
  rollCamera(delta: number) {
    const axis = this.controls.target
      .clone()
      .sub(this.camera.position)
      .normalize();
    this.camera.up.applyAxisAngle(axis, T.MathUtils.degToRad(delta));
    this.camera.lookAt(this.controls.target);
    this.controls.update();
    this.invalidate();
  }
  setAppearance(
    background: string,
    exposure: number,
    grid: boolean,
    axes: boolean,
  ) {
    this.scene.background = new T.Color(background);
    this.renderer.toneMappingExposure = exposure;
    this.grid.visible = grid;
    this.axes.visible = axes;
    this.invalidate();
  }
  pose(): Pose {
    return {
      version: 1,
      model: this.modelName,
      rotation: this.pivot.quaternion.toArray(),
      camera: {
        position: this.camera.position.toArray(),
        up: this.camera.up.toArray(),
        target: this.controls.target.toArray(),
        fov: this.camera.fov,
      },
    };
  }
  restore(value: unknown) {
    const p = value as Pose;
    const array = (v: unknown, n: number) =>
      Array.isArray(v) &&
      v.length === n &&
      v.every((x) => typeof x === "number" && Number.isFinite(x));
    if (
      p?.version !== 1 ||
      !array(p.rotation, 4) ||
      !array(p.camera?.position, 3) ||
      !array(p.camera?.up, 3) ||
      !array(p.camera?.target, 3) ||
      !Number.isFinite(p.camera?.fov) ||
      p.camera.fov < 0.1 ||
      p.camera.fov > 150
    )
      throw Error("无效的姿态文件");
    if (
      new T.Quaternion().fromArray(p.rotation).length() < 0.001 ||
      new T.Vector3().fromArray(p.camera.up).length() < 0.001 ||
      new T.Vector3()
        .fromArray(p.camera.position)
        .distanceTo(new T.Vector3().fromArray(p.camera.target)) < 0.01
    )
      throw Error("无效的相机或旋转参数");
    this.pivot.quaternion.fromArray(p.rotation).normalize();
    this.camera.position.fromArray(p.camera.position);
    this.camera.up.fromArray(p.camera.up).normalize();
    this.controls.target.fromArray(p.camera.target);
    this.camera.fov = p.camera.fov;
    this.focalLength = this.camera.getFocalLength();
    this.camera.updateProjectionMatrix();
    this.camera.lookAt(this.controls.target);
    this.controls.update();
    this.invalidate();
  }
  async capture(
    width: number,
    height: number,
    transparent: boolean,
    options: { frame?: CameraFrame; crop?: Crop; preserveFov?: boolean } = {},
  ) {
    const camera = this.cameraFor(
      options.frame ?? this.frame(),
      width / height,
    );
    if (options.preserveFov) {
      camera.fov = this.camera.fov;
      camera.updateProjectionMatrix();
    }
    const crop = options.crop;
    if (crop) {
      if (
        ![crop.x, crop.y, crop.width, crop.height].every(Number.isInteger) ||
        crop.x < 0 ||
        crop.y < 0 ||
        crop.x + crop.width > width ||
        crop.y + crop.height > height
      )
        throw Error("裁切范围超出画幅");
      camera.setViewOffset(
        width,
        height,
        crop.x,
        crop.y,
        crop.width,
        crop.height,
      );
      width = crop.width;
      height = crop.height;
    }
    const max = this.renderer.capabilities.maxTextureSize;
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width < 128 ||
      height < 128 ||
      width > Math.min(max, 8192) ||
      height > Math.min(max, 8192) ||
      width * height > 34000000
    )
      throw Error("截图尺寸须为 128–8192，且不超过 3400 万像素");
    const size = this.renderer.getSize(new T.Vector2()),
      ratio = this.renderer.getPixelRatio(),
      bg = this.scene.background;
    const grid = this.grid.visible,
      axes = this.axes.visible;
    let encoded: Promise<Blob>;
    try {
      this.grid.visible = false;
      this.axes.visible = false;
      if (transparent) this.scene.background = null;
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(width, height, false);
      this.renderer.render(this.scene, camera);
      encoded = new Promise<Blob>((resolve, reject) =>
        this.renderer.domElement.toBlob(
          (b) => (b ? resolve(b) : reject(Error("截图编码失败"))),
          "image/png",
        ),
      );
    } finally {
      this.scene.background = bg;
      this.grid.visible = grid;
      this.axes.visible = axes;
      this.renderer.setPixelRatio(ratio);
      this.renderer.setSize(size.x, size.y, false);
      this.invalidate();
    }
    return encoded;
  }
  dispose() {
    cancelAnimationFrame(this.animationFrame);
    this.ticket++;
    this.resizeObserver.disconnect();
    this.controls.dispose();
    if (this.model) this.disposeObject(this.model);
    this.grid.geometry.dispose();
    (this.grid.material as T.Material).dispose();
    this.axes.geometry.dispose();
    (this.axes.material as T.Material).dispose();
    this.draco.dispose();
    this.environment.dispose();
    this.pmrem.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
