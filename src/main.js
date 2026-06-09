// ============================================================================
// Facet — main.js  ·  application orchestrator
// ============================================================================

import './styles.css';
import { Engine } from './engine.js';
import { Viewer } from './viewer.js';
import { NavCube } from './navcube.js';
import { parseCustomizer, buildPanel, formatLiteral } from './customizer.js';
import { runAI } from './ai.js';

const MONACO_CDN = 'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min';
const MODEL_URL = '/models/gridfinity_bin_generator.scad';

// ---- tiny DOM helpers ------------------------------------------------------
const $ = (sel) => document.querySelector(sel);
const el = {
  editor: $('#editor'),
  canvas: $('#gl'),
  customizer: $('#customizer'),
  search: $('#cz-search'),
  searchClear: $('#cz-search-clear'),
  navcube: $('#navcube'),
  navcubeHome: $('#navcube-home'),
  aiToggle: $('#ai-toggle'),
  aiBody: $('#ai-body'),
  aiProvider: $('#ai-provider'),
  aiKey: $('#ai-key'),
  aiModel: $('#ai-model'),
  aiPrompt: $('#ai-prompt'),
  aiSend: $('#ai-send'),
  aiStatus: $('#ai-status'),
  aiNote: $('#ai-note'),
  fileName: $('#file-name'),
  statusCancel: $('#status-cancel'),
  statusDot: $('#status-dot'),
  statusText: $('#status-text'),
  statusState: $('#status-state'),
  statusTris: $('#status-tris'),
  statusTime: $('#status-time'),
  logDrawer: $('#log-drawer'),
  logBody: $('#log-body'),
};

let editor = null;
let viewer = null;
let engine = null;
let czModel = { sections: [], flat: [] };
let originalSource = '';
let fileName = 'gridfinity_bin_generator.scad';
let quality = 'draft';
let firstFit = true;
let lastLogs = [];

// ===========================================================================
// Monaco bootstrap
// ===========================================================================
function loadMonaco() {
  return new Promise((resolve) => {
    // Cross-origin worker proxy (Monaco's language workers live on the CDN).
    const proxy = URL.createObjectURL(new Blob([`
      self.MonacoEnvironment = { baseUrl: '${MONACO_CDN}/' };
      importScripts('${MONACO_CDN}/vs/base/worker/workerMain.js');
    `], { type: 'text/javascript' }));
    window.MonacoEnvironment = { getWorkerUrl: () => proxy };

    window.require.config({ paths: { vs: `${MONACO_CDN}/vs` } });
    window.require(['vs/editor/editor.main'], () => {
      registerOpenScadLanguage(window.monaco);
      resolve(window.monaco);
    });
  });
}

function registerOpenScadLanguage(monaco) {
  monaco.languages.register({ id: 'openscad' });

  monaco.languages.setMonarchTokensProvider('openscad', {
    keywords: ['module', 'function', 'if', 'else', 'for', 'intersection_for', 'let', 'each', 'true', 'false', 'undef', 'include', 'use', 'echo', 'assert', 'return'],
    builtins: ['cube', 'sphere', 'cylinder', 'polyhedron', 'square', 'circle', 'polygon', 'text', 'translate', 'rotate', 'scale', 'resize', 'mirror', 'multmatrix', 'color', 'offset', 'hull', 'minkowski', 'union', 'difference', 'intersection', 'render', 'children', 'linear_extrude', 'rotate_extrude', 'projection', 'surface', 'import', 'sin', 'cos', 'tan', 'acos', 'asin', 'atan', 'atan2', 'abs', 'ceil', 'floor', 'round', 'exp', 'ln', 'log', 'max', 'min', 'pow', 'sqrt', 'norm', 'cross', 'len', 'concat', 'lookup', 'str', 'chr', 'ord', 'sign', 'rands'],
    tokenizer: {
      root: [
        [/\$[a-zA-Z_]\w*/, 'variable.predefined'],
        [/[a-zA-Z_]\w*(?=\s*\()/, { cases: { '@builtins': 'type.identifier', '@keywords': 'keyword', '@default': 'identifier' } }],
        [/[a-zA-Z_]\w*/, { cases: { '@keywords': 'keyword', '@builtins': 'type.identifier', '@default': 'identifier' } }],
        [/\/\/.*$/, 'comment'],
        [/\/\*/, 'comment', '@comment'],
        [/"/, 'string', '@string'],
        [/-?\d+\.?\d*([eE][-+]?\d+)?/, 'number'],
        [/[{}()\[\]]/, '@brackets'],
        [/[=+\-*/%<>!&|?:]/, 'operator'],
      ],
      comment: [
        [/[^/*]+/, 'comment'],
        [/\*\//, 'comment', '@pop'],
        [/[/*]/, 'comment'],
      ],
      string: [
        [/[^\\"]+/, 'string'],
        [/\\./, 'string.escape'],
        [/"/, 'string', '@pop'],
      ],
    },
  });

  monaco.languages.setLanguageConfiguration('openscad', {
    comments: { lineComment: '//', blockComment: ['/*', '*/'] },
    brackets: [['{', '}'], ['[', ']'], ['(', ')']],
    autoClosingPairs: [
      { open: '{', close: '}' }, { open: '[', close: ']' },
      { open: '(', close: ')' }, { open: '"', close: '"' },
    ],
  });

  monaco.editor.defineTheme('facet-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '5d6675', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'c98fff' },
      { token: 'type.identifier', foreground: '6ce0c8' },
      { token: 'variable.predefined', foreground: 'ffb37a' },
      { token: 'number', foreground: '7fb3ff' },
      { token: 'string', foreground: '9fd28a' },
      { token: 'operator', foreground: '9aa6b6' },
      { token: 'identifier', foreground: 'e6ebf2' },
    ],
    colors: {
      'editor.background': '#14181f',
      'editor.lineHighlightBackground': '#1a2029',
      'editorLineNumber.foreground': '#3a4453',
      'editorLineNumber.activeForeground': '#7f8ba2',
      'editorIndentGuide.background': '#1e2530',
      'editor.selectionBackground': '#2b3b5e',
      'editorCursor.foreground': '#5b8cff',
    },
  });
}

// ===========================================================================
// Rendering
// ===========================================================================
let elapsedTimer = null;
let renderGen = 0; // monotonically increases; only the latest render may touch the UI

const DRAFT_TIMEOUT_MS = 60 * 1000;
const FULL_TIMEOUT_MS = 5 * 60 * 1000;

// Non-blocking render indicator: lives entirely in the status bar so it can
// never cover or "stick" over the viewport. A pulsing dot + (for slow full
// renders) a live elapsed timer and a Cancel button.
function setRendering(label, isFull) {
  el.statusDot.className = 'dot busy';
  el.statusState.classList.remove('has-error', 'clickable');
  el.statusCancel.hidden = !isFull;
  el.statusText.textContent = label + '…';
  clearInterval(elapsedTimer);
  elapsedTimer = null;
  if (isFull) {
    const t0 = performance.now();
    elapsedTimer = setInterval(() => {
      el.statusText.textContent = `${label}… ${((performance.now() - t0) / 1000).toFixed(1)}s`;
    }, 100);
  }
}

function clearRendering() {
  clearInterval(elapsedTimer);
  elapsedTimer = null;
  el.statusCancel.hidden = true;
}

async function doRender(mode) {
  quality = mode;
  const gen = ++renderGen;
  const isFull = mode === 'full';
  setRendering(isFull ? 'Rendering full quality' : 'Rendering', isFull);

  let res;
  try {
    res = await engine.render(editor.getValue(), mode, isFull ? FULL_TIMEOUT_MS : DRAFT_TIMEOUT_MS);
  } catch (err) {
    if (gen !== renderGen) return; // superseded — a newer render owns the UI now
    clearRendering();
    if (err && err.cancelled) {
      el.statusDot.className = 'dot';
      el.statusText.textContent = 'Cancelled';
    } else {
      showError(String((err && err.message) || err), []);
    }
    return;
  }

  if (gen !== renderGen) return; // superseded
  clearRendering();
  lastLogs = res.logs || [];

  if (res.ok && res.stl) {
    const info = viewer.setMeshFromSTL(res.stl);
    if (firstFit) { viewer.setView('iso', false); firstFit = false; console.log('[facet] ready —', info.triangles, 'triangles'); }
    el.statusDot.className = 'dot ok';
    el.statusState.classList.remove('has-error', 'clickable');
    el.statusText.textContent = isFull ? 'Full quality' : 'Draft';
    el.statusTris.textContent = `${info.triangles.toLocaleString()} tris`;
    el.statusTime.textContent = formatMs(res.ms);
  } else {
    showError(res.error || 'Render failed', res.logs || []);
  }
}

function showError(message, logs) {
  clearRendering();
  el.statusDot.className = 'dot err';
  el.statusState.classList.add('has-error', 'clickable');
  el.statusText.textContent = 'Error — click for log';
  el.statusTime.textContent = '';
  lastLogs = logs && logs.length ? logs : [message];
}

function formatMs(ms) {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

// debounced auto-render on edits / customizer changes
let renderTimer = null;
function scheduleRender(delay = 450) {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => doRender(quality), delay);
}

// ===========================================================================
// Customizer ↔ source binding
// ===========================================================================
function rebuildCustomizer() {
  czModel = parseCustomizer(editor.getValue());
  buildPanel(el.customizer, czModel, onCustomizerChange);
  if (el.search && el.search.value) applySearch(el.search.value);
}

// Rewrite a single parameter's value in the source (Monaco), in place.
function writeParamToSource(param, value) {
  const model = editor.getModel();
  const literal = formatLiteral(param, value);
  const re = new RegExp('^(\\s*' + escapeRegex(param.name) + '\\s*=\\s*)([^;]*)(;.*)$');
  for (let ln = 1; ln <= model.getLineCount(); ln++) {
    const text = model.getLineContent(ln);
    const m = text.match(re);
    if (m) {
      const newText = m[1] + literal + m[3];
      if (newText !== text) {
        editor.executeEdits('param', [{
          range: new window.monaco.Range(ln, 1, ln, text.length + 1),
          text: newText,
        }]);
      }
      return true;
    }
  }
  return false;
}

function onCustomizerChange(param, value) {
  writeParamToSource(param, value);
  scheduleRender(quality === 'full' ? 250 : 300);
}

// ----- parameter search ---------------------------------------------------
function applySearch(query) {
  const q = (query || '').trim().toLowerCase();
  el.searchClear.hidden = !q;
  const sections = el.customizer.querySelectorAll('.cz-section');
  sections.forEach((sec) => {
    if (!q) {
      sec.style.display = '';
      sec.querySelectorAll('.cz-field').forEach((f) => { f.style.display = ''; });
      return;
    }
    let any = false;
    sec.querySelectorAll('.cz-field').forEach((f) => {
      const key = (f.querySelector('.key')?.textContent || '').toLowerCase();
      const desc = (f.querySelector('.cz-desc')?.textContent || '').toLowerCase();
      const hit = key.includes(q) || desc.includes(q);
      f.style.display = hit ? '' : 'none';
      if (hit) any = true;
    });
    sec.style.display = any ? '' : 'none';
    if (any) sec.classList.remove('collapsed'); // reveal matches in collapsed sections
  });
}

// ----- AI assistant -------------------------------------------------------
function saveAISettings() {
  try {
    localStorage.setItem('facet.ai', JSON.stringify({
      provider: el.aiProvider.value,
      key: el.aiKey.value,
      model: el.aiModel.value,
    }));
  } catch (_) {}
}

function restoreAISettings() {
  try {
    const s = JSON.parse(localStorage.getItem('facet.ai') || '{}');
    if (s.provider) el.aiProvider.value = s.provider;
    if (s.key) el.aiKey.value = s.key;
    if (s.model) el.aiModel.value = s.model;
  } catch (_) {}
}

function setAIStatus(text, isError) {
  el.aiStatus.textContent = text || '';
  el.aiStatus.classList.toggle('err', !!isError);
}

function coerceValue(param, value) {
  if (param.kind === 'bool') return value === true || value === 'true';
  if (param.kind === 'number') {
    const n = typeof value === 'number' ? value : parseFloat(value);
    return Number.isNaN(n) ? param.value : n;
  }
  return String(value);
}

function applyAIChanges(result) {
  const changes = (result && result.changes) || [];
  let applied = 0;
  for (const ch of changes) {
    const param = czModel.flat.find((p) => p.name === ch.name);
    if (!param || ch.value === undefined || ch.value === null) continue;
    if (writeParamToSource(param, coerceValue(param, ch.value))) applied++;
  }
  if (applied > 0) { rebuildCustomizer(); doRender(quality); }
  return applied;
}

async function onAISend() {
  const provider = el.aiProvider.value;
  const apiKey = el.aiKey.value.trim();
  const model = el.aiModel.value.trim();
  const instruction = el.aiPrompt.value.trim();
  if (!apiKey) { setAIStatus('Enter your API key first.', true); return; }
  if (!instruction) { setAIStatus('Describe what you want.', true); return; }
  if (!czModel.flat.length) { setAIStatus('No parameters to adjust.', true); return; }

  saveAISettings();
  el.aiSend.disabled = true;
  el.aiNote.hidden = true;
  setAIStatus('Thinking…');
  try {
    const result = await runAI({ provider, apiKey, model, instruction, params: czModel.flat });
    const applied = applyAIChanges(result);
    setAIStatus(applied ? `Applied ${applied} change${applied === 1 ? '' : 's'}.` : 'No changes suggested.');
    if (result && result.note) { el.aiNote.textContent = result.note; el.aiNote.hidden = false; }
  } catch (err) {
    setAIStatus(String((err && err.message) || err), true);
  } finally {
    el.aiSend.disabled = false;
  }
}

function escapeRegex(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// ===========================================================================
// Toolbar / actions
// ===========================================================================
function wireUI() {
  // quality segmented control
  document.querySelectorAll('.seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      document.querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('active', x === b));
      doRender(b.dataset.quality);
    });
  });

  // nav cube home button → isometric view
  el.navcubeHome.addEventListener('click', () => viewer.setView('iso'));

  // parameter search
  el.search.addEventListener('input', () => applySearch(el.search.value));
  el.searchClear.addEventListener('click', () => { el.search.value = ''; applySearch(''); el.search.focus(); });

  // AI assistant
  el.aiToggle.addEventListener('click', () => {
    const open = el.aiBody.hidden;
    el.aiBody.hidden = !open;
    el.aiToggle.classList.toggle('open', open);
    el.aiToggle.setAttribute('aria-expanded', String(open));
  });
  el.aiSend.addEventListener('click', onAISend);
  el.aiProvider.addEventListener('change', saveAISettings);
  el.aiKey.addEventListener('change', saveAISettings);
  el.aiModel.addEventListener('change', saveAISettings);
  el.aiPrompt.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') onAISend();
  });

  $('#btn-fit').addEventListener('click', () => viewer.fit());
  const wireBtn = $('#btn-wire');
  wireBtn.addEventListener('click', () => {
    const on = !wireBtn.classList.contains('active');
    wireBtn.classList.toggle('active', on);
    viewer.setWireframe(on);
  });
  const edgeBtn = $('#btn-edges');
  edgeBtn.classList.add('active');
  edgeBtn.addEventListener('click', () => {
    const on = !edgeBtn.classList.contains('active');
    edgeBtn.classList.toggle('active', on);
    viewer.setEdges(on);
  });
  $('#color').addEventListener('input', (e) => viewer.setColor(e.target.value));
  $('#btn-shot').addEventListener('click', saveScreenshot);

  // top bar
  $('#btn-export').addEventListener('click', exportSTL);
  $('#btn-save').addEventListener('click', saveScad);
  $('#open-file').addEventListener('change', openFile);
  $('#btn-format').addEventListener('click', resetExample);
  $('#btn-reparse').addEventListener('click', rebuildCustomizer);

  // log drawer
  el.statusState.addEventListener('click', () => {
    if (!el.statusState.classList.contains('clickable')) return;
    toggleLog(true);
  });
  $('#btn-log-close').addEventListener('click', () => toggleLog(false));
  el.statusCancel.addEventListener('click', () => engine.cancel());

  // keyboard
  window.addEventListener('keydown', (e) => {
    if (e.target.closest('#editor') || e.target.closest('input') || e.target.closest('select')) return;
    if (e.key === 'f' || e.key === 'F') viewer.fit();
    else if (e.key === 'w' || e.key === 'W') wireBtn.click();
  });

  initSplitters();
}

function toggleLog(show) {
  if (show) {
    el.logBody.innerHTML = lastLogs.map((l) =>
      /error|warning|unknown|ignored|can't|cannot|no top|fail/i.test(l)
        ? `<span class="err-line">${escapeHtml(l)}</span>` : escapeHtml(l)
    ).join('\n');
  }
  el.logDrawer.hidden = !show;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportSTL() {
  const gen = ++renderGen;
  setRendering('Rendering for export', true);
  let res;
  try {
    res = await engine.render(editor.getValue(), 'full', FULL_TIMEOUT_MS);
  } catch (err) {
    if (gen !== renderGen) return;
    clearRendering();
    if (err && err.cancelled) { el.statusDot.className = 'dot'; el.statusText.textContent = 'Export cancelled'; }
    else showError(String((err && err.message) || err), []);
    return;
  }
  if (gen !== renderGen) return;
  clearRendering();
  if (res.ok && res.stl) {
    download(new Blob([res.stl], { type: 'model/stl' }), fileName.replace(/\.scad$/i, '') + '.stl');
    el.statusText.textContent = 'Exported STL';
    el.statusDot.className = 'dot ok';
  } else {
    showError(res.error || 'Export failed', res.logs || []);
  }
}

function saveScad() {
  download(new Blob([editor.getValue()], { type: 'text/plain' }), fileName);
}

function saveScreenshot() {
  const data = viewer.screenshot();
  const a = document.createElement('a');
  a.href = data; a.download = fileName.replace(/\.scad$/i, '') + '.png';
  document.body.appendChild(a); a.click(); a.remove();
}

function openFile(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    fileName = file.name;
    el.fileName.textContent = fileName;
    editor.setValue(reader.result);
    firstFit = true;
    rebuildCustomizer();
    doRender('draft');
  };
  reader.readAsText(file);
  e.target.value = '';
}

function resetExample() {
  editor.setValue(originalSource);
  fileName = 'gridfinity_bin_generator.scad';
  el.fileName.textContent = fileName;
  firstFit = true;
  rebuildCustomizer();
  doRender(quality);
}

// resizable splitters
function initSplitters() {
  const layout = $('#layout');
  const left = $('#editor-pane');
  const right = $('#customizer-pane');
  let leftW = 0, rightW = 0;
  const apply = () => { layout.style.gridTemplateColumns = `${leftW}px 6px 1fr 6px ${rightW}px`; };

  const drag = (which) => (e) => {
    e.preventDefault();
    leftW = left.getBoundingClientRect().width;
    rightW = right.getBoundingClientRect().width;
    const startX = e.clientX;
    const l0 = leftW, r0 = rightW;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    const move = (ev) => {
      const dx = ev.clientX - startX;
      if (which === 1) leftW = Math.max(240, Math.min(l0 + dx, layout.clientWidth - rightW - 360));
      else rightW = Math.max(200, Math.min(r0 - dx, layout.clientWidth - leftW - 360));
      apply();
    };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  };
  $('#split-1').addEventListener('mousedown', drag(1));
  $('#split-2').addEventListener('mousedown', drag(2));
}

// ===========================================================================
// Boot
// ===========================================================================
async function boot() {
  const [monaco, sourceResp] = await Promise.all([loadMonaco(), fetch(MODEL_URL)]);
  originalSource = await sourceResp.text();

  editor = monaco.editor.create(el.editor, {
    value: originalSource,
    language: 'openscad',
    theme: 'facet-dark',
    fontSize: 13,
    fontFamily: 'SF Mono, JetBrains Mono, Cascadia Code, Consolas, monospace',
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    smoothScrolling: true,
    automaticLayout: true,
    padding: { top: 12 },
    renderLineHighlight: 'line',
    lineNumbersMinChars: 3,
  });

  viewer = new Viewer(el.canvas);
  viewer.navcube = new NavCube(viewer, el.navcube);
  engine = new Engine();

  rebuildCustomizer();
  wireUI();
  restoreAISettings();

  editor.onDidChangeModelContent(() => scheduleRender(550));

  el.statusText.textContent = 'Ready';
  doRender('draft');
}

boot().catch((err) => {
  el.statusText.textContent = 'Failed to start: ' + (err.message || err);
  el.statusDot.className = 'dot err';
  console.error(err);
});
