// ============================================================================
// Facet — ai.js
// Natural-language → parameter changes. The user supplies their own API key
// (Claude/Anthropic or ChatGPT/OpenAI); we send the current customizer
// parameters plus the instruction and force a structured tool/function call
// that returns the parameters to change. Called directly from the renderer
// (Anthropic via the dangerous-direct-browser-access header; OpenAI via CORS).
// ============================================================================

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';

export const DEFAULT_MODELS = {
  anthropic: 'claude-opus-4-8',
  openai: 'gpt-4o',
};

const TOOL_NAME = 'set_parameters';
const TOOL_DESC = 'Apply changes to the OpenSCAD model parameters to satisfy the user request.';

const SCHEMA = {
  type: 'object',
  properties: {
    changes: {
      type: 'array',
      description: 'The parameters to change. Omit any parameter that should stay the same.',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Exact parameter name.' },
          value: {
            type: ['number', 'string', 'boolean'],
            description: 'The new value for this parameter.',
          },
        },
        required: ['name', 'value'],
      },
    },
    note: { type: 'string', description: 'One short sentence describing what you changed.' },
  },
  required: ['changes'],
};

function systemPrompt() {
  return [
    'You adjust the parameters of an OpenSCAD model from a natural-language request.',
    'You are given the current parameters — each with its name, current value, type, and either an allowed numeric range or a fixed set of options — and a user instruction.',
    'Decide the new values and return only the parameters that should change. Rules:',
    '- range parameters: choose a number within [min, max]; respect the step where it makes sense.',
    '- option / dropdown parameters: choose exactly one of the listed option values.',
    '- boolean parameters: true or false.',
    '- number parameters: any number; keep it an integer when the current value is an integer.',
    'Never invent parameter names — use the exact names given. Keep "note" to one short sentence.',
  ].join('\n');
}

function paramsContext(params) {
  return params
    .map((p) => {
      let spec = `type=${p.type}`;
      if (p.type === 'range') spec += `, min=${p.min}, max=${p.max}, step=${p.step}`;
      if (p.type === 'select') {
        const opts = p.options
          .map((o) => JSON.stringify(o.value) + (o.label && o.label !== String(o.value) ? ` (${o.label})` : ''))
          .join(', ');
        spec += `, options=[${opts}]`;
      }
      return `- ${p.name} = ${JSON.stringify(p.value)} (${spec})${p.desc ? ' — ' + p.desc : ''}`;
    })
    .join('\n');
}

export async function runAI({ provider, apiKey, model, instruction, params }) {
  const sys = systemPrompt();
  const userMsg = `Current parameters:\n${paramsContext(params)}\n\nRequest: ${instruction}`;
  if (provider === 'openai') {
    return callOpenAI({ apiKey, model: model || DEFAULT_MODELS.openai, sys, userMsg });
  }
  return callAnthropic({ apiKey, model: model || DEFAULT_MODELS.anthropic, sys, userMsg });
}

async function callAnthropic({ apiKey, model, sys, userMsg }) {
  const res = await fetch(ANTHROPIC_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model,
      max_tokens: 4096,
      system: sys,
      tools: [{ name: TOOL_NAME, description: TOOL_DESC, input_schema: SCHEMA }],
      tool_choice: { type: 'tool', name: TOOL_NAME },
      messages: [{ role: 'user', content: userMsg }],
    }),
  });
  if (!res.ok) throw new Error(await errorText(res));
  const data = await res.json();
  const block = (data.content || []).find((b) => b.type === 'tool_use');
  if (!block) throw new Error('Claude did not return a structured result.');
  return block.input;
}

async function callOpenAI({ apiKey, model, sys, userMsg }) {
  const res = await fetch(OPENAI_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + apiKey,
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: sys },
        { role: 'user', content: userMsg },
      ],
      tools: [{ type: 'function', function: { name: TOOL_NAME, description: TOOL_DESC, parameters: SCHEMA } }],
      tool_choice: { type: 'function', function: { name: TOOL_NAME } },
    }),
  });
  if (!res.ok) throw new Error(await errorText(res));
  const data = await res.json();
  const call = data.choices && data.choices[0] && data.choices[0].message
    && data.choices[0].message.tool_calls && data.choices[0].message.tool_calls[0];
  if (!call) throw new Error('The model did not return a structured result.');
  return JSON.parse(call.function.arguments);
}

async function errorText(res) {
  let detail = '';
  try {
    const j = await res.json();
    detail = (j.error && (j.error.message || j.error.type)) || JSON.stringify(j);
  } catch (_) {
    try { detail = await res.text(); } catch (__) {}
  }
  return `${res.status} ${res.statusText}${detail ? ' — ' + detail : ''}`;
}
