# Facet — SCAD Studio

A modern, GPU-accelerated front-end for **OpenSCAD**. It runs the *real* OpenSCAD
engine (compiled to WebAssembly) for 100% language compatibility, then puts a
beautiful editor and a hardware-accelerated Three.js / WebGL renderer on top —
the things OpenSCAD's dated OpenGL preview can't do.

![Facet](docs/screenshot.png)

## Install (Windows)

Double-click **`release/Facet Setup 0.1.0.exe`**. It installs Facet **per-user**
(no admin needed) and adds Start Menu / desktop shortcuts. Launch it from the
Start Menu (search "Facet"). Rebuild the installer after code changes with
`npm run dist:win` (output lands in `release/`). The app needs internet on first
launch (the Monaco editor loads from a CDN).

> Unsigned build → Windows SmartScreen may warn "unknown publisher": click
> *More info → Run anyway*. If installing from a script, don't run it under a
> filename containing "Setup"/"Install" — Windows auto-elevates those (UAC), which
> can stall an unattended `/S` install; run a neutrally-named copy instead.

## Run from source (dev)

Double-click **`Facet.bat`** (Windows). It builds the app and opens it in its own
**desktop window** (an Electron app — no browser tab). Keep the small console
window open while you work; closing it closes Facet.

> First launch installs dependencies and downloads Electron once (a minute or
> two). Requires [Node.js](https://nodejs.org). The code editor (Monaco) loads
> from a CDN, so the first launch needs internet.

Other ways to run:

```
npm run app      # build + open the desktop app  (what Facet.bat does)
npm run dev      # run in a browser at http://127.0.0.1:5180 (live reload)
npm run build    # static build into dist/
```

On a locked-down / remote session where Chromium's renderer sandbox can't
start, Facet detects it and relaunches itself without the sandbox; normal
desktops keep the sandbox on. Force software rendering with `FACET_SOFTWARE_GL=1`.

## What it does

- **Real OpenSCAD engine** — OpenSCAD 2025.03 with the Manifold backend, as
  WebAssembly. Every feature your `.scad` uses works (`minkowski`, `hull`,
  `offset`, `linear_extrude`, `rotate_extrude`, …).
- **GPU renderer** — image-based lighting, soft contact shadows, creased-normal
  shading (smooth curves / crisp edges), an edge overlay, and a CAD-style Z-up
  orbit. Far prettier than the stock preview.
- **Live customizer** — the panel on the right is auto-generated from your code's
  OpenSCAD Customizer annotations (`// [0:Full,1:Auto,…]`, `// [0:0.1:1]`,
  sections via `/* [Name] */`). Changing a control rewrites the matching line in
  your code and re-renders. Two-way and non-destructive.
- **Draft vs Full quality** — mirrors OpenSCAD's F5/F6 split:
  - **Draft** (default, live): coarse curves → ~0.2 s renders, editing feels instant.
  - **Full**: your exact `$fa/$fs` tessellation → the precise mesh. On the Manifold
    backend this is usually well under a second too (~0.7 s for the bundled bin —
    Manifold avoids the minute-long CGAL cost the stock app pays). Used for
    **Export STL**. Render progress (elapsed time + a Cancel button) shows in the
    status bar — never a modal overlay, so it can't block or get stuck.
- **Export** — `Export STL` (full quality), `Save .scad`, and a PNG screenshot.
- **Parameter search** — filter the Customizer by name or description.
- **Nav cube** — a CAD-style orientation cube (top-right of the viewport): **drag it to orbit**, or **click a face / edge / corner** to snap to that view with a smooth animated transition.
- **AI assistant** — paste a Claude (Anthropic) or ChatGPT (OpenAI) API key, describe the change in plain English (*"make it a 5×2 bin, twice as tall, 6 compartments, add magnet holes"*), and it rewrites the matching parameters for you. Your key is stored locally and sent only to your chosen provider.

## Keyboard

| Key | Action |
|-----|--------|
| `F` | Fit model to view |
| `W` | Toggle wireframe |
| drag | orbit · right-drag / shift-drag pan · wheel zoom |

## How it's built

```
public/wasm/        OpenSCAD 2025.03 WebAssembly engine (openscad.js + .wasm)
public/models/      the bundled example (gridfinity_bin_generator.scad)
src/engine.js       worker manager — runs the engine off the main thread
src/viewer.js       Three.js scene, STL→mesh, lighting, shadows, edges, animated camera
src/navcube.js      the CAD orientation cube (corner overlay + drag/click interaction)
src/customizer.js   parses OpenSCAD Customizer annotations → live controls
src/ai.js           natural-language → parameter changes (Anthropic / OpenAI)
src/main.js         Monaco editor + orchestration
electron/main.cjs   Electron shell — native window + embedded static file server
```

The engine runs in a module Web Worker (created from a Blob URL), so renders
never block the UI; starting a new render cancels any in-flight one.

## Notes / roadmap

- The editor (Monaco) currently loads from a CDN — vendor it locally for full
  offline use.
- `text()` needs fonts (not bundled yet); add the OpenSCAD fonts pack if you use
  text.
- Runs as a desktop app via Electron (`Facet.bat` / `npm run app`). For a true
  double-click installer `.exe`, add `electron-builder` + a packaging script.

## Credits & license

Facet's own code is MIT-licensed (see [`LICENSE`](LICENSE)). It stands on:

- **[OpenSCAD](https://github.com/openscad/openscad)** (GPL v2+) — the geometry
  engine, via the [openscad-wasm](https://github.com/openscad/openscad-wasm) build.
- **[Three.js](https://threejs.org)** (MIT) — the WebGL renderer.
- **[Monaco Editor](https://microsoft.github.io/monaco-editor/)** (MIT) — the code editor.
- Bundled example model: **gridfinity-rebuilt** by
  [ABDELat](https://makerworld.com/models/4759) (CC BY-NC-SA), based on
  [kennetek/gridfinity-rebuilt-openscad](https://github.com/kennetek/gridfinity-rebuilt-openscad).
