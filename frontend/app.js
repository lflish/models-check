// app.js - Model Check 前端 (vanilla JS, 无构建步骤)

const API = '';
const $ = (sel, el = document) => el.querySelector(sel);
const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstChild; };

const MODEL_TAGS = [
  'claude', 'gpt', 'o1', 'o3', 'gemini', 'deepseek', 'qwen', 'kimi', 'llama', 'mistral',
];

// theme
function getTheme() { return localStorage.getItem('mc-theme') || 'light'; }
function setTheme(t) { localStorage.setItem('mc-theme', t); document.documentElement.className = t; }
setTheme(getTheme());

const state = {
  tab: 'test',            // test | providers | pricing | history
  providers: [],
  selectedProvider: '',
  filterKw: '',
  filterTags: [],         // multi-select model filter tags
  showAll: false,
  concurrency: 5,
  timeout: 30,
  running: false,
  results: [],            // live test results
  summary: null,
  total: 0,
  pricing: {},
  builtinPricing: [],
  runs: [],
  runDetail: null,
};

// ---------------- API helpers ----------------
async function api(path, opts = {}) {
  const res = await fetch(API + path, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(err.detail || res.statusText);
  }
  return res.status === 204 ? null : res.json();
}

// ---------------- formatters ----------------
const fmtCost = (c) => c == null ? '—' : '$' + c.toFixed(6);
const fmtCostSum = (c) => '$' + (c || 0).toFixed(5);
const fmtLatency = (s, status) => status === 'timeout' ? `>${Math.round(s)}s` : s ? `${s.toFixed(2)}s` : '—';
const fmtNum = (n) => (n || 0).toLocaleString();
const fmtTime = (ts) => new Date(ts * 1000).toLocaleString('zh-CN', { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit' });

function statusBadge(status, priced) {
  const map = {
    ok: ['badge-ok', '✓ OK'],
    fail: ['badge-fail', '✗ FAIL'],
    timeout: ['badge-timeout', '⚠ TIMEOUT'],
    pending: ['badge-pending', '· 等待'],
  };
  const [cls, label] = map[status] || map.pending;
  return `<span class="badge ${cls}">${label}</span>`;
}

function toast(msg, type = 'info') {
  const colors = { info: '#6366f1', error: '#ef4444', success: '#22c55e' };
  const el = h(`<div style="position:fixed;bottom:24px;right:24px;z-index:99;padding:12px 18px;border-radius:12px;
    background:${colors[type]};color:white;font-size:14px;font-weight:500;box-shadow:0 8px 30px rgba(0,0,0,.4);
    animation:fadeIn .2s ease;max-width:380px">${msg}</div>`);
  document.body.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; setTimeout(() => el.remove(), 300); }, 3200);
}

// ---------------- main render ----------------
function render() {
  const app = $('#app');
  app.innerHTML = '';
  app.appendChild(renderHeader());
  const main = h('<main class="max-w-6xl mx-auto px-5 pb-20"></main>');
  if (state.tab === 'test') main.appendChild(renderTestTab());
  else if (state.tab === 'providers') main.appendChild(renderProvidersTab());
  else if (state.tab === 'pricing') main.appendChild(renderPricingTab());
  else if (state.tab === 'history') main.appendChild(renderHistoryTab());
  app.appendChild(main);
}

function renderHeader() {
  const tabs = [
    ['test', '连通性测试', '⚡'],
    ['providers', '供应商', '🔌'],
    ['pricing', '定价', '💰'],
    ['history', '历史', '📊'],
  ];
  const el = h(`
    <header class="sticky top-0 z-30 glass mb-7">
      <div class="max-w-6xl mx-auto px-5 py-3.5 flex items-center justify-between gap-4">
        <div class="flex items-center gap-3">
          <div style="width:36px;height:36px;border-radius:10px;background:var(--accent);
            display:grid;place-items:center;font-size:18px">🛰️</div>
          <div>
            <div class="font-semibold leading-tight" style="color:var(--text-primary)">Model Check</div>
            <div class="text-xs leading-tight" style="color:var(--text-muted)">批量模型连通性 · 费用测算</div>
          </div>
        </div>
        <div class="flex items-center gap-2">
          <nav class="flex gap-1"></nav>
          <button class="btn btn-ghost" id="btn-theme" style="padding:6px 10px;font-size:16px" title="切换主题">${getTheme() === 'dark' ? '☀️' : '🌙'}</button>
        </div>
      </div>
    </header>`);
  const nav = $('nav', el);
  tabs.forEach(([key, label, icon]) => {
    const t = h(`<div class="tab ${state.tab === key ? 'tab-active' : ''}">${icon} ${label}</div>`);
    t.onclick = async () => {
      state.tab = key;
      state.runDetail = null;
      render();
      if (key === 'history') { await loadRuns(); render(); }
      if (key === 'pricing') { await loadPricing(); render(); }
    };
    nav.appendChild(t);
  });
  $('#btn-theme', el).onclick = () => {
    const next = getTheme() === 'dark' ? 'light' : 'dark';
    setTheme(next);
    render();
  };
  return el;
}

window.render = render;

// ---------------- TEST TAB ----------------
function renderTestTab() {
  const wrap = h('<div class="fade-in space-y-5"></div>');

  // control card
  const ctrl = h(`
    <div class="card p-5">
      <div class="space-y-4">
        <div>
          <label class="block text-xs font-medium mb-2" style="color:var(--text-secondary)">供应商</label>
          <select class="input" id="sel-provider"></select>
        </div>
        <div>
          <label class="block text-xs font-medium mb-2" style="color:var(--text-secondary)">模型筛选 <span style="color:var(--text-muted)">(多选, 不选 = 全部 chat 模型)</span></label>
          <div class="flex flex-wrap gap-2" id="filter-tags"></div>
        </div>
        <div class="flex items-center gap-4 pt-2" style="border-top:1px solid var(--border)">
          <label class="flex items-center gap-2 text-xs cursor-pointer" style="color:var(--text-secondary)">
            <input type="checkbox" id="chk-all" ${state.showAll ? 'checked' : ''} style="accent-color:var(--accent);width:14px;height:14px">
            包含非 chat 模型
          </label>
          <div class="flex items-center gap-2 text-xs" style="color:var(--text-secondary)">
            并发 <input type="number" id="inp-conc" value="${state.concurrency}" min="1" max="50" class="input" style="width:52px;padding:4px 6px;font-size:12px">
          </div>
          <div class="flex items-center gap-2 text-xs" style="color:var(--text-secondary)">
            超时 <input type="number" id="inp-timeout" value="${state.timeout}" min="1" max="120" class="input" style="width:52px;padding:4px 6px;font-size:12px">s
          </div>
          <div class="flex gap-2 ml-auto">
            <button class="btn btn-ghost" id="btn-listmodels" style="font-size:12px;padding:5px 10px">预览</button>
            <button class="btn btn-primary" id="btn-run" style="padding:6px 16px">开始测试</button>
          </div>
        </div>
      </div>
    </div>`);
  wrap.appendChild(ctrl);

  // fill filter tags (multi-select)
  const tagsWrap = $('#filter-tags', ctrl);
  MODEL_TAGS.forEach(tag => {
    const active = state.filterTags.includes(tag);
    const el = h(`<div class="tag-filter ${active ? 'tag-active' : ''}">${tag}</div>`);
    el.onclick = () => {
      const idx = state.filterTags.indexOf(tag);
      if (idx >= 0) state.filterTags.splice(idx, 1);
      else state.filterTags.push(tag);
      state.filterKw = state.filterTags.join(',');
      render();
    };
    tagsWrap.appendChild(el);
  });

  // fill provider select
  const sel = $('#sel-provider', ctrl);
  if (state.providers.length === 0) {
    sel.appendChild(h('<option value="">无供应商,请先在「供应商」页添加</option>'));
  } else {
    state.providers.forEach(p => {
      const opt = h(`<option value="${p.name}">${p.name} — ${p.base_url}</option>`);
      if (p.name === state.selectedProvider) opt.selected = true;
      sel.appendChild(opt);
    });
    if (!state.selectedProvider) state.selectedProvider = state.providers[0].name;
  }
  sel.onchange = () => { state.selectedProvider = sel.value; };
  $('#chk-all', ctrl).onchange = (e) => state.showAll = e.target.checked;
  $('#inp-conc', ctrl).oninput = (e) => state.concurrency = +e.target.value;
  $('#inp-timeout', ctrl).oninput = (e) => state.timeout = +e.target.value;
  $('#btn-run', ctrl).onclick = startTest;
  $('#btn-run', ctrl).disabled = state.running || state.providers.length === 0;
  if (state.running) $('#btn-run', ctrl).innerHTML = '<span class="spin" style="display:inline-block">◌</span> 测试中…';
  $('#btn-listmodels', ctrl).onclick = previewModels;

  // summary stats
  if (state.summary || state.running) wrap.appendChild(renderSummary());

  // results table
  if (state.results.length > 0 || state.running) wrap.appendChild(renderResultsTable());

  return wrap;
}

function renderSummary() {
  const s = state.summary || {};
  const done = state.results.length;
  const ok = state.results.filter(r => r.status === 'ok').length;
  const fail = state.results.filter(r => r.status === 'fail').length;
  const timeout = state.results.filter(r => r.status === 'timeout').length;
  const cost = state.results.reduce((a, r) => a + (r.cost || 0), 0);
  const tokens = state.results.reduce((a, r) => a + (r.total_tokens || 0), 0);
  const grid = h(`
    <div class="grid grid-cols-2 md:grid-cols-5 gap-3 fade-in">
      <div class="stat-card" style="background:rgba(99,102,241,.06)">
        <div class="text-xs text-slate-400">进度</div>
        <div class="text-2xl font-semibold text-white mt-1" data-stat="progress">${done}<span class="text-slate-500 text-base">/${state.total || done}</span></div>
      </div>
      <div class="stat-card" style="background:rgba(34,197,94,.06)">
        <div class="text-xs text-slate-400">连通</div>
        <div class="text-2xl font-semibold text-green-400 mt-1" data-stat="ok">${ok}</div>
      </div>
      <div class="stat-card" style="background:rgba(239,68,68,.06)">
        <div class="text-xs text-slate-400">失败</div>
        <div class="text-2xl font-semibold text-red-400 mt-1" data-stat="fail">${fail + timeout}</div>
      </div>
      <div class="stat-card" style="background:rgba(234,179,8,.06)">
        <div class="text-xs text-slate-400">Token 消耗</div>
        <div class="text-2xl font-semibold text-amber-300 mt-1" data-stat="tokens">${fmtNum(tokens)}</div>
      </div>
      <div class="stat-card" style="background:rgba(129,140,248,.06)">
        <div class="text-xs text-slate-400">本次费用</div>
        <div class="text-2xl font-semibold text-indigo-300 mt-1" data-stat="cost">${fmtCostSum(cost)}</div>
      </div>
    </div>`);
  return grid;
}

function renderResultsTable() {
  const rows = [...state.results].sort((a, b) => {
    const order = { ok: 0, fail: 1, timeout: 2 };
    return (order[a.status] - order[b.status]) || a.model.localeCompare(b.model);
  });
  const card = h(`
    <div class="card overflow-hidden fade-in">
      <div class="overflow-x-auto">
        <table class="results w-full text-sm">
          <thead>
            <tr class="text-left text-xs text-slate-500 uppercase tracking-wider" style="background:rgba(0,0,0,.2)">
              <th>模型</th><th>状态</th><th class="text-right">延迟</th>
              <th class="text-right">Prompt</th><th class="text-right">Completion</th>
              <th class="text-right">费用</th><th>错误信息</th>
            </tr>
          </thead>
          <tbody></tbody>
        </table>
      </div>
    </div>`);
  const tbody = $('tbody', card);
  rows.forEach(r => {
    const priceTag = r.status === 'ok' && !r.priced
      ? '<span class="text-slate-600 text-xs" title="未匹配到定价">未知</span>'
      : fmtCost(r.cost);
    const tr = h(`<tr>
      <td class="font-mono text-slate-200" style="max-width:280px"><div class="truncate" title="${r.model}">${r.model}</div></td>
      <td>${statusBadge(r.status, r.priced)}</td>
      <td class="text-right text-slate-400 font-mono">${fmtLatency(r.latency, r.status)}</td>
      <td class="text-right text-slate-500 font-mono">${r.prompt_tokens || '—'}</td>
      <td class="text-right text-slate-500 font-mono">${r.completion_tokens || '—'}</td>
      <td class="text-right font-mono ${r.priced ? 'text-indigo-300' : 'text-slate-600'}">${priceTag}</td>
      <td class="text-red-400/80 text-xs" style="max-width:240px"><div class="truncate" title="${(r.error||'').replace(/"/g,'&quot;')}">${r.error || ''}</div></td>
    </tr>`);
    tbody.appendChild(tr);
  });
  return card;
}

// ---------------- streaming test ----------------
async function startTest() {
  if (!state.selectedProvider) { toast('请先选择供应商', 'error'); return; }
  state.running = true;
  state.results = [];
  state.summary = null;
  state.total = 0;
  render();

  try {
    const res = await fetch(API + '/api/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider_name: state.selectedProvider,
        filter_kw: state.filterKw,
        show_all: state.showAll,
        concurrency: state.concurrency,
        timeout: state.timeout,
      }),
    });
    if (!res.ok) throw new Error('请求失败: ' + res.status);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split('\n\n');
      buf = parts.pop();
      for (const part of parts) {
        const line = part.trim();
        if (!line.startsWith('data:')) continue;
        const data = JSON.parse(line.slice(5).trim());
        handleEvent(data);
      }
    }
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    state.running = false;
    render();
  }
}

function handleEvent(data) {
  if (data.type === 'start') {
    state.total = data.total;
    if (data.total === 0) toast('没有匹配的模型', 'info');
    render();
  } else if (data.type === 'result') {
    state.results.push(data.result);
    updateLiveView();
  } else if (data.type === 'done') {
    state.summary = data;
    toast(`完成 · ${data.ok}/${data.total} 连通 · ${fmtCostSum(data.total_cost)}`, 'success');
    render();
  } else if (data.type === 'error') {
    toast(data.message, 'error');
  }
}

// 增量更新,避免每条结果都全量 render 卡顿
let _rafPending = false;
function updateLiveView() {
  if (_rafPending) return;
  _rafPending = true;
  requestAnimationFrame(() => {
    _rafPending = false;
    // 增量: 追加新行到表格 + 更新统计卡片
    const tbody = $('table.results tbody');
    const statsEls = document.querySelectorAll('[data-stat]');
    if (tbody && statsEls.length) {
      // 追加尚未渲染的行
      const rendered = tbody.querySelectorAll('tr').length;
      const pending = state.results.slice(rendered);
      pending.forEach(r => {
        const priceTag = r.status === 'ok' && !r.priced
          ? '<span class="text-slate-600 text-xs" title="未匹配到定价">未知</span>'
          : fmtCost(r.cost);
        const tr = h(`<tr class="row-new">
          <td class="font-mono text-slate-200" style="max-width:280px"><div class="truncate" title="${r.model}">${r.model}</div></td>
          <td>${statusBadge(r.status, r.priced)}</td>
          <td class="text-right text-slate-400 font-mono">${fmtLatency(r.latency, r.status)}</td>
          <td class="text-right text-slate-500 font-mono">${r.prompt_tokens || '—'}</td>
          <td class="text-right text-slate-500 font-mono">${r.completion_tokens || '—'}</td>
          <td class="text-right font-mono ${r.priced ? 'text-indigo-300' : 'text-slate-600'}">${priceTag}</td>
          <td class="text-red-400/80 text-xs" style="max-width:240px"><div class="truncate" title="${(r.error||'').replace(/"/g,'&quot;')}">${r.error || ''}</div></td>
        </tr>`);
        tbody.appendChild(tr);
      });
      // 更新统计数字
      const done = state.results.length;
      const ok = state.results.filter(r => r.status === 'ok').length;
      const fail = state.results.filter(r => r.status === 'fail').length;
      const timeout = state.results.filter(r => r.status === 'timeout').length;
      const cost = state.results.reduce((a, r) => a + (r.cost || 0), 0);
      const tokens = state.results.reduce((a, r) => a + (r.total_tokens || 0), 0);
      statsEls.forEach(el => {
        const key = el.dataset.stat;
        if (key === 'progress') el.innerHTML = `${done}<span class="text-slate-500 text-base">/${state.total || done}</span>`;
        else if (key === 'ok') el.textContent = ok;
        else if (key === 'fail') el.textContent = fail + timeout;
        else if (key === 'tokens') el.textContent = fmtNum(tokens);
        else if (key === 'cost') el.textContent = fmtCostSum(cost);
      });
    } else {
      // fallback: 首次或 DOM 不在,全量渲染
      render();
    }
  });
}

async function previewModels() {
  if (!state.selectedProvider) { toast('请先选择供应商', 'error'); return; }
  try {
    const params = new URLSearchParams({ filter_kw: state.filterKw, show_all: state.showAll });
    const models = await api(`/api/models/${encodeURIComponent(state.selectedProvider)}?${params}`);
    toast(`${state.selectedProvider} 匹配到 ${models.length} 个模型`, 'info');
  } catch (e) {
    toast(e.message, 'error');
  }
}

// ---------------- PROVIDERS TAB ----------------
function renderProvidersTab() {
  const wrap = h('<div class="fade-in space-y-5"></div>');

  // add form
  const form = h(`
    <div class="card p-5">
      <h3 class="font-semibold text-white mb-4 flex items-center gap-2">🔌 添加供应商</h3>
      <div class="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
        <div class="md:col-span-3">
          <label class="block text-xs font-medium text-slate-400 mb-1.5">名称</label>
          <input class="input" id="p-name" placeholder="如 my-openai">
        </div>
        <div class="md:col-span-4">
          <label class="block text-xs font-medium text-slate-400 mb-1.5">Base URL</label>
          <input class="input" id="p-url" placeholder="https://api.example.com/v1">
        </div>
        <div class="md:col-span-3">
          <label class="block text-xs font-medium text-slate-400 mb-1.5">API Key / Token</label>
          <input class="input" id="p-key" type="password" placeholder="sk-...">
        </div>
        <div class="md:col-span-2">
          <button class="btn btn-primary w-full justify-center" id="p-add">+ 添加</button>
        </div>
      </div>
      <p class="text-xs text-slate-500 mt-3">💡 环境变量中发现的供应商会自动导入(标记为 env)。Base URL 自动补全 /v1。</p>
    </div>`);
  $('#p-add', form).onclick = async () => {
    const name = $('#p-name', form).value.trim();
    const base_url = $('#p-url', form).value.trim();
    const api_key = $('#p-key', form).value.trim();
    if (!name || !base_url || !api_key) { toast('请填写完整', 'error'); return; }
    try {
      await api('/api/providers', { method: 'POST', body: JSON.stringify({ name, base_url, api_key }) });
      toast('已添加 ' + name, 'success');
      await loadProviders();
      render();
    } catch (e) { toast(e.message, 'error'); }
  };
  wrap.appendChild(form);

  // list
  const list = h('<div class="card overflow-hidden"></div>');
  if (state.providers.length === 0) {
    list.appendChild(h('<div class="p-8 text-center text-slate-500">暂无供应商</div>'));
  } else {
    const table = h(`
      <table class="results w-full text-sm">
        <thead><tr class="text-left text-xs text-slate-500 uppercase tracking-wider" style="background:rgba(0,0,0,.2)">
          <th>名称</th><th>来源</th><th>Base URL</th><th>API Key</th><th class="text-right">操作</th>
        </tr></thead><tbody></tbody></table>`);
    const tbody = $('tbody', table);
    state.providers.forEach(p => {
      const srcBadge = p.source === 'env'
        ? '<span class="badge" style="background:rgba(34,197,94,.1);color:#4ade80">env</span>'
        : '<span class="badge" style="background:rgba(99,102,241,.1);color:#818cf8">手动</span>';
      const tr = h(`<tr>
        <td class="font-semibold text-white">${p.name}</td>
        <td>${srcBadge}</td>
        <td class="font-mono text-slate-400 text-xs">${p.base_url}</td>
        <td class="font-mono text-slate-500 text-xs">${p.api_key_masked}</td>
        <td class="text-right"><button class="btn btn-danger" style="padding:5px 12px">删除</button></td>
      </tr>`);
      $('button', tr).onclick = async () => {
        if (!confirm(`删除供应商 ${p.name}?`)) return;
        await api(`/api/providers/${encodeURIComponent(p.name)}`, { method: 'DELETE' });
        toast('已删除', 'success');
        await loadProviders();
        render();
      };
      tbody.appendChild(tr);
    });
    list.appendChild(table);
  }
  wrap.appendChild(list);
  return wrap;
}

// ---------------- PRICING TAB ----------------
function renderPricingTab() {
  const wrap = h('<div class="fade-in space-y-4"></div>');

  // 1. 内置官方定价表（主体参考，放最上面）
  wrap.appendChild(renderBuiltinPricing());

  // 2. 自定义定价覆盖（低频操作，放下面）
  const entries = Object.entries(state.pricing);
  const customSection = h(`
    <div class="card overflow-hidden">
      <div class="px-4 py-3 flex items-center justify-between" style="border-bottom:1px solid var(--border)">
        <div>
          <div class="text-sm font-medium" style="color:var(--text-primary)">自定义定价</div>
          <div class="text-xs" style="color:var(--text-muted)">为内置表匹配不上的模型手动补价(如 pa/xxx),优先级高于内置表</div>
        </div>
      </div>
      <div class="p-4">
        <div class="flex flex-wrap gap-2 items-end">
          <div class="flex-1" style="min-width:180px">
            <label class="block text-xs mb-1" style="color:var(--text-muted)">模型名</label>
            <input class="input font-mono" id="pr-model" placeholder="pa/claude-opus-4-8" style="font-size:12px">
          </div>
          <div style="width:100px">
            <label class="block text-xs mb-1" style="color:var(--text-muted)">Input $/1M</label>
            <input class="input" id="pr-in" type="number" step="0.01" placeholder="5.0" style="font-size:12px">
          </div>
          <div style="width:100px">
            <label class="block text-xs mb-1" style="color:var(--text-muted)">Output $/1M</label>
            <input class="input" id="pr-out" type="number" step="0.01" placeholder="25.0" style="font-size:12px">
          </div>
          <button class="btn btn-primary" id="pr-add" style="padding:6px 14px">保存</button>
        </div>
      </div>
    </div>`);
  $('#pr-add', customSection).onclick = async () => {
    const model = $('#pr-model', customSection).value.trim();
    const input_price = parseFloat($('#pr-in', customSection).value);
    const output_price = parseFloat($('#pr-out', customSection).value);
    if (!model || isNaN(input_price) || isNaN(output_price)) { toast('请填写完整', 'error'); return; }
    try {
      await api('/api/pricing', { method: 'POST', body: JSON.stringify({ model, input_price, output_price }) });
      toast('已保存定价', 'success');
      await loadPricing();
      render();
    } catch (e) { toast(e.message, 'error'); }
  };

  // 已保存的自定义列表
  if (entries.length > 0) {
    const table = h(`<table class="results w-full" style="font-size:12px"><thead>
      <tr style="border-bottom:1px solid var(--border)">
        <th style="color:var(--text-muted)">模型</th>
        <th class="text-right" style="color:var(--text-muted)">Input</th>
        <th class="text-right" style="color:var(--text-muted)">Output</th>
        <th class="text-right" style="color:var(--text-muted)"></th>
      </tr></thead><tbody></tbody></table>`);
    const tbody = $('tbody', table);
    entries.forEach(([model, [inp, out]]) => {
      const tr = h(`<tr>
        <td class="font-mono" style="color:var(--text-primary)">${model}</td>
        <td class="text-right font-mono" style="color:var(--accent)">$${inp}</td>
        <td class="text-right font-mono" style="color:var(--accent)">$${out}</td>
        <td class="text-right"><button class="btn btn-danger" style="padding:3px 8px;font-size:11px">删除</button></td>
      </tr>`);
      $('button', tr).onclick = async () => {
        await api(`/api/pricing/${encodeURIComponent(model)}`, { method: 'DELETE' });
        toast('已删除', 'success');
        await loadPricing();
        render();
      };
      tbody.appendChild(tr);
    });
    customSection.appendChild(table);
  }
  wrap.appendChild(customSection);

  return wrap;
}

function renderBuiltinPricing() {
  const VENDOR_GROUPS = [
    { name: 'Anthropic Claude', prefix: 'claude', icon: '🟣' },
    { name: 'OpenAI', prefix: 'gpt', icon: '🟢' },
    { name: 'OpenAI o-series', prefix: 'o', icon: '🟢' },
    { name: 'Google Gemini', prefix: 'gemini', icon: '🔵' },
    { name: 'DeepSeek', prefix: 'deepseek', icon: '🟡' },
    { name: 'Moonshot / Kimi', prefix: 'kimi,moonshot', icon: '🟠' },
    { name: 'Qwen', prefix: 'qwen', icon: '🔴' },
  ];

  const card = h(`<div class="card overflow-hidden">
    <div class="px-5 py-3 flex items-center justify-between" style="border-bottom:1px solid rgba(255,255,255,.05)">
      <span class="text-xs text-slate-500 uppercase tracking-wider">📋 内置官方定价表 · 按厂商分组 (${state.builtinPricing.length} 条)</span>
      <input class="input" id="bp-search" placeholder="搜索模型…" style="width:200px;padding:5px 12px">
    </div>
  </div>`);

  const content = h('<div class="overflow-y-auto" style="max-height:520px"></div>');

  const renderGroups = (filter) => {
    content.innerHTML = '';
    const kw = (filter || '').toLowerCase();
    const filtered = state.builtinPricing.filter(p => !kw || p.model.toLowerCase().includes(kw));

    VENDOR_GROUPS.forEach(group => {
      const prefixes = group.prefix.split(',');
      const items = filtered.filter(p => prefixes.some(pf => p.model.startsWith(pf)));
      if (items.length === 0) return;

      const section = h(`<div style="border-bottom:1px solid rgba(255,255,255,.03)">
        <div class="px-4 py-2 text-xs font-semibold uppercase tracking-wide" style="background:var(--bg-hover);color:var(--text-secondary)">${group.icon} ${group.name}</div>
        <table class="results w-full text-sm"><tbody></tbody></table>
      </div>`);
      const tbody = $('tbody', section);
      items.forEach(p => {
        const tr = h(`<tr>
          <td style="width:45%;color:var(--text-primary);font-weight:500;font-size:13px">${p.model}</td>
          <td class="text-right font-mono" style="width:20%;color:var(--green);font-size:12px">$${p.input_price}</td>
          <td class="text-right font-mono" style="width:20%;color:var(--yellow);font-size:12px">$${p.output_price}</td>
          <td class="text-right" style="width:15%"><button class="btn btn-ghost" style="padding:3px 8px;font-size:12px">用作自定义</button></td>
        </tr>`);
        $('button', tr).onclick = () => {
          const prModel = $('#pr-model');
          if (prModel) {
            prModel.value = p.model;
            $('#pr-in').value = p.input_price;
            $('#pr-out').value = p.output_price;
            prModel.focus();
            toast('已填入表单,可修改后保存', 'info');
          }
        };
        tbody.appendChild(tr);
      });
      content.appendChild(section);
    });

    if (filtered.length === 0) {
      content.appendChild(h('<div class="p-8 text-center text-slate-500">无匹配结果</div>'));
    }
  };
  renderGroups('');

  card.appendChild(content);
  $('#bp-search', card).oninput = (e) => renderGroups(e.target.value);
  return card;
}

// ---------------- HISTORY TAB ----------------
function renderHistoryTab() {
  const wrap = h('<div class="fade-in space-y-5"></div>');

  if (state.runDetail) {
    wrap.appendChild(renderRunDetail());
    return wrap;
  }

  const header = h(`<div class="flex items-center justify-between">
    <h3 class="font-semibold text-white">📊 测试历史</h3>
    <button class="btn btn-ghost" id="h-refresh">↻ 刷新</button>
  </div>`);
  $('#h-refresh', header).onclick = async () => { await loadRuns(); render(); };
  wrap.appendChild(header);

  const list = h('<div class="card overflow-hidden"></div>');
  if (state.runs.length === 0) {
    list.appendChild(h('<div class="p-8 text-center text-slate-500">暂无历史记录</div>'));
  } else {
    const table = h(`<table class="results w-full text-sm"><thead>
      <tr class="text-left text-xs text-slate-500 uppercase tracking-wider" style="background:rgba(0,0,0,.2)">
        <th>时间</th><th>供应商</th><th>筛选</th><th class="text-right">结果</th>
        <th class="text-right">Token</th><th class="text-right">费用</th><th class="text-right">操作</th>
      </tr></thead><tbody></tbody></table>`);
    const tbody = $('tbody', table);
    state.runs.forEach(r => {
      const okRate = r.total ? Math.round(r.ok / r.total * 100) : 0;
      const tr = h(`<tr style="cursor:pointer">
        <td class="text-slate-300">${fmtTime(r.created_at)}</td>
        <td class="font-medium text-white">${r.provider_name}</td>
        <td class="text-slate-500 font-mono text-xs">${r.filter_kw || '全部'}</td>
        <td class="text-right">
          <span class="text-green-400">${r.ok}</span><span class="text-slate-600">/${r.total}</span>
          <span class="text-xs text-slate-500 ml-1">(${okRate}%)</span>
        </td>
        <td class="text-right font-mono text-amber-300/80">${fmtNum(r.total_tokens)}</td>
        <td class="text-right font-mono text-indigo-300">${fmtCostSum(r.total_cost)}</td>
        <td class="text-right whitespace-nowrap">
          <button class="btn btn-ghost view" style="padding:5px 12px">查看</button>
          <button class="btn btn-danger del" style="padding:5px 10px">×</button>
        </td>
      </tr>`);
      $('.view', tr).onclick = async (e) => { e.stopPropagation(); await openRun(r.id); };
      tr.onclick = () => openRun(r.id);
      $('.del', tr).onclick = async (e) => {
        e.stopPropagation();
        if (!confirm('删除这条记录?')) return;
        await api(`/api/runs/${r.id}`, { method: 'DELETE' });
        await loadRuns(); render();
      };
      tbody.appendChild(tr);
    });
    list.appendChild(table);
  }
  wrap.appendChild(list);
  return wrap;
}

function renderRunDetail() {
  const { run, results } = state.runDetail;
  const wrap = h('<div class="space-y-5"></div>');
  const head = h(`<div class="flex items-center gap-3">
    <button class="btn btn-ghost" id="rd-back">← 返回</button>
    <div><div class="font-semibold text-white">${run.provider_name}</div>
    <div class="text-xs text-slate-500">${fmtTime(run.created_at)} · 筛选: ${run.filter_kw || '全部'}</div></div>
  </div>`);
  $('#rd-back', head).onclick = () => { state.runDetail = null; render(); };
  wrap.appendChild(head);

  const saved = state.results;
  state.results = results.map(r => ({ ...r, priced: !!r.priced }));
  wrap.appendChild(renderSummaryStatic(run));
  wrap.appendChild(renderResultsTable());
  state.results = saved;
  return wrap;
}

function renderSummaryStatic(run) {
  return h(`<div class="grid grid-cols-2 md:grid-cols-5 gap-3">
    <div class="stat-card" style="background:rgba(99,102,241,.06)"><div class="text-xs text-slate-400">总计</div><div class="text-2xl font-semibold text-white mt-1">${run.total}</div></div>
    <div class="stat-card" style="background:rgba(34,197,94,.06)"><div class="text-xs text-slate-400">连通</div><div class="text-2xl font-semibold text-green-400 mt-1">${run.ok}</div></div>
    <div class="stat-card" style="background:rgba(239,68,68,.06)"><div class="text-xs text-slate-400">失败</div><div class="text-2xl font-semibold text-red-400 mt-1">${run.fail + run.timeout}</div></div>
    <div class="stat-card" style="background:rgba(234,179,8,.06)"><div class="text-xs text-slate-400">Token</div><div class="text-2xl font-semibold text-amber-300 mt-1">${fmtNum(run.total_tokens)}</div></div>
    <div class="stat-card" style="background:rgba(129,140,248,.06)"><div class="text-xs text-slate-400">费用</div><div class="text-2xl font-semibold text-indigo-300 mt-1">${fmtCostSum(run.total_cost)}</div></div>
  </div>`);
}

// ---------------- data loaders ----------------
async function loadProviders() {
  state.providers = await api('/api/providers');
  if (!state.selectedProvider && state.providers.length) state.selectedProvider = state.providers[0].name;
}
async function loadPricing() {
  state.pricing = await api('/api/pricing');
  if (state.builtinPricing.length === 0) {
    state.builtinPricing = await api('/api/pricing/builtin');
  }
}
async function loadRuns() { state.runs = await api('/api/runs'); }
async function openRun(id) {
  state.runDetail = await api(`/api/runs/${id}`);
  render();
}

// ---------------- init ----------------
async function init() {
  try {
    await loadProviders();
  } catch (e) {
    toast('加载供应商失败: ' + e.message, 'error');
  }
  render();
}
init();
