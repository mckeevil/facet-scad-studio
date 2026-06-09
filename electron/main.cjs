// ============================================================================
// Facet — Electron main process
// Runs the built web app (dist/) inside a native window. A tiny embedded static
// HTTP server serves dist/ on a random localhost port so the app's absolute
// URLs (/wasm/openscad.js, /models/*, the Blob worker importing the engine, the
// WASM binary) resolve exactly as they do in a browser — no file:// quirks.
// ============================================================================

const { app, BrowserWindow, Menu, shell } = require('electron');
const http = require('http');
const fs = require('fs');
const path = require('path');

// GPU resiliency. Keep hardware acceleration on capable machines (this is a GPU
// renderer), but survive locked-down / remote sessions where the sandboxed GPU
// process can't launch, and permit software WebGL as a last resort so the
// viewport is never black. Set FACET_SOFTWARE_GL=1 to force software rendering.
const noSandbox = process.env.FACET_NO_SANDBOX === '1';
app.commandLine.appendSwitch('disable-gpu-sandbox');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
if (noSandbox) app.commandLine.appendSwitch('no-sandbox');
if (process.env.FACET_SOFTWARE_GL === '1') app.disableHardwareAcceleration();

const DIST = path.join(__dirname, '..', 'dist');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.scad': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.map': 'application/json',
};

function startServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let pathname;
      try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); }
      catch { pathname = '/'; }
      if (pathname === '/') pathname = '/index.html';

      const filePath = path.normalize(path.join(DIST, pathname));
      if (!filePath.startsWith(DIST)) { res.writeHead(403); res.end('Forbidden'); return; }

      fs.readFile(filePath, (err, data) => {
        if (err) {
          // single-page fallback
          fs.readFile(path.join(DIST, 'index.html'), (e2, idx) => {
            if (e2) { res.writeHead(404); res.end('Not found'); }
            else { res.writeHead(200, { 'Content-Type': MIME['.html'] }); res.end(idx); }
          });
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
        res.end(data);
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

let win = null;

async function createWindow() {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    console.error('[facet] dist/ not found — run "npm run build" first.');
  }

  let server;
  try {
    server = await startServer();
  } catch (e) {
    console.error('[facet] failed to start local server:', e);
    app.quit();
    return;
  }
  const port = server.address().port;
  console.log('[facet] serving dist/ on http://127.0.0.1:' + port);

  win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 940,
    minHeight: 600,
    backgroundColor: '#0b0d11',
    title: 'Facet — SCAD Studio',
    autoHideMenuBar: true,
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  Menu.setApplicationMenu(null);

  win.once('ready-to-show', () => win.show());

  // surface renderer logs / load failures to the console for diagnostics
  // (Electron's console-message arg shape varies by version — handle both)
  win.webContents.on('console-message', (event) => {
    console.log('[renderer]', event && event.message !== undefined ? event.message : '');
  });
  win.webContents.on('did-finish-load', () => console.log('[facet] did-finish-load'));
  win.webContents.on('did-fail-load', (_e, code, desc, url) => console.error('[facet] did-fail-load', code, desc, url));
  win.webContents.on('render-process-gone', (_e, details) => {
    console.error('[facet] render-process-gone', JSON.stringify(details));
    // Some locked-down / remote sessions can't initialise the renderer sandbox
    // (reason: "launch-failed"). Relaunch once without the sandbox so the app
    // still runs there; normal desktops keep the sandbox on.
    if (details && details.reason === 'launch-failed' && !noSandbox) {
      console.log('[facet] renderer sandbox unavailable — relaunching without sandbox');
      app.relaunch({ env: Object.assign({}, process.env, { FACET_NO_SANDBOX: '1' }) });
      app.exit(0);
    }
  });

  // F12 toggles devtools, Ctrl/Cmd+R reloads
  win.webContents.on('before-input-event', (_event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F12') win.webContents.toggleDevTools();
    else if ((input.control || input.meta) && input.key.toLowerCase() === 'r') win.reload();
  });

  // open external links (the model's makerworld/github URLs) in the system browser
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });

  win.loadURL('http://127.0.0.1:' + port + '/');
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
