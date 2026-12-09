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
  triangles = 0;
  private pmrem: T.PMREMGenerator;
  private environment: T.WebGLRenderTarget;
  private draco = new DRACOLoader();
  private resizeObserver: ResizeObserver;
  private frame = 0;
  private dirty = true;
  private ticket = 0;
  private focalLength = 61;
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
    this.controls.minDistance = 0.05;
    this.controls.maxDistance = 200;
    this.controls.addEventListener("change", () => this.invalidate());
    this.resetCamera();
    this.draco.setDecoderPath("./draco/");
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(host);
    this.resize();
    const loop = () => {
      this.frame = requestAnimationFrame(loop);
      this.controls.update();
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
    this.camera.aspect = w / h;
    this.camera.setFocalLength(mm);
    this.controls.handleResize();
    this.invalidate();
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
  ) {
    const token = ++this.ticket;
    const loader = new GLTFLoader().setDRACOLoader(this.draco);
    const gltf = await loader.loadAsync(url, (e) =>
      onProgress(e.total ? Math.round((e.loaded / e.total) * 100) : 0),
    );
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
  resetCamera() {
    this.camera.position.set(0, 0, 4.2);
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
      p.camera.fov < 5 ||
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
  async capture(width: number, height: number, transparent: boolean) {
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
      aspect = this.camera.aspect,
      bg = this.scene.background;
    const grid = this.grid.visible,
      axes = this.axes.visible;
    try {
      this.grid.visible = false;
      this.axes.visible = false;
      if (transparent) this.scene.background = null;
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
      this.renderer.render(this.scene, this.camera);
      const blob = await new Promise<Blob>((resolve, reject) =>
        this.renderer.domElement.toBlob(
          (b) => (b ? resolve(b) : reject(Error("截图编码失败"))),
          "image/png",
        ),
      );
      return blob;
    } finally {
      this.scene.background = bg;
      this.grid.visible = grid;
      this.axes.visible = axes;
      this.renderer.setPixelRatio(ratio);
      this.renderer.setSize(size.x, size.y, false);
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
      this.invalidate();
    }
  }
  dispose() {
    cancelAnimationFrame(this.frame);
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
