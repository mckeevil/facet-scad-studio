// ============================================================================
// Facet — engine.js
// Owns the OpenSCAD WebAssembly worker. The worker code is embedded as a string
// and instantiated from a Blob URL as a *module* worker, which sidesteps the
// bundler's worker transform and lets us import the engine by absolute URL.
//
// Two render modes:
//   draft — coarse curves (-D $fa/$fs) on the Manifold backend → ~0.4s
//   full  — the source's exact tessellation → exact mesh (can be slow)
//
// Only one render runs at a time. Requesting a new render while one is in
// flight terminates the worker (cancelling the old job) and starts fresh.
// ============================================================================

const ENGINE_URL = new URL('/wasm/openscad.js', location.origin).href;

const DRAFT_ARGS = ['-D', '$fa=12', '-D', '$fs=2', '--backend=manifold'];
const FULL_ARGS = ['--backend=manifold'];

function buildWorkerSource() {
  // NOTE: kept as a plain string so no bundler touches it.
  return `
    let factoryPromise = null;
    function getFactory() {
      if (!factoryPromise) {
        factoryPromise = import(${JSON.stringify(ENGINE_URL)}).then(m => m.default);
      }
      return factoryPromise;
    }

    self.onmessage = async (e) => {
      const { id, source, args } = e.data;
      const logs = [];
      const t0 = performance.now();
      try {
        const OpenSCAD = await getFactory();
        const instance = await OpenSCAD({
          noInitialRun: true,
          print: (s) => logs.push(s),
          printErr: (s) => logs.push(s),
        });
        instance.FS.writeFile('/input.scad', source);

        const argv = ['/input.scad'].concat(args || [], ['--export-format=binstl', '-o', '/out.stl']);
        let exit = 0;
        try { instance.callMain(argv); }
        catch (err) {
          if (err && typeof err.status === 'number') exit = err.status;
          else throw err;
        }

        let stl = null;
        try {
          const data = instance.FS.readFile('/out.stl');
          if (data && data.length > 0) stl = data.slice().buffer;
        } catch (_) {}

        const ms = performance.now() - t0;
        if (stl) {
          self.postMessage({ id, ok: true, stl, logs, ms, exit }, [stl]);
        } else {
          self.postMessage({ id, ok: false, error: 'No geometry produced', logs, ms, exit });
        }
      } catch (err) {
        self.postMessage({ id, ok: false, error: String((err && err.message) || err), logs, ms: performance.now() - t0 });
      }
    };
  `;
}

export class Engine {
  constructor() {
    this._worker = null;
    this._blobUrl = null;
    this._pending = null;      // { id, resolve, reject }
    this._seq = 0;
    this._ready = false;
    this.onStart = null;       // () => void
  }

  _spawn() {
    if (this._blobUrl) URL.revokeObjectURL(this._blobUrl);
    this._blobUrl = URL.createObjectURL(new Blob([buildWorkerSource()], { type: 'text/javascript' }));
    this._worker = new Worker(this._blobUrl, { type: 'module' });
    this._worker.onmessage = (e) => this._onMessage(e.data);
    this._worker.onerror = (e) => {
      const p = this._takePending();
      if (p) p.reject(new Error('Worker error: ' + (e.message || 'unknown')));
    };
  }

  // Detach the current pending request and clear its watchdog timer.
  _takePending() {
    const p = this._pending;
    this._pending = null;
    if (p && p.timer) clearTimeout(p.timer);
    return p;
  }

  _onMessage(data) {
    const p = this._pending;
    if (!p || data.id !== p.id) return;
    this._takePending();
    this._ready = true;
    p.resolve(data);
  }

  /**
   * Render SCAD source. mode: 'draft' | 'full'. maxMs > 0 installs a watchdog
   * that terminates a hung or dead worker, so a render can never stick forever.
   * Returns { ok, stl?, logs, ms, exit?, error? }.
   */
  render(source, mode = 'draft', maxMs = 0) {
    // Supersede any in-flight render by killing the worker.
    const prev = this._takePending();
    if (prev) {
      if (this._worker) { this._worker.terminate(); this._worker = null; }
      prev.reject(Object.assign(new Error('cancelled'), { cancelled: true }));
    }
    if (!this._worker) this._spawn();
    if (this.onStart) this.onStart();

    const id = ++this._seq;
    const args = mode === 'full' ? FULL_ARGS : DRAFT_ARGS;
    return new Promise((resolve, reject) => {
      const pending = { id, resolve, reject, timer: null };
      if (maxMs > 0) {
        pending.timer = setTimeout(() => {
          if (this._pending && this._pending.id === id) {
            this._pending = null;
            if (this._worker) { this._worker.terminate(); this._worker = null; }
            reject(Object.assign(new Error('Render timed out after ' + Math.round(maxMs / 1000) + 's'), { timeout: true }));
          }
        }, maxMs);
      }
      this._pending = pending;
      this._worker.postMessage({ id, source, args });
    });
  }

  // Explicit user cancel — kill the worker and reject the in-flight render.
  cancel() {
    const p = this._takePending();
    if (!p) return false;
    if (this._worker) { this._worker.terminate(); this._worker = null; }
    p.reject(Object.assign(new Error('cancelled'), { cancelled: true }));
    return true;
  }

  get busy() { return !!this._pending; }
}
