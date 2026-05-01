let allLogs = [];
let filteredLogs = [];
let traceGroups = [];
let currentPage = 1;
let pageSize = 50;
let sortField = 'time';
let sortDir = 'desc';
let fieldFilters = [];
let knownFields = [];
let darkMode = false;
let wrapText = false;
let parseErrors = 0;
let activeTraceId = '';
let activeErrorRowId = '';
let jsonModalPayload = null;
let jsonModalMetaText = '-';
let jsonModalTab = 'pretty';
let jsonModalWrap = true;
let jsonModalMatches = [];
let jsonModalMatchIndex = -1;
let smartJsonView = true;
let cols = { cNum:true, cTime:true, cLevel:true, cType:true, cCat:true, cApp:true, cContent:true, cDur:true };

const LEVEL_ORDER = ['DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL'];
const OP_LBL = {
  is: 'is',
  is_not: 'is not',
  contains: 'contains',
  not_contains: 'not contains',
  starts_with: 'starts with',
  gt: '>',
  lt: '<',
  gte: '>=',
  lte: '<=',
  exists: 'exists',
  not_exists: 'not exists'
};
const SORT_GET = {
  time: log => log.__time || 0,
  level: log => LEVEL_ORDER.indexOf(log.log_level),
  type: log => log.log_type || '',
  category: log => log.log_category || '',
  app: log => log.__appcode || '',
  duration: log => log.__duration || 0
};

function toggleDark() {
  darkMode = !darkMode;
  document.body.classList.toggle('dark', darkMode);
  document.getElementById('darkBtn').textContent = darkMode ? '☀ Light' : '🌙 Dark';
  document.getElementById('darkBtn').classList.toggle('active', darkMode);
}

function toggleWrap() {
  wrapText = !wrapText;
  document.getElementById('wrapBtn').textContent = wrapText ? '↔ Nowrap' : '↔ Wrap';
  document.getElementById('wrapBtn').classList.toggle('active', wrapText);
  document.querySelectorAll('.td-content').forEach(el => el.classList.toggle('wrap', wrapText));
}

function toggleSection(id, togId) {
  const el = document.getElementById(id);
  const tog = document.getElementById(togId);
  const collapsed = el.classList.toggle('collapsed');
  tog.textContent = collapsed ? '▶' : '▼';
}

function toggleAnalysisPanel() {
  const body = document.getElementById('analysisBody');
  const tog = document.getElementById('togAnalysis');
  const collapsed = body.classList.toggle('collapsed');
  tog.textContent = collapsed ? '▶' : '▼';
}

function loadFile(event) {
  const file = event.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = ev => {
    document.getElementById('logInput').value = ev.target.result;
    parseAndDisplay();
  };
  reader.readAsText(file);
}

function parseAndDisplay() {
  const raw = document.getElementById('logInput').value.trim();
  if (!raw) {
    alert('Please paste or load log data first!');
    return;
  }
  allLogs = [];
  parseErrors = 0;
  activeTraceId = '';
  activeErrorRowId = '';

  raw.split('\n').forEach((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      allLogs.push(enrichLog(JSON.parse(trimmed), allLogs.length, idx + 1));
    } catch {
      parseErrors++;
    }
  });

  if (!allLogs.length) {
    alert('No valid JSON logs found!');
    return;
  }

  extractFields();
  populateDynamic();
  applyFilters();
}

function enrichLog(log, rowIndex, lineNumber) {
  const traceId = String(log.trace_id || log.global_trace || '').trim();
  const sender = String(log.sender_appcode || log.request?.sender_appcode || '').trim();
  const appcode = String(log.appcode || log.service_id || log.partner_id || '').trim();
  const time = numberOrNull(log.log_time ?? log.request?.time ?? log.response?.time);
  const duration = numberOrNull(log.duration);
  const content = log.log_content || log.request?.content || log.response?.content || log.message || log.error || '(expand to view)';
  return {
    ...log,
    __rowId: `log-${rowIndex}`,
    __rowIndex: rowIndex,
    __lineNumber: lineNumber,
    __traceId: traceId,
    __senderAppcode: sender,
    __appcode: appcode,
    __time: time,
    __duration: duration,
    __content: String(content),
    __isError: ['ERROR', 'FATAL'].includes(String(log.log_level || '').toUpperCase()),
    __timeLabel: time != null ? fmtTime(time) : '–'
  };
}

function extractFields() {
  const keys = new Set();
  allLogs.forEach(log => collectFields(log, '', keys));
  // Add enriched computed fields (normalized from multiple raw field names)
  const computed = [['__appcode', 'appcode ✦'], ['__senderAppcode', 'sender_appcode ✦'], ['__traceId', 'trace_id ✦']];
  computed.forEach(([internal]) => {
    if (allLogs.some(log => log[internal] != null && String(log[internal]).trim() !== '')) keys.add(internal);
  });
  knownFields = [...keys].sort();
  document.getElementById('ff_field').innerHTML = knownFields
    .map(field => {
      const entry = computed.find(([k]) => k === field);
      const display = entry ? entry[1] : field;
      return `<option value="${xh(field)}">${xh(display)}</option>`;
    })
    .join('');
}

function collectFields(obj, prefix, out) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
  Object.entries(obj).forEach(([key, value]) => {
    if (key.startsWith('__')) return;
    const path = prefix ? `${prefix}.${key}` : key;
    out.add(path);
    if (value && typeof value === 'object' && !Array.isArray(value)) collectFields(value, path, out);
  });
}

function populateDynamic() {
  const types = [...new Set(allLogs.map(log => log.log_type).filter(Boolean))].sort();
  const cats = [...new Set(allLogs.map(log => log.log_category).filter(Boolean))].sort();
  document.getElementById('filterLogType').innerHTML = `<option value="">All Types</option>${types.map(v => `<option value="${xh(v)}">${xh(v)}</option>`).join('')}`;
  document.getElementById('filterLogCategory').innerHTML = `<option value="">All Categories</option>${cats.map(v => `<option value="${xh(v)}">${xh(v)}</option>`).join('')}`;
}

function applyFilters() {
  const traceQuery = document.getElementById('filterTraceId').value.toLowerCase();
  const level = document.getElementById('filterLogLevel').value;
  const type = document.getElementById('filterLogType').value;
  const category = document.getElementById('filterLogCategory').value;
  const app = document.getElementById('filterAppCode').value.toLowerCase();
  const search = document.getElementById('searchContent').value.toLowerCase();
  const fromVal = document.getElementById('timeFrom').value;
  const toVal = document.getElementById('timeTo').value;
  const tsFrom = fromVal ? new Date(fromVal).getTime() : null;
  const tsTo = toVal ? new Date(toVal).getTime() : null;

  filteredLogs = allLogs.filter(log => {
    if (traceQuery && !log.__traceId.toLowerCase().includes(traceQuery)) return false;
    if (level && log.log_level !== level) return false;
    if (type && log.log_type !== type) return false;
    if (category && log.log_category !== category) return false;
    if (app && !log.__appcode.toLowerCase().includes(app)) return false;
    if (search && !JSON.stringify(stripMeta(log)).toLowerCase().includes(search)) return false;
    if (tsFrom && (log.__time == null || log.__time < tsFrom)) return false;
    if (tsTo && (log.__time == null || log.__time > tsTo)) return false;
    for (const ff of fieldFilters) if (!matchFF(log, ff)) return false;
    return true;
  });

  applySort();
}

function dig(obj, path) {
  return path.split('.').reduce((acc, key) => (acc != null && typeof acc === 'object' ? acc[key] : undefined), obj);
}

function matchFF(log, filter) {
  const raw = dig(log, filter.field);
  const sv = raw != null ? String(raw).toLowerCase() : null;
  const fv = filter.value.toLowerCase();
  switch (filter.op) {
    case 'is': return sv === fv;
    case 'is_not': return sv !== fv;
    case 'contains': return sv != null && sv.includes(fv);
    case 'not_contains': return sv == null || !sv.includes(fv);
    case 'starts_with': return sv != null && sv.startsWith(fv);
    case 'exists': return raw != null && String(raw).trim() !== '';
    case 'not_exists': return raw == null || String(raw).trim() === '';
    case 'gt': return raw != null && Number(raw) > Number(filter.value);
    case 'lt': return raw != null && Number(raw) < Number(filter.value);
    case 'gte': return raw != null && Number(raw) >= Number(filter.value);
    case 'lte': return raw != null && Number(raw) <= Number(filter.value);
    default: return true;
  }
}

function clearTimeRange() {
  document.getElementById('timeFrom').value = '';
  document.getElementById('timeTo').value = '';
  if (allLogs.length) applyFilters();
}

function toggleAddFF() {
  const form = document.getElementById('addFFForm');
  form.classList.toggle('open');
  if (form.classList.contains('open')) {
    document.getElementById('ff_value').value = '';
    document.getElementById('ff_value').focus();
  }
}

function updateFFValueVis() {
  const op = document.getElementById('ff_op').value;
  document.getElementById('ff_val_wrap').style.display = (op === 'exists' || op === 'not_exists') ? 'none' : 'flex';
}

function addFF() {
  const field = document.getElementById('ff_field').value;
  const op = document.getElementById('ff_op').value;
  const value = document.getElementById('ff_value').value.trim();
  if (!field) return;
  if (op !== 'exists' && op !== 'not_exists' && !value) return;
  fieldFilters.push({ field, op, value });
  renderChips();
  document.getElementById('addFFForm').classList.remove('open');
  if (allLogs.length) applyFilters();
}

function removeFF(index) {
  fieldFilters.splice(index, 1);
  renderChips();
  if (allLogs.length) applyFilters();
}

function clearAllFF() {
  fieldFilters = [];
  renderChips();
  if (allLogs.length) applyFilters();
}

function renderChips() {
  const el = document.getElementById('filterChips');
  if (!fieldFilters.length) {
    el.innerHTML = '<span class="ff-empty">No field filters active.</span>';
    return;
  }
  el.innerHTML = fieldFilters.map((ff, idx) => {
    const neg = ['is_not', 'not_contains', 'not_exists'].includes(ff.op);
    const valueText = (ff.op === 'exists' || ff.op === 'not_exists') ? '' : ` "${xh(ff.value)}"`;
    return `<span class="filter-chip ${neg ? 'neg' : ''}">${xh(ff.field)} ${OP_LBL[ff.op]}${valueText}<span class="chip-x" onclick="removeFF(${idx})">✕</span></span>`;
  }).join('');
}

function qf(field, value, neg) {
  fieldFilters.push({ field, op: neg ? 'is_not' : 'is', value: String(value) });
  renderChips();
  if (allLogs.length) applyFilters();
}

function setSort(field) {
  if (sortField === field) {
    if (sortDir === 'asc') sortDir = 'desc';
    else { sortField = null; sortDir = null; }
  } else {
    sortField = field;
    sortDir = 'asc';
  }
  applySort();
}

function applySort() {
  if (sortField && sortDir) {
    const getter = SORT_GET[sortField];
    filteredLogs = [...filteredLogs].sort((a, b) => {
      const va = getter(a);
      const vb = getter(b);
      if (va < vb) return sortDir === 'asc' ? -1 : 1;
      if (va > vb) return sortDir === 'asc' ? 1 : -1;
      return (a.__time || 0) - (b.__time || 0) || a.__rowIndex - b.__rowIndex;
    });
  } else {
    filteredLogs = [...filteredLogs].sort((a, b) => (a.__time || 0) - (b.__time || 0) || a.__rowIndex - b.__rowIndex);
  }
  currentPage = 1;
  buildTraceGroups();
  renderAnalysis();
  renderTable();
  renderStats();
}

function buildTraceGroups() {
  const map = new Map();
  filteredLogs.forEach(log => {
    const key = log.__traceId || '(no trace_id)';
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(log);
  });

  traceGroups = [...map.entries()].map(([traceId, logs]) => {
    logs.sort((a, b) => (a.__time || 0) - (b.__time || 0) || a.__rowIndex - b.__rowIndex);
    const times = logs.map(log => log.__time).filter(v => v != null);
    const firstTime = times.length ? Math.min(...times) : null;
    const lastTime = times.length ? Math.max(...times) : null;
    const services = [...new Set(logs.map(log => log.__appcode).filter(Boolean))];
    const errors = logs.filter(log => log.__isError);
    return {
      traceId,
      logs,
      services,
      firstTime,
      lastTime,
      spanMs: firstTime != null && lastTime != null ? Math.max(lastTime - firstTime, 0) : 0,
      errorCount: errors.length,
      activeError: errors.find(log => log.__rowId === activeErrorRowId) || errors[0] || null
    };
  }).sort((a, b) => {
    if (b.errorCount !== a.errorCount) return b.errorCount - a.errorCount;
    return (b.firstTime || 0) - (a.firstTime || 0);
  });

  if (activeTraceId && !traceGroups.some(group => group.traceId === activeTraceId)) {
    activeTraceId = '';
    activeErrorRowId = '';
  }
  if (!activeTraceId && traceGroups.length) {
    const first = traceGroups.find(group => group.traceId && group.traceId !== '(no trace_id)') || traceGroups[0];
    activeTraceId = first.traceId;
  }
}

function renderAnalysis() {
  const panel = document.getElementById('analysisPanel');
  if (!filteredLogs.length) {
    panel.style.display = 'none';
    return;
  }
  panel.style.display = 'block';
  renderTraceSelect();
  renderTraceList();
  renderTimeline();
  renderCallGraph();
  renderErrorContext();
}

function renderTraceSelect() {
  const sel = document.getElementById('traceSelect');
  sel.innerHTML = `<option value="">Select trace</option>${traceGroups.map(group => {
    const label = group.traceId === '(no trace_id)' ? '(no trace_id)' : shortTrace(group.traceId);
    return `<option value="${xh(group.traceId)}">${xh(label)} - ${group.logs.length} logs / ${group.services.length} apps</option>`;
  }).join('')}`;
  sel.value = activeTraceId || '';
}

function renderTraceList() {
  document.getElementById('traceListMeta').textContent = `${traceGroups.length} traces`;
  const list = document.getElementById('traceList');
  if (!traceGroups.length) {
    list.innerHTML = '<div class="error-empty">No trace data in current result set.</div>';
    return;
  }
  list.innerHTML = traceGroups.map(group => `
    <div class="trace-card${group.traceId === activeTraceId ? ' active' : ''}" onclick="selectTrace('${jsq(group.traceId)}')">
      <div class="trace-card-title">${xh(group.traceId)}</div>
      <div class="trace-card-meta">
        <span>${group.logs.length} logs</span>
        <span>${group.services.length} apps</span>
        <span>${xh(fmtDur(group.spanMs))}</span>
      </div>
      <div class="trace-card-flags" style="margin-top:8px">
        <span class="mini-pill trace">${xh(group.services.join(' → ') || 'No appcode')}</span>
        ${group.errorCount ? `<span class="mini-pill error">${group.errorCount} errors</span>` : ''}
      </div>
    </div>`).join('');
}

function getActiveTraceGroup() {
  return traceGroups.find(group => group.traceId === activeTraceId) || null;
}

function renderTimeline() {
  const meta = document.getElementById('timelineMeta');
  const view = document.getElementById('timelineView');
  const group = getActiveTraceGroup();
  if (!group) {
    meta.textContent = 'No trace selected';
    view.innerHTML = '<div class="error-empty">Choose a trace to inspect its timeline.</div>';
    return;
  }
  meta.textContent = `${group.logs.length} logs across ${group.services.length} services`;
  const base = group.firstTime || 0;
  const total = Math.max(group.spanMs, 1);
  view.innerHTML = `
    <div class="timeline-summary">
      <span class="mini-pill trace">${xh(group.traceId)}</span>
      <span class="mini-pill">${xh(group.firstTime != null ? fmtTime(group.firstTime) : 'No timestamp')}</span>
      <span class="mini-pill">${xh(fmtDur(group.spanMs))}</span>
    </div>
    <div class="waterfall">
      ${group.logs.map(log => {
        const start = Math.max((log.__time || base) - base, 0);
        const widthMs = Math.max(log.__duration || 0, total * 0.015, 6);
        const left = clamp((start / total) * 100, 0, 100);
        const width = clamp((widthMs / total) * 100, 1.5, 100 - left);
        return `
          <div class="water-row">
            <div class="water-label">
              <span class="water-app">${xh(log.__appcode || 'Unknown app')}</span>
              <span class="water-detail">${xh(`${log.log_type || 'LOG'} · ${shortContent(log.__content, 64)}`)}</span>
            </div>
            <div class="water-track" onclick="focusLogByRowId('${log.__rowId}')">
              <div class="water-bar${log.__isError ? ' error' : ''}${log.__rowId === activeErrorRowId ? ' active' : ''}" style="left:${left}%; width:${width}%;" title="${xh(`${log.__timeLabel} · ${log.__content}`)}"></div>
              <span class="water-time">${xh(offsetLabel(start))}</span>
            </div>
          </div>`;
      }).join('')}
    </div>`;
}

function renderCallGraph() {
  const meta = document.getElementById('callGraphMeta');
  const view = document.getElementById('callGraphView');
  const group = getActiveTraceGroup();
  if (!group) {
    meta.textContent = 'No trace selected';
    view.innerHTML = '<div class="error-empty">Choose a trace to visualize sender/appcode calls.</div>';
    return;
  }
  const graph = buildCallGraph(group.logs);
  meta.textContent = `${graph.nodes.length} nodes / ${graph.edges.length} edges`;
  if (!graph.nodes.length) {
    view.innerHTML = '<div class="error-empty">This trace does not contain sender_appcode relationships.</div>';
    return;
  }
  const width = Math.max(680, graph.nodes.length * 170);
  const height = 240;
  const gap = graph.nodes.length > 1 ? (width - 180) / (graph.nodes.length - 1) : 0;
  const positions = graph.nodes.map((node, idx) => ({
    ...node,
    x: graph.nodes.length === 1 ? width / 2 : 90 + idx * gap,
    y: 120
  }));
  const nodeMap = Object.fromEntries(positions.map(node => [node.id, node]));
  view.innerHTML = `<svg viewBox="0 0 ${width} ${height}" aria-label="Call graph">
    <defs>
      <marker id="arrowHead" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
        <polygon points="0 0, 8 4, 0 8" fill="#94a3b8"></polygon>
      </marker>
    </defs>
    ${graph.edges.map(edge => {
      const from = nodeMap[edge.from];
      const to = nodeMap[edge.to];
      if (!from || !to) return '';
      const midX = (from.x + to.x) / 2;
      return `
        <path class="cg-edge" d="M ${from.x + 54} ${from.y} C ${midX} ${from.y - 62}, ${midX} ${to.y - 62}, ${to.x - 54} ${to.y}"></path>
        <text class="cg-sub" x="${midX}" y="${from.y - 36}" text-anchor="middle">${xh(`${edge.count} calls · ${fmtDur(edge.totalDuration)}`)}</text>`;
    }).join('')}
    ${positions.map(node => `
      <g onclick="focusAppInTrace('${jsq(node.id)}')" style="cursor:pointer">
        <rect class="cg-node${node.id === group.services[0] ? ' active' : ''}" x="${node.x - 54}" y="${node.y - 26}" width="108" height="52" rx="10"></rect>
        <text class="cg-label" x="${node.x}" y="${node.y - 2}" text-anchor="middle">${xh(node.id)}</text>
        <text class="cg-sub" x="${node.x}" y="${node.y + 14}" text-anchor="middle">${xh(`${node.count} logs`)}</text>
      </g>`).join('')}
  </svg>`;
}

function buildCallGraph(logs) {
  const nodeMap = new Map();
  const edges = new Map();
  logs.forEach(log => {
    const app = log.__appcode || 'UNKNOWN';
    nodeMap.set(app, (nodeMap.get(app) || 0) + 1);
    if (log.__senderAppcode && log.__senderAppcode !== app) {
      if (!nodeMap.has(log.__senderAppcode)) nodeMap.set(log.__senderAppcode, 0);
      const key = `${log.__senderAppcode}__${app}`;
      if (!edges.has(key)) edges.set(key, { from: log.__senderAppcode, to: app, count: 0, totalDuration: 0 });
      const edge = edges.get(key);
      edge.count++;
      edge.totalDuration += Math.max(log.__duration || 0, 0);
    }
  });
  return {
    nodes: [...nodeMap.entries()].map(([id, count]) => ({ id, count })),
    edges: [...edges.values()]
  };
}

function renderErrorContext() {
  const meta = document.getElementById('errorMeta');
  const view = document.getElementById('errorContextView');
  const group = getActiveTraceGroup();
  if (!group) {
    meta.textContent = 'Click an ERROR log to focus correlated context';
    view.innerHTML = '<div class="error-empty">No active trace.</div>';
    return;
  }
  const focus = group.activeError;
  if (!focus) {
    meta.textContent = 'This trace has no ERROR or FATAL log';
    view.innerHTML = '<div class="error-empty">Click an ERROR log in the table to highlight the whole trace.</div>';
    return;
  }
  meta.textContent = `${focus.log_level} at ${focus.__timeLabel}`;
  const idx = group.logs.findIndex(log => log.__rowId === focus.__rowId);
  const context = group.logs.filter((_, logIdx) => Math.abs(logIdx - idx) <= 3);
  view.innerHTML = `
    <div class="error-focus">
      <h4>${xh(`${focus.__appcode || 'Unknown app'} · ${focus.log_type || 'LOG'} · ${focus.__timeLabel}`)}</h4>
      <pre>${xh(focus.__content)}</pre>
    </div>
    <div class="context-list">
      ${context.map(log => `
        <div class="context-item${log.__rowId === focus.__rowId ? ' active' : ''}" onclick="focusLogByRowId('${log.__rowId}')">
          <div class="context-top">
            <span>${xh(log.__timeLabel)}</span>
            <span>${xh(`${log.__appcode || 'Unknown'} · ${log.log_level || 'LOG'}`)}</span>
          </div>
          <div class="context-text">${xh(shortContent(log.__content, 180))}</div>
        </div>`).join('')}
    </div>`;
}

function renderTable() {
  const wrap = document.getElementById('tableWrap');
  if (!filteredLogs.length) {
    wrap.innerHTML = `<div class="empty"><div class="empty-icon">🔍</div><p>No logs match the current filters.</p></div>`;
    document.getElementById('toolbar').style.display = 'none';
    showPager(false);
    return;
  }
  document.getElementById('toolbar').style.display = 'flex';

  const eff = pageSize === 0 ? filteredLogs.length : pageSize;
  const totalPages = Math.ceil(filteredLogs.length / eff);
  currentPage = Math.max(1, Math.min(currentPage, totalPages));
  const start = (currentPage - 1) * eff;
  const end = Math.min(start + eff, filteredLogs.length);
  const rows = filteredLogs.slice(start, end);
  const term = document.getElementById('searchContent').value.toLowerCase();

  const sortIcon = field => sortField !== field ? '⇅' : (sortDir === 'asc' ? '↑' : '↓');
  const header = (show, cls, field, label) => {
    if (!show) return '';
    if (!field) return `<th class="${cls}">${label}</th>`;
    return `<th class="sortable ${sortField === field ? `sort-${sortDir}` : ''} ${cls}" onclick="setSort('${field}')">${label} <span class="si">${sortIcon(field)}</span></th>`;
  };

  let html = `<table><thead><tr>
    <th style="width:28px"></th>
    ${header(cols.cNum, 'td-num', '', '#')}
    ${header(cols.cTime, 'td-time', 'time', 'Time')}
    ${header(cols.cLevel, '', 'level', 'Level')}
    ${header(cols.cType, '', 'type', 'Type')}
    ${header(cols.cCat, '', 'category', 'Category')}
    ${header(cols.cApp, '', 'app', 'App')}
    ${header(cols.cContent, '', '', 'Content')}
    ${header(cols.cDur, 'td-dur', 'duration', 'Duration')}
  </tr></thead><tbody>`;

  const colCount = 1 + Object.values(cols).filter(Boolean).length;
  rows.forEach((log, idx) => {
    const oi = start + idx;
    const content = xh(log.__content);
    const highlighted = term ? hlText(content, term) : content;
    const catClass = log.log_category === 'monitor' ? 'badge-cat-monitor'
      : log.log_category === 'trace' ? 'badge-cat-trace'
      : 'badge-cat-default';
    const rowClass = [
      activeTraceId && log.__traceId === activeTraceId ? 'trace-active' : '',
      activeErrorRowId && log.__rowId === activeErrorRowId ? 'error-focus-row' : ''
    ].filter(Boolean).join(' ');
    html += `
      <tr id="row-${oi}" class="${rowClass}" onclick="onRowClick(${oi})">
        <td><span class="expand-icon" id="ico-${oi}">▶</span></td>
        ${cols.cNum ? `<td class="td-num">${oi + 1}</td>` : ''}
        ${cols.cTime ? `<td class="td-time">${log.__timeLabel}</td>` : ''}
        ${cols.cLevel ? `<td>${log.log_level ? qfWrap('log_level', log.log_level, `<span class="badge lvl-${log.log_level}">${log.log_level}</span>`) : '–'}</td>` : ''}
        ${cols.cType ? `<td>${log.log_type ? qfWrap('log_type', log.log_type, `<span class="badge badge-type">${xh(log.log_type)}</span>`) : '–'}</td>` : ''}
        ${cols.cCat ? `<td>${log.log_category ? qfWrap('log_category', log.log_category, `<span class="badge ${catClass}">${xh(log.log_category)}</span>`) : '–'}</td>` : ''}
        ${cols.cApp ? `<td style="font-weight:600">${log.__appcode ? qfWrap('appcode', log.__appcode, xh(log.__appcode)) : '–'}</td>` : ''}
        ${cols.cContent ? `<td class="td-content${wrapText ? ' wrap' : ''}" title="${content}">${highlighted}</td>` : ''}
        ${cols.cDur ? `<td class="td-dur">${log.__duration != null ? `${log.__duration}ms` : '–'}</td>` : ''}
      </tr>
      <tr class="detail-row" id="det-${oi}">
        <td colspan="${colCount}" class="detail-td">
          <div class="json-wrap">
            <div class="json-actions">
              <button class="btn-ghost" onclick="copyJSON(${oi})">Copy JSON</button>
              <button class="btn-ghost" onclick="toggleSmartJsonView()">${smartJsonView ? 'Smart Parse: ON' : 'Smart Parse: OFF'}</button>
              <button class="btn-ghost" onclick="jExpandAll(${oi})">Expand All</button>
              <button class="btn-ghost" onclick="jCollapseAll(${oi})">⊟ Collapse All</button>
              ${log.__traceId ? `<button class="btn-ghost" onclick="event.stopPropagation(); focusTraceWithFilter('${jsq(log.__traceId)}', '${log.__rowId}')">Focus Trace</button>` : ''}
            </div>
            <div class="json-tree" id="jt-${oi}"></div>
          </div>
        </td>
      </tr>`;
  });
  html += '</tbody></table>';
  wrap.innerHTML = html;

  document.getElementById('sortLabel').textContent = sortField
    ? `Sorted by ${sortField} ${sortDir === 'asc' ? '↑' : '↓'} - click again to reverse, third click to clear`
    : 'Click a column header to sort';

  renderPager(totalPages, start, end);
}

function qfWrap(field, value, inner) {
  return `<span class="qf-wrap">${inner}<span class="qf-btns">
    <button class="qf-btn qf-add" onclick="event.stopPropagation(); qf('${jsq(field)}', '${jsq(String(value))}', false)" title="Filter: ${xh(field)} = ${xh(value)}">+</button>
    <button class="qf-btn qf-neg" onclick="event.stopPropagation(); qf('${jsq(field)}', '${jsq(String(value))}', true)" title="Exclude: ${xh(field)} != ${xh(value)}">-</button>
  </span></span>`;
}

function onRowClick(index) {
  const log = filteredLogs[index];
  if (log && log.__isError && log.__traceId) selectTrace(log.__traceId, log.__rowId);
  toggleRow(index);
}

function toggleRow(index) {
  const detail = document.getElementById(`det-${index}`);
  const icon = document.getElementById(`ico-${index}`);
  const row = document.getElementById(`row-${index}`);
  if (!detail || !icon || !row) return;
  if (detail.classList.toggle('show')) {
    row.classList.add('expanded');
    icon.textContent = '▼';
    const target = document.getElementById(`jt-${index}`);
    if (target && !target.hasChildNodes()) target.innerHTML = renderJSON(stripMeta(filteredLogs[index]));
  } else {
    row.classList.remove('expanded');
    icon.textContent = '▶';
  }
}

function copyJSON(index) {
  navigator.clipboard.writeText(JSON.stringify(stripMeta(filteredLogs[index]), null, 2))
    .then(() => toast('JSON copied to clipboard'))
    .catch(() => toast('Copy failed - check clipboard permissions'));
}

function openAllJsonModal() {
  if (!allLogs.length) {
    toast('No parsed logs to view');
    return;
  }
  jsonModalPayload = allLogs.map(stripMeta);
  jsonModalMetaText = `${allLogs.length.toLocaleString()} logs`;
  jsonModalTab = 'pretty';
  document.getElementById('jsonModalSort').value = 'time_desc';
  document.getElementById('jsonModalSearch').value = '';
  renderJsonModal();
  document.getElementById('jsonModal').classList.add('open');
}

function closeJsonModal() {
  document.getElementById('jsonModal').classList.remove('open');
  jsonModalPayload = null;
  jsonModalMetaText = '-';
  jsonModalMatches = [];
  jsonModalMatchIndex = -1;
  document.getElementById('jsonModalSearchMeta').textContent = '0/0';
}

function onJsonModalBackdrop(event) {
  if (event.target.id === 'jsonModal') closeJsonModal();
}

function switchJsonModalTab(tab) {
  jsonModalTab = tab === 'raw' ? 'raw' : 'pretty';
  renderJsonModal();
}

function toggleJsonModalWrap() {
  jsonModalWrap = !jsonModalWrap;
  const pre = document.getElementById('jsonModalPre');
  pre.classList.toggle('wrap', jsonModalWrap);
}

function copyJsonModalContent() {
  if (!jsonModalPayload) return;
  const payload = getJsonModalSortedPayload();
  const text = jsonModalTab === 'raw'
    ? JSON.stringify(payload)
    : JSON.stringify(payload, null, 2);
  navigator.clipboard.writeText(text)
    .then(() => toast('JSON copied to clipboard'))
    .catch(() => toast('Copy failed - check clipboard permissions'));
}

function renderJsonModal() {
  if (!jsonModalPayload) return;
  const payload = getJsonModalSortedPayload();
  const prettyBtn = document.getElementById('jsonTabPretty');
  const rawBtn = document.getElementById('jsonTabRaw');
  const pre = document.getElementById('jsonModalPre');
  const code = document.getElementById('jsonModalCode');
  const meta = document.getElementById('jsonModalMeta');
  const smartBtn = document.getElementById('jsonModalSmartBtn');
  prettyBtn.classList.toggle('active', jsonModalTab === 'pretty');
  rawBtn.classList.toggle('active', jsonModalTab === 'raw');
  pre.classList.toggle('wrap', jsonModalWrap);
  const displayPayload = smartJsonView ? normalizeStructuredStrings(payload) : payload;
  const text = jsonModalTab === 'raw'
    ? JSON.stringify(displayPayload)
    : JSON.stringify(displayPayload, null, 2);
  code.innerHTML = jsonSyntaxHighlight(text);
  applyJsonModalSearch();
  meta.textContent = jsonModalMetaText;
  smartBtn.textContent = smartJsonView ? 'Smart Parse: ON' : 'Smart Parse: OFF';
}

function getJsonModalSortedPayload() {
  if (!Array.isArray(jsonModalPayload)) return jsonModalPayload;
  const sortMode = document.getElementById('jsonModalSort').value;
  const sorted = [...jsonModalPayload];
  sorted.sort((a, b) => {
    const ta = Number(a?.log_time ?? a?.request?.time ?? a?.response?.time ?? 0);
    const tb = Number(b?.log_time ?? b?.request?.time ?? b?.response?.time ?? 0);
    return sortMode === 'time_asc' ? ta - tb : tb - ta;
  });
  return sorted;
}

function onJsonModalSortChange() {
  if (!jsonModalPayload) return;
  renderJsonModal();
}

function onJsonModalSearchInput() {
  if (!jsonModalPayload) return;
  applyJsonModalSearch(true);
}

function applyJsonModalSearch(resetActive = false) {
  const code = document.getElementById('jsonModalCode');
  const term = document.getElementById('jsonModalSearch').value;
  jsonModalMatches = [];
  jsonModalMatchIndex = -1;
  if (!term) {
    document.getElementById('jsonModalSearchMeta').textContent = '0/0';
    return;
  }
  const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT, null);
  const regex = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  const textNodes = [];
  while (walker.nextNode()) textNodes.push(walker.currentNode);
  textNodes.forEach(node => {
    const original = node.nodeValue;
    regex.lastIndex = 0;
    if (!regex.test(original)) return;
    regex.lastIndex = 0;
    const frag = document.createDocumentFragment();
    let last = 0;
    let match;
    while ((match = regex.exec(original)) !== null) {
      frag.appendChild(document.createTextNode(original.slice(last, match.index)));
      const mark = document.createElement('mark');
      mark.className = 'json-search-hit';
      mark.textContent = match[0];
      frag.appendChild(mark);
      jsonModalMatches.push(mark);
      last = match.index + match[0].length;
    }
    frag.appendChild(document.createTextNode(original.slice(last)));
    node.parentNode.replaceChild(frag, node);
  });
  if (jsonModalMatches.length) {
    jsonModalMatchIndex = resetActive ? 0 : Math.min(Math.max(jsonModalMatchIndex, 0), jsonModalMatches.length - 1);
    focusJsonModalMatch(jsonModalMatchIndex);
  } else {
    document.getElementById('jsonModalSearchMeta').textContent = '0/0';
  }
}

function focusJsonModalMatch(index) {
  if (!jsonModalMatches.length) return;
  jsonModalMatches.forEach(el => el.classList.remove('active'));
  const i = ((index % jsonModalMatches.length) + jsonModalMatches.length) % jsonModalMatches.length;
  jsonModalMatchIndex = i;
  const target = jsonModalMatches[i];
  target.classList.add('active');
  target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
  document.getElementById('jsonModalSearchMeta').textContent = `${i + 1}/${jsonModalMatches.length}`;
}

function jsonModalSearchNext() {
  if (!jsonModalMatches.length) return;
  focusJsonModalMatch(jsonModalMatchIndex + 1);
}

function jsonModalSearchPrev() {
  if (!jsonModalMatches.length) return;
  focusJsonModalMatch(jsonModalMatchIndex - 1);
}

function jsonSyntaxHighlight(text) {
  const esc = xh(text);
  const tokenized = esc.replace(/("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\btrue\b|\bfalse\b|\bnull\b|-?\d+(?:\.\d+)?(?:[eE][+\-]?\d+)?)/g, token => {
    let cls = 'json-s-number';
    if (token.startsWith('"')) cls = token.endsWith(':') ? 'json-s-key' : 'json-s-string';
    else if (token === 'true' || token === 'false') cls = 'json-s-bool';
    else if (token === 'null') cls = 'json-s-null';
    return `<span class="${cls}">${token}</span>`;
  });
  return tokenized;
}

function jExpandAll(index) {
  document.querySelectorAll(`#jt-${index} .jchildren`).forEach(el => el.classList.remove('hidden'));
  document.querySelectorAll(`#jt-${index} .jtoggle`).forEach(el => el.textContent = '▼');
}

function jCollapseAll(index) {
  document.querySelectorAll(`#jt-${index} .jchildren`).forEach(el => el.classList.add('hidden'));
  document.querySelectorAll(`#jt-${index} .jtoggle`).forEach(el => el.textContent = '▶');
}

function renderJSON(obj, level = 0) {
  if (obj === null) return '<span class="jnull">null</span>';
  if (typeof obj === 'string') {
    if (smartJsonView) {
      const parsed = tryParseStructuredString(obj);
      if (parsed != null) {
        return `<div><span class="js">"${xh(shortContent(obj, 140))}"</span> <span class="mini-pill trace">smart parsed</span><div class="jl">${renderJSON(parsed, level + 1)}</div></div>`;
      }
    }
    return `<span class="js">"${xh(obj)}"</span>`;
  }
  if (typeof obj === 'number') return `<span class="jn">${obj}</span>`;
  if (typeof obj === 'boolean') return `<span class="jb">${obj}</span>`;
  if (typeof obj !== 'object') return xh(String(obj));

  const array = Array.isArray(obj);
  const entries = Object.entries(obj);
  if (!entries.length) return array ? '<span class="jbr">[]</span>' : '<span class="jbr">{}</span>';

  const id = `j${Math.random().toString(36).slice(2, 10)}`;
  let html = `<div class="jl"><span class="jtoggle" onclick="toggleJ('${id}')">▼</span><span class="jbr">${array ? '[' : '{'}</span><div class="jchildren" id="${id}">`;
  entries.forEach(([key, value], idx) => {
    html += `<div class="jl" style="padding-left:${(level + 1) * 18}px">`;
    if (!array) html += `<span class="jk">"${xh(key)}"</span>: `;
    html += renderJSON(value, level + 1);
    if (idx < entries.length - 1) html += '<span class="jbr">,</span>';
    html += '</div>';
  });
  html += `</div><span class="jbr" style="padding-left:${level * 18}px">${array ? ']' : '}'}</span></div>`;
  return html;
}

function toggleSmartJsonView() {
  smartJsonView = !smartJsonView;
  renderTable();
  if (document.getElementById('jsonModal').classList.contains('open')) renderJsonModal();
}

function normalizeStructuredStrings(value, depth = 0) {
  if (depth > 8) return value;
  if (Array.isArray(value)) return value.map(v => normalizeStructuredStrings(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    Object.entries(value).forEach(([k, v]) => {
      out[k] = normalizeStructuredStrings(v, depth + 1);
    });
    return out;
  }
  if (typeof value === 'string') {
    const parsed = tryParseStructuredString(value);
    return parsed != null ? normalizeStructuredStrings(parsed, depth + 1) : value;
  }
  return value;
}

function tryParseStructuredString(input) {
  const s = String(input || '').trim();
  if (!s || s.length < 2) return null;

  const direct = tryJsonParse(s);
  if (direct && typeof direct === 'object') return direct;

  const unescaped = s.replace(/\\"/g, '"');
  const unescapedParsed = tryJsonParse(unescaped);
  if (unescapedParsed && typeof unescapedParsed === 'object') return unescapedParsed;

  const mapParsed = tryParseKeyValueMap(s);
  if (mapParsed) return mapParsed;

  return null;
}

function tryJsonParse(str) {
  try {
    const parsed = JSON.parse(str);
    return parsed;
  } catch {
    return null;
  }
}

function tryParseKeyValueMap(str) {
  let s = str.trim();
  if (!s.includes('=')) return null;
  if (s.startsWith('{') && s.endsWith('}')) s = s.slice(1, -1);
  const pairs = splitTopLevel(s, ',');
  if (!pairs.length) return null;
  const out = {};
  let valid = 0;
  pairs.forEach(pair => {
    const idx = findTopLevelAssign(pair);
    if (idx < 1) return;
    const key = pair.slice(0, idx).trim().replace(/^"|"$/g, '');
    const rawVal = pair.slice(idx + 1).trim();
    if (!key) return;
    out[key] = coerceMapValue(rawVal);
    valid++;
  });
  return valid >= 2 ? out : null;
}

function splitTopLevel(str, sepChar) {
  const out = [];
  let cur = '';
  let depth = 0;
  let inQuote = false;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const prev = i > 0 ? str[i - 1] : '';
    if (ch === '"' && prev !== '\\') inQuote = !inQuote;
    if (!inQuote) {
      if (ch === '{' || ch === '[' || ch === '(') depth++;
      if (ch === '}' || ch === ']' || ch === ')') depth = Math.max(depth - 1, 0);
      if (ch === sepChar && depth === 0) {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function findTopLevelAssign(str) {
  let depth = 0;
  let inQuote = false;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const prev = i > 0 ? str[i - 1] : '';
    if (ch === '"' && prev !== '\\') inQuote = !inQuote;
    if (!inQuote) {
      if (ch === '{' || ch === '[' || ch === '(') depth++;
      if (ch === '}' || ch === ']' || ch === ')') depth = Math.max(depth - 1, 0);
      if (ch === '=' && depth === 0) return i;
    }
  }
  return -1;
}

function coerceMapValue(raw) {
  const s = raw.trim();
  const quoted = s.replace(/^"|"$/g, '');
  if (quoted === 'null') return null;
  if (quoted === 'true') return true;
  if (quoted === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(quoted)) return Number(quoted);
  const parsed = tryParseStructuredString(quoted);
  return parsed != null ? parsed : quoted;
}

function toggleJ(id) {
  const target = document.getElementById(id);
  const toggle = target.parentElement.querySelector('.jtoggle');
  toggle.textContent = target.classList.toggle('hidden') ? '▶' : '▼';
}

function renderStats() {
  const bar = document.getElementById('statsBar');
  bar.style.display = 'flex';
  document.getElementById('sTot').textContent = allLogs.length.toLocaleString();
  document.getElementById('sFilt').textContent = filteredLogs.length.toLocaleString();
  const counts = { ERROR: 0, WARN: 0, INFO: 0, DEBUG: 0 };
  filteredLogs.forEach(log => { if (counts[log.log_level] != null) counts[log.log_level]++; });
  document.getElementById('sErr').textContent = counts.ERROR;
  document.getElementById('sWrn').textContent = counts.WARN;
  document.getElementById('sInf').textContent = counts.INFO;
  document.getElementById('sDbg').textContent = counts.DEBUG;
  document.getElementById('sParseErr').textContent = parseErrors;
  const times = filteredLogs.map(log => log.__time).filter(v => v != null).sort((a, b) => a - b);
  document.getElementById('sSpan').textContent = times.length > 1 ? fmtDur(times[times.length - 1] - times[0]) : '–';
}

function renderPager(totalPages, start, end) {
  showPager(true);
  const info = `Showing ${start + 1}-${end} of ${filteredLogs.length.toLocaleString()}`;
  document.getElementById('pInfoTop').textContent = info;
  document.getElementById('pInfoBot').textContent = info;
  if (pageSize === 0) {
    document.getElementById('pBtnsTop').innerHTML = '';
    document.getElementById('pBtnsBot').innerHTML = '';
    return;
  }
  let html = `<button class="page-btn" onclick="goPage(${currentPage - 1})" ${currentPage === 1 ? 'disabled' : ''}>‹</button>`;
  const max = 7;
  let startPage = Math.max(1, currentPage - Math.floor(max / 2));
  let endPage = Math.min(totalPages, startPage + max - 1);
  if (endPage - startPage < max - 1) startPage = Math.max(1, endPage - max + 1);
  if (startPage > 1) {
    html += `<button class="page-btn" onclick="goPage(1)">1</button>`;
    if (startPage > 2) html += `<span class="page-ellipsis">...</span>`;
  }
  for (let page = startPage; page <= endPage; page++) {
    html += `<button class="page-btn${page === currentPage ? ' active' : ''}" onclick="goPage(${page})">${page}</button>`;
  }
  if (endPage < totalPages) {
    if (endPage < totalPages - 1) html += `<span class="page-ellipsis">...</span>`;
    html += `<button class="page-btn" onclick="goPage(${totalPages})">${totalPages}</button>`;
  }
  html += `<button class="page-btn" onclick="goPage(${currentPage + 1})" ${currentPage === totalPages ? 'disabled' : ''}>›</button>`;
  document.getElementById('pBtnsTop').innerHTML = html;
  document.getElementById('pBtnsBot').innerHTML = html;
  document.getElementById('jumpInput').max = totalPages;
}

function showPager(show) {
  const value = show ? 'flex' : 'none';
  document.getElementById('pagerTop').style.display = value;
  document.getElementById('pagerBot').style.display = value;
}

function goPage(page) {
  const eff = pageSize === 0 ? filteredLogs.length : pageSize;
  const totalPages = Math.ceil(filteredLogs.length / eff);
  if (page < 1 || page > totalPages) return;
  currentPage = page;
  renderTable();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function changePageSize() {
  pageSize = parseInt(document.getElementById('pageSize').value, 10);
  currentPage = 1;
  renderTable();
}

function doJump() {
  const page = parseInt(document.getElementById('jumpInput').value, 10);
  if (!page) return;
  goPage(page);
  document.getElementById('jumpInput').value = '';
}

function toggleColDD() {
  document.getElementById('colDD').classList.toggle('open');
}

function toggleCol(key) {
  cols[key] = !cols[key];
  if (filteredLogs.length) renderTable();
}

function toggleExportMenu() {
  document.getElementById('exportMenu').classList.toggle('open');
}

function doExport(fmt) {
  document.getElementById('exportMenu').classList.remove('open');
  if (!filteredLogs.length) {
    alert('No logs to export!');
    return;
  }
  const logs = filteredLogs.map(stripMeta);
  let content = '';
  let mime = 'text/plain';
  let ext = 'txt';
  if (fmt === 'jsonl') {
    content = logs.map(log => JSON.stringify(log)).join('\n');
    mime = 'text/plain';
    ext = 'jsonl';
  } else if (fmt === 'json') {
    content = JSON.stringify(logs, null, 2);
    mime = 'application/json';
    ext = 'json';
  } else {
    const keys = [...new Set(logs.flatMap(log => Object.keys(log)))];
    const csvRow = values => values.map(value => {
      const s = String(value ?? '');
      return (s.includes(',') || s.includes('"') || s.includes('\n')) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(',');
    content = [csvRow(keys), ...logs.map(log => csvRow(keys.map(key => log[key] != null ? (typeof log[key] === 'object' ? JSON.stringify(log[key]) : log[key]) : '')))].join('\n');
    mime = 'text/csv';
    ext = 'csv';
  }
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `logs-${Date.now()}.${ext}`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  toast(`Exported ${logs.length.toLocaleString()} logs as ${ext.toUpperCase()}`);
}

function clearAll() {
  ['logInput', 'filterTraceId', 'filterAppCode', 'searchContent', 'timeFrom', 'timeTo'].forEach(id => { document.getElementById(id).value = ''; });
  document.getElementById('filterLogLevel').value = '';
  document.getElementById('filterLogType').innerHTML = '<option value="">All Types</option>';
  document.getElementById('filterLogCategory').innerHTML = '<option value="">All Categories</option>';
  document.getElementById('pageSize').value = '50';
  document.getElementById('addFFForm').classList.remove('open');
  allLogs = [];
  filteredLogs = [];
  traceGroups = [];
  fieldFilters = [];
  knownFields = [];
  currentPage = 1;
  pageSize = 50;
  sortField = 'time';
  sortDir = 'desc';
  parseErrors = 0;
  activeTraceId = '';
  activeErrorRowId = '';
  jsonModalPayload = null;
  jsonModalMetaText = '-';
  document.getElementById('jsonModal').classList.remove('open');
  renderChips();
  document.getElementById('statsBar').style.display = 'none';
  document.getElementById('analysisPanel').style.display = 'none';
  document.getElementById('toolbar').style.display = 'none';
  document.getElementById('traceSelect').innerHTML = '<option value="">Select trace</option>';
  showPager(false);
  document.getElementById('tableWrap').innerHTML = `<div class="empty"><div class="empty-icon">📝</div><p>No logs loaded yet. Paste your logs above or load a file.</p></div>`;
}

function selectTrace(traceId, focusRowId = '') {
  activeTraceId = String(traceId || '');
  const group = getActiveTraceGroup();
  if (focusRowId) activeErrorRowId = focusRowId;
  if (group && activeErrorRowId && !group.logs.some(log => log.__rowId === activeErrorRowId)) activeErrorRowId = '';
  if (group && !activeErrorRowId && group.activeError) activeErrorRowId = group.activeError.__rowId;
  renderAnalysis();
  renderTable();
}

function focusTraceWithFilter(traceId, focusRowId = '') {
  const trace = String(traceId || '').trim();
  if (!trace) return;
  document.getElementById('filterTraceId').value = trace;
  activeTraceId = trace;
  if (focusRowId) activeErrorRowId = focusRowId;
  applyFilters();
  if (focusRowId) {
    const idx = filteredLogs.findIndex(log => log.__rowId === focusRowId);
    if (idx >= 0) {
      const eff = pageSize === 0 ? filteredLogs.length : pageSize;
      currentPage = Math.floor(idx / eff) + 1;
      renderTable();
    }
  }
}

function clearTraceSelection() {
  activeErrorRowId = '';
  activeTraceId = traceGroups.length ? traceGroups[0].traceId : '';
  renderAnalysis();
  renderTable();
}

function onTraceSelectChange() {
  activeErrorRowId = '';
  selectTrace(document.getElementById('traceSelect').value);
}

function focusLogByRowId(rowId) {
  const index = filteredLogs.findIndex(log => log.__rowId === rowId);
  if (index < 0) return;
  const eff = pageSize === 0 ? filteredLogs.length : pageSize;
  currentPage = Math.floor(index / eff) + 1;
  renderTable();
  const row = document.getElementById(`row-${index}`);
  if (row) {
    row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (filteredLogs[index].__traceId) selectTrace(filteredLogs[index].__traceId, rowId);
  }
}

function focusAppInTrace(appcode) {
  const group = getActiveTraceGroup();
  if (!group) return;
  const target = group.logs.find(log => log.__appcode === appcode);
  if (target) focusLogByRowId(target.__rowId);
}

function fmtTime(ts) {
  try {
    const d = new Date(ts);
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`;
  } catch {
    return String(ts);
  }
}

function fmtDur(ms) {
  if (ms == null || Number.isNaN(ms)) return '0ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(2)}s`;
  if (ms < 3600000) return `${Math.floor(ms / 60000)}m ${Math.floor((ms % 60000) / 1000)}s`;
  return `${Math.floor(ms / 3600000)}h ${Math.floor((ms % 3600000) / 60000)}m`;
}

function offsetLabel(ms) {
  return ms < 1000 ? `+${Math.round(ms)}ms` : `+${(ms / 1000).toFixed(2)}s`;
}

function shortTrace(traceId) {
  return traceId.length > 22 ? `${traceId.slice(0, 10)}...${traceId.slice(-6)}` : traceId;
}

function shortContent(text, maxLen) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length <= maxLen ? clean : `${clean.slice(0, maxLen - 3)}...`;
}

function stripMeta(value) {
  if (Array.isArray(value)) return value.map(stripMeta);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  Object.entries(value).forEach(([key, val]) => {
    if (!key.startsWith('__')) out[key] = stripMeta(val);
  });
  return out;
}

function numberOrNull(value) {
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function hlText(html, term) {
  if (!term) return html;
  return html.replace(new RegExp(`(${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'), '<mark class="highlight">$1</mark>');
}

function xh(text) {
  const div = document.createElement('div');
  div.textContent = String(text ?? '');
  return div.innerHTML;
}

function jsq(text) {
  return String(text ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function clamp(num, min, max) {
  return Math.min(Math.max(num, min), max);
}

function toast(message) {
  const toastEl = document.createElement('div');
  toastEl.className = 'toast';
  toastEl.textContent = message;
  document.body.appendChild(toastEl);
  setTimeout(() => toastEl.remove(), 2500);
}

['filterTraceId', 'filterAppCode', 'searchContent'].forEach(id => {
  document.getElementById(id).addEventListener('input', () => { if (allLogs.length) applyFilters(); });
});
['filterLogLevel', 'filterLogType', 'filterLogCategory'].forEach(id => {
  document.getElementById(id).addEventListener('change', () => { if (allLogs.length) applyFilters(); });
});
['timeFrom', 'timeTo'].forEach(id => {
  document.getElementById(id).addEventListener('change', () => { if (allLogs.length) applyFilters(); });
});
document.getElementById('ff_value').addEventListener('keypress', event => {
  if (event.key === 'Enter') addFF();
});

document.addEventListener('click', event => {
  if (!event.target.closest('.export-wrap')) document.getElementById('exportMenu').classList.remove('open');
  if (!event.target.closest('.col-wrap')) document.getElementById('colDD').classList.remove('open');
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (document.getElementById('jsonModal').classList.contains('open')) {
      closeJsonModal();
      return;
    }
    document.querySelectorAll('.detail-row.show').forEach(row => row.classList.remove('show'));
    document.querySelectorAll('.expand-icon').forEach(icon => { icon.textContent = '▶'; });
    document.querySelectorAll('tbody tr.expanded').forEach(row => row.classList.remove('expanded'));
    document.getElementById('colDD').classList.remove('open');
    document.getElementById('exportMenu').classList.remove('open');
  }
});

renderChips();
