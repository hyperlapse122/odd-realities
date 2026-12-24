const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];

const state = {
  lastSeq: 0,
  events: [],
  messages: [],
  selectedMessage: null,
  snapshot: {},
  lastFrameUrl: null,
  timer: null,
};

function toast(msg, isError = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast show' + (isError ? ' error' : '');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.className = 'toast'; }, 2600);
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  const ct = res.headers.get('content-type') || '';
  const body = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    const msg = body && typeof body === 'object' ? (body.message || body.error || JSON.stringify(body)) : String(body);
    throw new Error(msg);
  }
  return body;
}

async function command(method, params = {}) {
  const r = await api('/api/command', { method: 'POST', body: JSON.stringify({ method, params }) });
  if (!r.ok) throw new Error(r.message || r.error || 'command failed');
  return r.result;
}

function fmtTime(ms) {
  const t = Math.max(0, Number(ms || 0));
  if (t < 1000) return `${t} ms`;
  const s = (t / 1000).toFixed(1);
  return `${s} s`;
}

function showResult(el, obj) {
  el.classList.add('show');
  el.textContent = typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2);
}

function renderStatus(status) {
  const cap = status.backend || 'unknown';
  const pill = $('#backend-pill');
  pill.textContent = `backend: ${cap}${status.executes_firmware ? ' · firmware' : ''}`;
  pill.classList.toggle('live', !!status.executes_firmware);
  $('#time-pill').textContent = `t = ${fmtTime(status.time_ms || 0)}`;
  const fw = status.config?.firmware_resolved || {};
  const hasG2 = !!fw.g2_bundle || !!fw.g2_main;
  const hasR1 = !!fw.r1_app;
  $('#fw-pill').textContent = `firmware: G2 ${hasG2 ? '✓' : '–'} · R1 ${hasR1 ? '✓' : '–'}`;
}

function renderSnapshot(snap) {
  state.snapshot = snap;
  $('#snapshot-json').textContent = JSON.stringify(snap, null, 2);
  const r1 = snap.r1 || {};
  const cards = [];
  const add = (label, value) => cards.push(`<div class="stat-card"><div class="label">${label}</div><div class="value">${value ?? '—'}</div></div>`);
  add('R1 state', r1.connected === false ? 'disconnected' : (r1.connected ? 'connected' : '—'));
  add('R1 battery', r1.battery != null ? `${r1.battery}%${r1.charging ? ' ⚡' : ''}` : '—');
  add('Wear', r1.wear != null ? String(r1.wear) : '—');
  const v = r1.vitals || {};
  add('HR', v.hr != null ? `${v.hr} bpm` : '—');
  add('SpO₂', v.spo2 != null ? `${v.spo2}%` : '—');
  add('HRV', v.hrv != null ? `${v.hrv} ms` : '—');
  add('Temp', v.temp != null ? `${v.temp} °C` : '—');
  add('Steps', r1.steps != null ? r1.steps : (r1.today?.steps ?? '—'));
  if (r1.executor) {
    const ex = r1.executor;
    add('Executor', ex.backend || 'renode');
    add('PC', ex.pc != null ? (typeof ex.pc === 'string' ? ex.pc : '0x' + Number(ex.pc).toString(16)) : '—');
    add('Firmware', ex.firmware_path ? String(ex.firmware_path).split('/').pop() : '—');
    add('BLE name', r1.deviceName || (ex.shim && ex.shim.deviceName) || '—');
  } else {
    const dfu = r1.dfu;
    const progress = Math.round((dfu?.progress ?? 0) * 100);
    add('DFU', dfu?.active ? `Updating · ${progress}%` : dfu?.completed ? 'Updated' : dfu?.state || 'Idle');
  }
  $('#r1-cards').innerHTML = cards.join('');
  const grid = [];
  const g2 = snap.g2 || {};
  const flatten = (prefix, obj, depth = 0) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) { grid.push([prefix, String(obj)]); return; }
    for (const [k, val] of Object.entries(obj)) {
      const label = prefix ? `${prefix}.${k}` : k;
      if (depth < 2 && val && typeof val === 'object' && !Array.isArray(val)) flatten(label, val, depth + 1);
      else grid.push([label, Array.isArray(val) ? `[${val.length}]` : String(val)]);
    }
  };
  flatten('g2', g2);
  flatten('r1', r1);
  $('#hardware-grid').innerHTML = grid.slice(0, 120).map(([k, val]) => `<div class="hw-row"><span>${escapeHtml(k)}</span><span>${escapeHtml(val)}</span></div>`).join('');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function refreshStatus() {
  try {
    const [status, snap, caps] = await Promise.all([api('/api/status'), api('/api/snapshot'), api('/api/capabilities')]);
    renderStatus(status);
    renderSnapshot(snap);
    $('#capabilities-json').textContent = JSON.stringify(caps, null, 2);
    $('#backend-detail').textContent = JSON.stringify({ status, capabilities: caps }, null, 2);
  } catch (e) {
    toast(e.message, true);
  }
}

async function refreshFrame() {
  try {
    const img = new Image();
    const url = `/api/frame.png?scale=1&t=${Date.now()}`;
    img.onload = () => {
      const canvas = $('#lens');
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    };
    img.src = url;
  } catch (_) {}
}

async function refreshEvents() {
  try {
    const r = await api(`/api/events?since=${state.lastSeq}&limit=200`);
    const evs = r.events || [];
    if (evs.length) {
      state.lastSeq = evs[evs.length - 1].seq;
      state.events.push(...evs);
      if (state.events.length > 1500) state.events = state.events.slice(-1200);
      renderEvents();
    }
    $('#events-pill').textContent = `${state.lastSeq} events`;
  } catch (_) {}
}

function renderEvents() {
  const filter = $('#event-filter').value;
  const list = $('#event-list');
  const items = state.events.filter((e) => !filter || e.device === filter).slice(-280);
  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  list.innerHTML = items.map((e) => {
    const data = JSON.stringify(e.data || {});
    return `<div class="event-row"><span class="event-time">${fmtTime(e.time_ms)}</span><span class="event-device">${escapeHtml(e.device)}</span><span class="event-kind" title="${escapeHtml(e.kind)}">${escapeHtml(e.kind)}</span><span class="event-data" title="${escapeHtml(data)}">${escapeHtml(data)}</span></div>`;
  }).join('');
  if (nearBottom) list.scrollTop = list.scrollHeight;
}

function poll() {
  refreshStatus();
  refreshEvents();
  refreshFrame();
}

function startPolling() {
  poll();
  clearInterval(state.timer);
  state.timer = setInterval(poll, 650);
}

async function inject(device, kind, payload = {}) {
  try {
    const r = await api('/api/inject', { method: 'POST', body: JSON.stringify({ device, kind, payload }) });
    const out = r.result;
    toast(`${device}: ${kind}${out?.outgoing?.length ? ` → ${out.outgoing.length} frame(s)` : ''}`);
    refreshEvents();
    refreshStatus();
    return out;
  } catch (e) {
    toast(e.message, true);
  }
}

async function sendG2Preset(name) {
  const now = Math.floor(Date.now() / 1000);
  const presets = {
    auth: { sid: '0x80', message: 'DevCfgDataPackage', sync: false, fields: { commandId: 4, magicRandom: 1, authMgr: { secAuth: true, phoneType: 4 } } },
    role: { sid: '0x80', message: 'DevCfgDataPackage', fields: { commandId: 5, magicRandom: 2, roleChange: { asCmdRole: 1 } } },
    time: { sid: '0x80', message: 'DevCfgDataPackage', fields: { commandId: 128, magicRandom: 3, timeSync: { timestamp: now, timezone: 0 } } },
    settings: { sid: '0x09', message: 'G2SettingPackage', fields: { commandId: 2, magicRandom: 4, deviceReceiveRequestFromApp: { settingInfoType: 1 } } },
    evenhub: { sid: '0xE0', message: 'evenhub_main_msg_ctx', fields: { Cmd: 0, MagicRandom: 5, CreateMessage: { ContainerTotalNum: 1, TextObject: [{ ContainerID: 1, ContainerName: 'main', IsEventCapture: 1, Content: 'Hello from Even Emulator', XPosition: 16, YPosition: 16, Width: 280, Height: 80 }], widgetId: 10000 } } },
    eai: { sid: '0x07', message: 'EvenAIDataPackage', sync: false, fields: { commandId: 1, magicRandom: 6 } },
    notif: { sid: '0x04', message: 'NotificationDataPackage', sync: false, fields: { commandId: 1, magicRandom: 7, ctrl: { notifEnable: true, autoDispEnable: true, dispTime: 5, avoidDisturbEnable: false } } },
  };
  const p = presets[name];
  if (!p) return;
  $('#g2-sid').value = p.sid;
  $('#g2-message').value = p.message;
  $('#g2-fields').value = JSON.stringify(p.fields, null, 2);
  $('#g2-syncboth').checked = p.sync !== false;
  await sendG2();
}

async function sendG2() {
  const sid = $('#g2-sid').value;
  const message = $('#g2-message').value.trim();
  let fields;
  try { fields = JSON.parse($('#g2-fields').value || '{}'); } catch (e) { toast('Fields JSON: ' + e.message, true); return; }
  try {
    const res = await api('/api/g2/message', {
      method: 'POST',
      body: JSON.stringify({ message, fields, sid, flags: $('#g2-syncboth').checked ? 0x20 : 0 }),
    });
    showResult($('#g2-result'), res.result);
    toast(`G2 sent: ${res.result?.outgoing?.length || 0} outgoing`);
    refreshEvents(); refreshStatus(); refreshFrame();
  } catch (e) { toast(e.message, true); }
}

async function sendG2Raw() {
  const data = $('#g2-raw').value.trim();
  if (!data) return;
  try {
    const res = await api('/api/command', { method: 'POST', body: JSON.stringify({ method: 'send_wire', params: { device: 'g2', channel: $('#g2-channel').value, data } }) });
    showResult($('#g2-result'), res.result);
    refreshEvents(); refreshStatus(); refreshFrame();
  } catch (e) { toast(e.message, true); }
}

async function sendR1() {
  const payload = {
    module: $('#r1-module').value,
    cmd: $('#r1-cmd').value,
    sub: $('#r1-sub').value,
    status: Number($('#r1-status').value || 0),
    serial: Number($('#r1-serial').value || 1),
    variant: $('#r1-variant').value,
    payload: $('#r1-payload').value.trim(),
  };
  try {
    const res = await api('/api/r1/send', { method: 'POST', body: JSON.stringify(payload) });
    showResult($('#r1-result'), res.result);
    toast(`R1 sent: ${res.result?.outgoing?.length || 0} outgoing`);
    refreshEvents(); refreshStatus();
  } catch (e) { toast(e.message, true); }
}

async function loadSchema() {
  if (!state.messages.length) {
    const r = await api('/api/schema/messages');
    state.messages = r.messages || [];
    $('#message-list').innerHTML = state.messages.map((m) => `<option value="${m}"></option>`).join('');
  }
  renderSchemaList();
}

function renderSchemaList() {
  const q = ($('#schema-search').value || '').toLowerCase();
  const list = state.messages.filter((m) => m.toLowerCase().includes(q)).slice(0, 300);
  $('#schema-list').innerHTML = list.map((m) => `<button data-msg="${m}" class="${m === state.selectedMessage ? 'active' : ''}">${m}</button>`).join('');
}

async function inspectSchema(name) {
  state.selectedMessage = name;
  renderSchemaList();
  try {
    const r = await api(`/api/schema/message?message=${encodeURIComponent(name)}`);
    $('#schema-fields').textContent = JSON.stringify(r, null, 2);
    $('#g2-message').value = name;
  } catch (e) { toast(e.message, true); }
}

async function loadFeatures() {
  try {
    const r = await api('/api/features');
    const el = $('#features-list');
    const blocks = [];
    for (const [device, data] of Object.entries(r)) {
      if (typeof data !== 'object') continue;
      const items = (data.sid_map?.services || data.command_names || []).map((x) => x.name);
      blocks.push(`<h3>${escapeHtml(device.toUpperCase())}</h3>`);
      blocks.push(`<div class="preset-row">${items.map((x) => `<span class="pill">${escapeHtml(x)}</span>`).join('')}</div>`);
      const hw = data.hardware || {};
      blocks.push(Object.entries(hw).map(([k, v]) => `<div class="hw-row"><span>${escapeHtml(k)}</span><span>${escapeHtml(v)}</span></div>`).join(''));
    }
    el.innerHTML = blocks.join('');
  } catch (e) { toast(e.message, true); }
}

async function loadScenarios() {
  try {
    const r = await api('/api/scenarios');
    $('#scenario-select').innerHTML = (r.scenarios || []).map((s) => `<option value="${s.file}">${s.name} (${s.file})</option>`).join('');
  } catch (e) { toast(e.message, true); }
}

async function runScenario() {
  const file = $('#scenario-select').value;
  if (!file) return;
  try {
    const res = await api('/api/scenario/run', { method: 'POST', body: JSON.stringify({ file }) });
    $('#scenario-result').textContent = JSON.stringify(res.result, null, 2);
    toast('Scenario complete');
    refreshEvents(); refreshStatus(); refreshFrame();
  } catch (e) { toast(e.message, true); }
}

function bindTabs() {
  $$('#tabs .tab').forEach((btn) => btn.addEventListener('click', () => {
    $$('#tabs .tab').forEach((b) => b.classList.toggle('active', b === btn));
    $$('.tab-body').forEach((p) => p.classList.toggle('active', p.dataset.panel === btn.dataset.tab));
    if (btn.dataset.tab === 'features') loadFeatures();
    if (btn.dataset.tab === 'schema') loadSchema();
    if (btn.dataset.tab === 'scenarios') loadScenarios();
  }));
}

function bindControls() {
  $$('.gesture-grid button[data-gesture]').forEach((b) => b.addEventListener('click', () => inject('g2', 'gesture', { action: b.dataset.gesture })));
  $('#btn-wake-word').addEventListener('click', () => inject('g2', 'hey_even', { keyword: 'hey_even' }));
  $('#btn-case').addEventListener('click', () => inject('g2', 'case', { event: 'open' }));
  $('#btn-eai').addEventListener('click', () => inject('g2', 'evenai_wake', { source: 'voice' }));
  $('#btn-advance').addEventListener('click', async () => {
    try { await api('/api/advance', { method: 'POST', body: JSON.stringify({ ms: 250 }) }); refreshStatus(); refreshFrame(); } catch (e) { toast(e.message, true); }
  });
  $('#btn-screenshot').addEventListener('click', () => { window.open('/api/frame.png?scale=2', '_blank'); });

  const touch = $('#touchpad');
  let down = null;
  touch.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: Date.now() }; touch.classList.add('active'); touch.setPointerCapture(e.pointerId); });
  touch.addEventListener('pointerup', (e) => {
    touch.classList.remove('active');
    if (!down) return;
    const dx = e.clientX - down.x, dy = e.clientY - down.y, dt = Date.now() - down.t;
    if (Math.abs(dy) > 26 && Math.abs(dy) > Math.abs(dx)) inject('g2', 'gesture', { action: dy < 0 ? 'scroll_down' : 'scroll_up' });
    else if (dt >= 650) inject('g2', 'gesture', { action: 'long_press' });
    else if (e.detail >= 3) inject('g2', 'gesture', { action: 'triple_click' });
    else if (e.detail === 2) inject('g2', 'gesture', { action: 'double_click' });
    else inject('g2', 'gesture', { action: 'click' });
    down = null;
  });

  const bindRange = (id, fn) => {
    const el = $(id), out = $(id + '-val');
    const run = () => { if (out) out.textContent = el.value; fn(Number(el.value)); };
    el.addEventListener('change', run);
    if (out) out.textContent = el.value;
  };
  bindRange('#battery', (v) => inject('g2', 'battery', { soc: v }));
  bindRange('#als', (v) => inject('g2', 'als', { lux: v }));
  bindRange('#pitch', (v) => inject('g2', 'imu', { pitch: v }));
  bindRange('#mic-gain', (v) => inject('g2', 'mic_gain', { gain: v }));

  const r1CmdByModule = { system: '0', heartRate: '1', spo2: '2', temperature: '3', hrv: '4', activity: '5', sleep: '6', sportState: '10', vivo: '9' };
  $('#r1-module').addEventListener('change', () => { if (r1CmdByModule[$('#r1-module').value] != null) $('#r1-cmd').value = r1CmdByModule[$('#r1-module').value]; });
  $$('.preset-row button[data-preset]').forEach((b) => b.addEventListener('click', () => sendG2Preset(b.dataset.preset)));
  $('#btn-g2-send').addEventListener('click', sendG2);
  $('#btn-g2-raw').addEventListener('click', sendG2Raw);
  $('#btn-r1-send').addEventListener('click', sendR1);

  $('#r1-wear-on').addEventListener('click', () => inject('r1', 'wear', { worn: true }));
  $('#r1-wear-off').addEventListener('click', () => inject('r1', 'wear', { worn: false }));
  $('#r1-push-hr').addEventListener('click', () => inject('r1', 'set_hr', { value: Number($('#r1-hr').value) }));
  $('#r1-push-spo2').addEventListener('click', () => inject('r1', 'set_spo2', { value: Number($('#r1-spo2').value) }));
  $('#r1-push-hrv').addEventListener('click', () => inject('r1', 'set_hrv', { value: Number($('#r1-hrv').value) }));
  $('#r1-push-temp').addEventListener('click', () => inject('r1', 'set_temp', { temp_c: Number($('#r1-temp').value) }));
  $('#r1-push-battery').addEventListener('click', () => inject('r1', 'battery', { percent: Number($('#r1-battery').value) }));
  $('#r1-push-steps').addEventListener('click', () => inject('r1', 'set_steps', { value: Number($('#r1-steps').value) }));
  $('#r1-sleep-start').addEventListener('click', () => inject('r1', 'sleep_start', {}));
  $('#r1-sleep-end').addEventListener('click', () => inject('r1', 'sleep_end', {}));
  $('#r1-touch').addEventListener('click', () => inject('r1', 'touch', { action: 'click' }));
  $('#r1-charge-on').addEventListener('click', () => inject('r1', 'charging', { charging: true }));
  $('#r1-dfu').addEventListener('click', () => inject('r1', 'dfu_mode', { enabled: true }));

  $$('.preset-row button[data-hw]').forEach((b) => b.addEventListener('click', async () => {
    const snap = await api('/api/snapshot');
    const el = $('#hardware-grid');
    const obj = snap[b.dataset.hw] || {};
    el.innerHTML = Object.entries(obj).map(([k, v]) => `<div class="hw-row"><span>${escapeHtml(k)}</span><span>${escapeHtml(typeof v === 'object' ? JSON.stringify(v) : String(v))}</span></div>`).join('');
  }));

  $('#schema-search').addEventListener('input', renderSchemaList);
  $('#schema-list').addEventListener('click', (e) => { const b = e.target.closest('button[data-msg]'); if (b) inspectSchema(b.dataset.msg); });
  $('#btn-schema-load').addEventListener('click', async () => { const s = $('#g2-message').value.trim(); if (s) inspectSchema(s); });
  $('#btn-scenario-run').addEventListener('click', runScenario);
  $('#event-filter').addEventListener('change', renderEvents);
  $('#btn-clear-events').addEventListener('click', () => { state.events = []; renderEvents(); });
  $('#btn-clear-events').addEventListener('dblclick', () => { state.lastSeq = 0; state.events = []; });
}

bindTabs();
bindControls();
loadSchema().catch(() => {});
loadScenarios().catch(() => {});
startPolling();
