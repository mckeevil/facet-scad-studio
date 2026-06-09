// ============================================================================
// Facet — customizer.js
// Parses the OpenSCAD "Customizer" annotation format out of the source and
// builds live controls. Supported annotations (matching OpenSCAD):
//   name = 5;   // [0:10]            → slider (min:max)
//   name = 5;   // [0:0.5:10]        → slider (min:step:max)
//   name = 2;   // [0,1,2,3]         → dropdown
//   name = 1;   // [0:Off, 1:On]     → labeled dropdown
//   name = true;                     → toggle
//   name = 3;                        → number field
//   name = "x";                      → text field
// Sections come from  /* [Section Name] */ ;  /* [Hidden] */ hides its block.
// $-prefixed specials and non-literal expressions are skipped.
// ============================================================================

function parseLiteral(rhs) {
  rhs = rhs.trim();
  if (rhs === 'true') return { kind: 'bool', value: true };
  if (rhs === 'false') return { kind: 'bool', value: false };
  if (/^-?(\d+\.?\d*|\.\d+)$/.test(rhs)) return { kind: 'number', value: parseFloat(rhs) };
  if (/^".*"$/.test(rhs)) return { kind: 'string', value: rhs.slice(1, -1) };
  return null; // expression / vector / call — not a customizer control
}

function splitTopLevel(str, sep) {
  // split on `sep` ignoring nothing fancy (annotations here are flat)
  return str.split(sep);
}

function parseAnnotation(ann, literalKind) {
  // ann is the raw trailing comment, e.g. "// [0:Full,1:Auto]" or "// desc"
  const m = ann.match(/\[(.*)\]/);
  if (!m) return null;
  const inside = m[1].trim();
  if (inside === '') return null;

  if (inside.includes(',')) {
    // dropdown (plain or labeled)
    const options = splitTopLevel(inside, ',').map((item) => {
      const t = item.trim();
      const ci = t.indexOf(':');
      let value = t, label = t;
      if (ci >= 0) { value = t.slice(0, ci).trim(); label = t.slice(ci + 1).trim(); }
      const num = parseFloat(value);
      const typed = (literalKind === 'number' && !Number.isNaN(num) && /^-?(\d+\.?\d*|\.\d+)$/.test(value)) ? num : value;
      return { value: typed, label };
    });
    return { type: 'select', options };
  }

  if (inside.includes(':')) {
    const parts = inside.split(':').map((s) => parseFloat(s.trim()));
    if (parts.length === 3 && parts.every((n) => !Number.isNaN(n))) {
      return { type: 'range', min: parts[0], step: parts[1], max: parts[2] };
    }
    if (parts.length === 2 && parts.every((n) => !Number.isNaN(n))) {
      const [min, max] = parts;
      const step = Number.isInteger(min) && Number.isInteger(max) ? 1 : (max - min) / 100;
      return { type: 'range', min, step, max };
    }
  }
  return null;
}

export function parseCustomizer(source) {
  const lines = source.split('\n');
  const sectionsMap = new Map();
  const order = [];
  const flat = [];
  let section = 'Parameters';
  let hidden = false;
  let pendingDesc = null;

  const ensureSection = (name) => {
    if (!sectionsMap.has(name)) { sectionsMap.set(name, { name, params: [] }); order.push(name); }
    return sectionsMap.get(name);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    const sm = trimmed.match(/^\/\*\s*\[(.+?)\]\s*\*\/$/);
    if (sm) {
      const name = sm[1].trim();
      hidden = name.toLowerCase() === 'hidden';
      section = name;
      pendingDesc = null;
      continue;
    }

    if (/^(module|function)\b/.test(trimmed)) break; // code begins

    // description comment (but not an annotation-only line)
    if (trimmed.startsWith('//') && !trimmed.startsWith('//[') && !trimmed.startsWith('// [')) {
      pendingDesc = trimmed.replace(/^\/\/\s?/, '').trim();
      continue;
    }

    const am = line.match(/^\s*([A-Za-z_]\w*)\s*=\s*(.+?);\s*(\/\/.*)?$/);
    if (am) {
      const name = am[1];
      const lit = parseLiteral(am[2]);
      const ann = am[3] || '';
      if (!lit || hidden) { pendingDesc = null; continue; }

      const widget = parseAnnotation(ann, lit.kind) || { type: lit.kind === 'bool' ? 'bool' : lit.kind === 'string' ? 'string' : 'number' };

      const param = {
        name,
        kind: lit.kind,
        value: lit.value,
        desc: pendingDesc || '',
        line: i,
        ...widget,
      };
      ensureSection(section).params.push(param);
      flat.push(param);
      pendingDesc = null;
      continue;
    }

    if (trimmed !== '') pendingDesc = null;
  }

  const sections = order.map((n) => sectionsMap.get(n)).filter((s) => s.params.length);
  return { sections, flat };
}

export function formatLiteral(param, value) {
  if (param.kind === 'bool') return value ? 'true' : 'false';
  if (param.kind === 'string') return '"' + String(value) + '"';
  return String(value);
}

// --------------------------------------------------------------------------
// DOM rendering
// --------------------------------------------------------------------------

export function buildPanel(container, model, onChange) {
  container.innerHTML = '';

  if (!model.sections.length) {
    container.innerHTML = '<div class="cz-empty">No customizer parameters found.<br>Add <code>/* [Section] */</code> headers and annotated variables to your code, OpenSCAD-style.</div>';
    return;
  }

  for (const section of model.sections) {
    const sec = document.createElement('div');
    sec.className = 'cz-section';

    const head = document.createElement('div');
    head.className = 'cz-section-head';
    head.innerHTML = `<span class="caret">▼</span><span class="name">${escapeHtml(section.name)}</span>`;
    head.addEventListener('click', () => sec.classList.toggle('collapsed'));
    sec.appendChild(head);

    const body = document.createElement('div');
    body.className = 'cz-section-body';
    for (const param of section.params) body.appendChild(buildField(param, onChange));
    sec.appendChild(body);

    container.appendChild(sec);
  }
}

function buildField(param, onChange) {
  const field = document.createElement('div');
  field.className = 'cz-field';

  const labelRow = document.createElement('div');
  labelRow.className = 'cz-field-label';
  const key = document.createElement('span');
  key.className = 'key';
  key.textContent = param.name;
  labelRow.appendChild(key);

  const valEl = document.createElement('span');
  valEl.className = 'val';
  labelRow.appendChild(valEl);

  // checkbox renders its own row; others get the label row
  if (param.type !== 'bool') field.appendChild(labelRow);

  if (param.desc) {
    const d = document.createElement('div');
    d.className = 'cz-desc';
    d.textContent = param.desc;
    field.appendChild(d);
  }

  const commit = (v) => { param.value = v; onChange(param, v); };

  if (param.type === 'range') {
    valEl.textContent = fmtNum(param.value);
    const input = document.createElement('input');
    input.type = 'range';
    input.className = 'cz-range';
    input.min = param.min; input.max = param.max; input.step = param.step || 'any';
    input.value = param.value;
    input.addEventListener('input', () => { valEl.textContent = fmtNum(parseFloat(input.value)); });
    input.addEventListener('change', () => commit(parseFloat(input.value)));
    field.appendChild(input);
  } else if (param.type === 'select') {
    valEl.textContent = '';
    const sel = document.createElement('select');
    sel.className = 'cz-select';
    for (const opt of param.options) {
      const o = document.createElement('option');
      o.value = String(opt.value);
      o.textContent = opt.label;
      if (String(opt.value) === String(param.value)) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener('change', () => {
      const opt = param.options.find((o) => String(o.value) === sel.value);
      commit(opt ? opt.value : sel.value);
    });
    field.appendChild(sel);
  } else if (param.type === 'bool') {
    const wrap = document.createElement('label');
    wrap.className = 'cz-check';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = !!param.value;
    const sw = document.createElement('span'); sw.className = 'cz-switch';
    const txt = document.createElement('span'); txt.className = 'key'; txt.textContent = param.name;
    input.addEventListener('change', () => commit(input.checked));
    wrap.appendChild(input); wrap.appendChild(sw); wrap.appendChild(txt);
    field.appendChild(wrap);
    if (param.desc) field.querySelector('.cz-desc')?.remove(); // desc already added above bool? keep simple
  } else if (param.type === 'string') {
    valEl.textContent = '';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'cz-input';
    input.value = param.value;
    input.addEventListener('change', () => commit(input.value));
    field.appendChild(input);
  } else {
    // number
    valEl.textContent = fmtNum(param.value);
    const input = document.createElement('input');
    input.type = 'number';
    input.className = 'cz-input';
    input.value = param.value;
    input.step = Number.isInteger(param.value) ? 1 : 'any';
    input.addEventListener('change', () => {
      const v = parseFloat(input.value);
      if (!Number.isNaN(v)) { valEl.textContent = fmtNum(v); commit(v); }
    });
    field.appendChild(input);
  }

  return field;
}

function fmtNum(n) {
  if (Number.isInteger(n)) return String(n);
  return String(Math.round(n * 1000) / 1000);
}

function escapeHtml(s) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
