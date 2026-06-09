// ============================================================================
// Facet — navcube.js
// A CAD-style orientation cube. Rendered as a small overlay in the top-right of
// the viewport (its own scene + ortho camera, drawn into a scissored corner of
// the main renderer). Mirrors the live camera orientation. A transparent DOM
// div over the corner captures pointer input:
//   · drag  → orbit the model (Z-up spherical, via viewer.orbitBy)
//   · click a face / edge / corner → animate to that standard view
// ============================================================================

import * as THREE from 'three';

const FACES = [
  { dir: [0, -1, 0], up: [0, 0, 1], label: 'FRONT', color: '#3a4658' },
  { dir: [0, 1, 0], up: [0, 0, 1], label: 'BACK', color: '#333e4e' },
  { dir: [1, 0, 0], up: [0, 0, 1], label: 'RIGHT', color: '#3a4658' },
  { dir: [-1, 0, 0], up: [0, 0, 1], label: 'LEFT', color: '#333e4e' },
  { dir: [0, 0, 1], up: [0, 1, 0], label: 'TOP', color: '#414e62' },
  { dir: [0, 0, -1], up: [0, -1, 0], label: 'BOTTOM', color: '#2d3644' },
];

const EDGE_THRESHOLD = 0.55; // how close to a face edge counts as an edge/corner pick

function faceTexture(label, bg) {
  const s = 160;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const ctx = c.getContext('2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, s, s);
  ctx.fillStyle = '#e6ebf2';
  ctx.font = '600 30px Inter, system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, s / 2, s / 2 + 2);
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class NavCube {
  constructor(viewer, el) {
    this.viewer = viewer;
    this.el = el;

    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-0.95, 0.95, 0.95, -0.95, 0.1, 100);

    // solid dark body — its edges show through the gaps between face tiles
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({ color: 0x1a2029 })
    );
    this.scene.add(body);

    // six labelled face tiles, slightly proud of the body
    this.faces = [];
    for (const f of FACES) {
      const dir = new THREE.Vector3(...f.dir);
      const up = new THREE.Vector3(...f.up);
      const geo = new THREE.PlaneGeometry(0.9, 0.9);
      const mat = new THREE.MeshBasicMaterial({ map: faceTexture(f.label, f.color), transparent: false });
      const m = new THREE.Mesh(geo, mat);

      // orient: plane normal (+Z) → dir, plane up (+Y) → up
      const z = dir.clone().normalize();
      const x = new THREE.Vector3().crossVectors(up, z).normalize();
      const y = new THREE.Vector3().crossVectors(z, x).normalize();
      m.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
      m.position.copy(z).multiplyScalar(0.505);
      m.userData = { dir: z.clone(), baseColor: new THREE.Color(0xffffff) };
      this.scene.add(m);
      this.faces.push(m);
    }

    this.raycaster = new THREE.Raycaster();
    this._hovered = null;
    this._bindEvents();
  }

  // mirror the live camera's orientation exactly (no gimbal issues at top/bottom)
  update() {
    const cam = this.viewer.camera;
    const dir = cam.position.clone().sub(this.viewer.controls.target).normalize();
    this.camera.position.copy(dir).multiplyScalar(3);
    this.camera.quaternion.copy(cam.quaternion);
  }

  render(renderer, canvas) {
    const r = this.el.getBoundingClientRect();
    const cr = canvas.getBoundingClientRect();
    if (r.width < 2) return;
    const dpr = renderer.getPixelRatio();
    const x = Math.round((r.left - cr.left) * dpr);
    const yTop = Math.round((r.top - cr.top) * dpr);
    const size = Math.round(r.width * dpr);
    const y = Math.round(canvas.height - yTop - size); // GL origin is bottom-left

    renderer.clearDepth();
    renderer.setScissorTest(true);
    renderer.setViewport(x, y, size, size);
    renderer.setScissor(x, y, size, size);
    renderer.render(this.scene, this.camera);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, canvas.width, canvas.height);
    renderer.setScissor(0, 0, canvas.width, canvas.height);
  }

  // ----- interaction --------------------------------------------------------

  _pick(ev) {
    const r = this.el.getBoundingClientRect();
    const nx = ((ev.clientX - r.left) / r.width) * 2 - 1;
    const ny = -(((ev.clientY - r.top) / r.height) * 2 - 1);
    this.raycaster.setFromCamera({ x: nx, y: ny }, this.camera);
    const hit = this.raycaster.intersectObjects(this.faces, false)[0];
    return hit || null;
  }

  // turn a hit into a snap direction (face / edge / corner)
  _hitDirection(hit) {
    const mesh = hit.object;
    const dir = mesh.userData.dir.clone();
    if (hit.uv) {
      const fu = hit.uv.x * 2 - 1;
      const fv = hit.uv.y * 2 - 1;
      const wx = new THREE.Vector3(1, 0, 0).applyQuaternion(mesh.quaternion);
      const wy = new THREE.Vector3(0, 1, 0).applyQuaternion(mesh.quaternion);
      if (Math.abs(fu) > EDGE_THRESHOLD) dir.addScaledVector(wx, Math.sign(fu));
      if (Math.abs(fv) > EDGE_THRESHOLD) dir.addScaledVector(wy, Math.sign(fv));
    }
    // round to clean integer components, avoid pure ±Z (gimbal)
    dir.set(Math.round(dir.x), Math.round(dir.y), Math.round(dir.z));
    return dir;
  }

  _setHover(mesh) {
    if (this._hovered === mesh) return;
    if (this._hovered) this._hovered.material.color.setHex(0xffffff);
    this._hovered = mesh;
    if (mesh) mesh.material.color.setHex(0x9db8ff);
    this.el.style.cursor = mesh ? 'pointer' : 'grab';
  }

  _bindEvents() {
    const el = this.el;
    let down = null; // { x, y, moved }

    el.addEventListener('pointermove', (ev) => {
      if (down) {
        const dx = ev.clientX - down.x;
        const dy = ev.clientY - down.y;
        if (!down.moved && Math.hypot(dx, dy) > 4) down.moved = true;
        if (down.moved) {
          this.viewer.orbitBy(-(ev.clientX - down.lastX) * 0.012, -(ev.clientY - down.lastY) * 0.012);
          down.lastX = ev.clientX;
          down.lastY = ev.clientY;
          this.el.style.cursor = 'grabbing';
        }
        return;
      }
      const hit = this._pick(ev);
      this._setHover(hit ? hit.object : null);
    });

    el.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      el.setPointerCapture(ev.pointerId);
      down = { x: ev.clientX, y: ev.clientY, lastX: ev.clientX, lastY: ev.clientY, moved: false };
    });

    const end = (ev) => {
      if (!down) return;
      const wasClick = !down.moved;
      down = null;
      try { el.releasePointerCapture(ev.pointerId); } catch (_) {}
      this.el.style.cursor = 'grab';
      if (wasClick) {
        const hit = this._pick(ev);
        if (hit) this.viewer.animateToDirection(this._hitDirection(hit));
      }
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('pointerleave', () => { if (!down) this._setHover(null); });
  }
}
