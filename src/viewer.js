// ============================================================================
// Facet — viewer.js
// A GPU (WebGL) renderer for OpenSCAD meshes, built on Three.js.
//   · image-based lighting (procedural RoomEnvironment → PMREM) for soft,
//     believable highlights with no external HDR asset
//   · a key directional light with soft (PCF) contact shadows on a ground plane
//   · creased-normal shading: smooth on curves, crisp on hard edges
//   · optional edge overlay and wireframe
//   · CAD-style Z-up orbit with damping, fit-to-view and orientation presets
// ============================================================================

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { mergeVertices, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

export class Viewer {
  constructor(canvas) {
    this.canvas = canvas;

    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true, // needed for screenshots
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer = renderer;

    const scene = new THREE.Scene();
    this.scene = scene;

    // Environment map for reflections (procedural; no asset download).
    const pmrem = new THREE.PMREMGenerator(renderer);
    this.envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = this.envRT.texture;
    pmrem.dispose();

    // Camera — Z-up to match OpenSCAD's coordinate system.
    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100000);
    camera.up.set(0, 0, 1);
    camera.position.set(180, -240, 170);
    this.camera = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.rotateSpeed = 0.9;
    controls.panSpeed = 0.8;
    this.controls = controls;

    // Lighting.
    const hemi = new THREE.HemisphereLight(0xb9c9ff, 0x202730, 0.55);
    scene.add(hemi);

    const key = new THREE.DirectionalLight(0xffffff, 2.1);
    key.position.set(0.5, -0.9, 1.3).multiplyScalar(300);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.6;
    const sc = key.shadow.camera;
    sc.near = 1; sc.far = 2000;
    sc.left = -400; sc.right = 400; sc.top = 400; sc.bottom = -400;
    scene.add(key);
    scene.add(key.target);
    this.key = key;

    const fill = new THREE.DirectionalLight(0x88aaff, 0.5);
    fill.position.set(-0.8, 0.6, 0.4).multiplyScalar(300);
    scene.add(fill);

    // Ground (receives shadow only) + grid.
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(20000, 20000),
      new THREE.ShadowMaterial({ opacity: 0.32 })
    );
    ground.position.z = 0;
    ground.receiveShadow = true;
    scene.add(ground);
    this.ground = ground;

    const grid = new THREE.GridHelper(2000, 200, 0x3a4660, 0x222a38);
    grid.rotation.x = Math.PI / 2; // XZ → XY plane (Z-up)
    grid.material.transparent = true;
    grid.material.opacity = 0.5;
    scene.add(grid);
    this.grid = grid;

    // Model container.
    this.modelGroup = new THREE.Group();
    scene.add(this.modelGroup);

    this.material = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#e8623b'),
      metalness: 0.0,
      roughness: 0.52,
      envMapIntensity: 1.0,
      flatShading: false,
    });
    this.edgeMaterial = new THREE.LineBasicMaterial({ color: 0x0a0c10, transparent: true, opacity: 0.28 });

    this.mesh = null;
    this.edges = null;
    this._showEdges = true;
    this._wire = false;
    this._radius = 100;
    this._center = new THREE.Vector3();
    this._currentView = 'iso';

    this._tween = null;
    this._tmpV = new THREE.Vector3();
    this.navcube = null; // attached by main.js
    // a user grabbing the view cancels any in-progress camera animation
    controls.addEventListener('start', () => { this._tween = null; });

    this._animate = this._animate.bind(this);
    this._animate();
    this._observeResize();
  }

  // ----- mesh loading -------------------------------------------------------

  static parseBinarySTL(buffer) {
    const dv = new DataView(buffer);
    const n = dv.getUint32(80, true);
    const positions = new Float32Array(n * 9);
    let off = 84, p = 0;
    for (let i = 0; i < n; i++) {
      off += 12; // skip facet normal
      for (let v = 0; v < 3; v++) {
        positions[p++] = dv.getFloat32(off, true); off += 4;
        positions[p++] = dv.getFloat32(off, true); off += 4;
        positions[p++] = dv.getFloat32(off, true); off += 4;
      }
      off += 2; // attribute byte count
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    return g;
  }

  setMeshFromSTL(buffer) {
    let raw = Viewer.parseBinarySTL(buffer);

    // Weld coincident vertices, then derive creased normals for clean shading.
    let indexed;
    try { indexed = mergeVertices(raw, 1e-4); }
    catch (_) { indexed = raw; }
    raw.dispose?.();

    let display;
    try { display = toCreasedNormals(indexed, THREE.MathUtils.degToRad(32)); }
    catch (_) { display = indexed.clone(); display.computeVertexNormals(); }

    // Recenter: center in XY, rest base on z = 0.
    display.computeBoundingBox();
    const bb = display.boundingBox;
    const cx = (bb.min.x + bb.max.x) / 2;
    const cy = (bb.min.y + bb.max.y) / 2;
    const minz = bb.min.z;
    display.translate(-cx, -cy, -minz);
    indexed.translate(-cx, -cy, -minz);

    this._disposeModel();

    const mesh = new THREE.Mesh(display, this.material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.modelGroup.add(mesh);
    this.mesh = mesh;

    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(indexed, 24), this.edgeMaterial);
    edges.visible = this._showEdges && !this._wire;
    this.modelGroup.add(edges);
    this.edges = edges;
    indexed.dispose();

    // Bounds for framing / shadow sizing.
    display.computeBoundingSphere();
    this._radius = display.boundingSphere.radius;
    this._center.copy(display.boundingSphere.center);
    this._sizeShadow();

    this.material.wireframe = this._wire;

    return {
      triangles: display.attributes.position.count / 3,
      size: { x: bb.max.x - bb.min.x, y: bb.max.y - bb.min.y, z: bb.max.z - bb.min.z },
    };
  }

  _sizeShadow() {
    const r = Math.max(this._radius * 1.4, 50);
    const sc = this.key.shadow.camera;
    sc.left = -r; sc.right = r; sc.top = r; sc.bottom = -r;
    sc.far = r * 6;
    sc.updateProjectionMatrix();
    this.key.position.copy(new THREE.Vector3(0.5, -0.9, 1.3).normalize().multiplyScalar(r * 2.2)).add(this._center);
    this.key.target.position.copy(this._center);
  }

  _disposeModel() {
    for (const child of [this.mesh, this.edges]) {
      if (!child) continue;
      this.modelGroup.remove(child);
      child.geometry?.dispose();
    }
    this.mesh = null;
    this.edges = null;
  }

  // ----- view controls ------------------------------------------------------

  _viewDir(name) {
    switch (name) {
      case 'front': return new THREE.Vector3(0, -1, 0.0001);
      case 'back': return new THREE.Vector3(0, 1, 0.0001);
      case 'top': return new THREE.Vector3(0, 0.0001, 1);
      case 'bottom': return new THREE.Vector3(0, 0.0001, -1);
      case 'right': return new THREE.Vector3(1, 0, 0.0001);
      case 'left': return new THREE.Vector3(-1, 0, 0.0001);
      case 'iso':
      default: return new THREE.Vector3(1, -1, 0.8);
    }
  }

  setView(name, animate = true) {
    this._currentView = name;
    this._goToDir(this._viewDir(name), animate);
  }

  // Animate (or snap) to look at the model from an arbitrary world direction.
  animateToDirection(dir, animate = true) {
    this._currentView = null;
    this._goToDir(dir, animate);
  }

  // Re-frame the model from the current viewing direction.
  fit(animate = true) {
    const dir = this.camera.position.clone().sub(this.controls.target);
    if (dir.lengthSq() < 1e-6) dir.copy(this._viewDir('iso'));
    this._goToDir(dir, animate);
  }

  _goToDir(dir, animate = true) {
    dir = dir.clone().normalize();
    // pure ±Z would make the view direction parallel to camera-up (gimbal) — tilt it a hair
    if (Math.abs(dir.x) < 1e-4 && Math.abs(dir.y) < 1e-4) { dir.y = 1e-3; dir.normalize(); }
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const dist = (this._radius / Math.sin(fov / 2)) * 1.18;
    const toPos = dir.multiplyScalar(dist).add(this._center);
    const toTarget = this._center.clone();
    this.camera.near = Math.max(dist / 1000, 0.05);
    this.camera.far = dist * 50;
    this.camera.updateProjectionMatrix();
    if (animate) {
      this._tween = {
        fromPos: this.camera.position.clone(),
        toPos,
        fromTarget: this.controls.target.clone(),
        toTarget,
        start: performance.now(),
        dur: 460,
      };
    } else {
      this.camera.position.copy(toPos);
      this.controls.target.copy(toTarget);
      this.controls.update();
    }
  }

  // Orbit the camera around the target by azimuth/polar deltas (radians),
  // done with Z-up spherical math (Three's Spherical assumes Y-up).
  orbitBy(dAz, dPol) {
    this._tween = null;
    const off = this.camera.position.clone().sub(this.controls.target);
    const r = off.length();
    let theta = Math.atan2(off.y, off.x);
    let phi = Math.acos(THREE.MathUtils.clamp(off.z / r, -1, 1));
    theta -= dAz;
    phi = THREE.MathUtils.clamp(phi - dPol, 0.02, Math.PI - 0.02);
    off.set(r * Math.sin(phi) * Math.cos(theta), r * Math.sin(phi) * Math.sin(theta), r * Math.cos(phi));
    this.camera.position.copy(this.controls.target).add(off);
    this.controls.update();
  }

  setWireframe(on) {
    this._wire = on;
    this.material.wireframe = on;
    if (this.edges) this.edges.visible = this._showEdges && !on;
  }

  setEdges(on) {
    this._showEdges = on;
    if (this.edges) this.edges.visible = on && !this._wire;
  }

  setColor(hex) { this.material.color.set(hex); }

  screenshot() {
    this.renderer.render(this.scene, this.camera);
    return this.canvas.toDataURL('image/png');
  }

  // ----- loop / resize ------------------------------------------------------

  _animate() {
    const tw = this._tween;
    if (tw) {
      let k = (performance.now() - tw.start) / tw.dur;
      if (k > 1) k = 1;
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2; // easeInOutCubic
      this.camera.position.lerpVectors(tw.fromPos, tw.toPos, e);
      this._tmpV.lerpVectors(tw.fromTarget, tw.toTarget, e);
      this.controls.target.copy(this._tmpV);
      this.camera.lookAt(this._tmpV);
      if (k >= 1) { this._tween = null; this.controls.update(); }
    } else {
      this.controls.update();
    }

    if (this.navcube) this.navcube.update();
    this.renderer.render(this.scene, this.camera);
    if (this.navcube) this.navcube.render(this.renderer, this.canvas);

    this._raf = requestAnimationFrame(this._animate);
  }

  _observeResize() {
    const resize = () => {
      const parent = this.canvas.parentElement;
      const w = parent.clientWidth, h = parent.clientHeight;
      if (w === 0 || h === 0) return;
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    };
    this._ro = new ResizeObserver(resize);
    this._ro.observe(this.canvas.parentElement);
    resize();
  }
}
