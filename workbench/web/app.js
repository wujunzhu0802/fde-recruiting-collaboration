/* 招聘协同工作台前端 — hash 路由：可跳转、可后退、可深链、无构建步骤 */
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
let state = { user: null, reviews: [], summary: null, kb: [], audit: [], evaluation: null, draft: null };
let authToken = sessionStorage.getItem('wb_token') || '';
let routeSeq = 0;

function withToken(path) {
  return path + (path.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(authToken);
}
async function api(path, options = {}) {
  const opts = Object.assign({ credentials: 'same-origin', headers: {} }, options);
  if (opts.body && typeof opts.body !== 'string') {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(withToken(path), opts);
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { detail: text }; }
  if (!res.ok) throw new Error(data.detail || data.error || ('请求失败 ' + res.status));
  return data;
}
function toast(msg) {
  const el = $('#toast'); el.textContent = msg; el.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => el.hidden = true, 3400);
}
function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function fmtTime(ts) {
  return ts ? new Date(ts * 1000).toLocaleString('zh-CN') : '—';
}
const ROLE_CN = { consultant:'招聘顾问', coordinator:'排期协调员', quality:'质量复核', client:'客户岗位负责人', engineer:'系统工程师' };
const KIND_CN = { must:'必备', preferred:'偏好', clarify:'待澄清' };
const STATE_CN = { draft:'草稿', needs_review:'待核对', ready_for_review:'待人工确认', confirmed:'已确认', returned:'已退回' };
const STATUS_CN = { blocked:'存在阻断', needs_review:'待核对', ready_for_review:'待人工确认' };
const ACTION_CN = { check:'核对', ask:'知识问答', confirmed:'确认通过', returned:'退回补充' };
const CAN_CHECK = ['consultant', 'coordinator', 'quality'];
const CAN_DECIDE = ['quality', 'client'];
const OPEN_STATES = ['draft', 'needs_review'];

/* ---------- auth ---------- */
async function loadDemo() {
  const list = await api('/api/demo-accounts');
  $('#demo-accounts').innerHTML = list.map(a => `
    <div class="demo-row" data-email="${esc(a.email)}" data-pass="${esc(a.password)}">
      <div><b>${esc(a.label)}</b><small>${esc(a.email)}</small></div><button type="button">填入</button>
    </div>`).join('');
  $$('#demo-accounts .demo-row').forEach(row => row.addEventListener('click', () => {
    $('#login-email').value = row.dataset.email;
    $('#login-pass').value = row.dataset.pass;
  }));
}
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const d = await api('/api/login', { method:'POST', body:{ email:$('#login-email').value, password:$('#login-pass').value } });
    authToken = d.token; sessionStorage.setItem('wb_token', authToken);
    await boot();
  } catch (err) { toast(err.message); }
});
$('#logout').addEventListener('click', () => {
  authToken = ''; state.user = null; sessionStorage.removeItem('wb_token');
  history.replaceState(null, '', '#/overview');
  location.reload();
});

/* ---------- boot ---------- */
async function boot() {
  try {
    state.user = await api('/api/me');
    $('#auth').hidden = true; $('#shell').hidden = false;
    $('#identity').textContent = state.user.email;
    $('#role-tag').textContent = ROLE_CN[state.user.role] || state.user.role;
    const h = await api('/api/health');
    $('#rule-pill').textContent = '规则 ' + h.rule_version;
    await refresh();
    if (!location.hash || location.hash === '#') history.replaceState(null, '', '#/overview');
    renderRoute();
  } catch (err) {
    state.user = null;
    $('#auth').hidden = false; $('#shell').hidden = true;
    if (authToken) toast('登录已过期，请重新登录');
  }
}
async function refresh() {
  state.reviews = await api('/api/reviews');
  state.summary = await api('/api/summary');
  state.kb = await api('/api/knowledge');
  state.audit = await api('/api/audit');
  state.evaluation = await api('/api/evaluation');
  if (!state.draft) state.draft = state.reviews[0] ? clone(state.reviews[0].body) : blankPayload();
  renderOverview(); renderFeedback(); renderSchedule(); renderDecision(); renderAudit(); renderKB(); renderEvaluation(); renderBriefForm();
  if (parseRoute().name === 'review') renderRoute();
}
function clone(o) { return JSON.parse(JSON.stringify(o)); }
function blankPayload() {
  return { brief:{ job_id:'', version:1, owner:'', location:'', headcount:1, source_id:'', conditions:[] },
           feedback:[], schedule:[], adapter_mode:'stub', model_mode:'disabled' };
}

/* ---------- routing ---------- */
const ROUTES = {
  overview:['工作台概览','需求澄清 → 反馈对照 → 排期 → 人工确认','工作台 / 概览'],
  brief:['岗位需求澄清','区分必备 / 偏好 / 待澄清，并标注原文出处','工作台 / 需求澄清'],
  feedback:['面试反馈对照','每条反馈对齐岗位版本与条件编号','工作台 / 反馈对照'],
  schedule:['排期核对','同一面试官时间不得重叠','工作台 / 排期'],
  decision:['人工确认','阻断不可通过；修改需新建核对单','工作台 / 人工确认'],
  knowledge:['知识库问答','Harness 四步轨迹 · 原文摘录','工作台 / 知识库'],
  audit:['审计与轨迹','留痕、版本与人工决定','工作台 / 审计'],
  evaluation:['智能体系统评价对照','三把标尺 · 查到 / 未查到的结构化证据','工作台 / 评价对照'],
  review:['核对单详情','一条核对单的完整证据与决定','工作台 / 核对单 / 详情']
};
function parseRoute() {
  let raw = (location.hash || '').replace(/^#\/?/, '');
  try { raw = decodeURIComponent(raw); } catch (e) { /* ignore malformed hash */ }
  const [name, id] = raw.split('/');
  if (name === 'review' && id) return { name:'review', id };
  return ROUTES[name] ? { name, id:null } : { name:'overview', id:null };
}
function go(name, id) {
  const target = '#/' + name + (id ? '/' + encodeURIComponent(id) : '');
  if (location.hash === target) renderRoute();
  else location.hash = target;
}
window.addEventListener('hashchange', renderRoute);
async function renderRoute() {
  if (!state.user) return;
  const route = parseRoute();
  const seq = ++routeSeq;
  if (route.name === 'review') {
    let r = state.reviews.find(x => x.id === route.id);
    if (!r) {
      try { r = await api('/api/reviews/' + encodeURIComponent(route.id)); state.reviews.unshift(r); }
      catch (err) { r = null; }
    }
    if (seq !== routeSeq) return;
    renderReview(r, route.id);
  }
  $$('aside nav a').forEach(a => {
    const active = a.dataset.page === route.name || (route.name === 'review' && a.dataset.page === 'overview');
    a.classList.toggle('active', active);
    if (active) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  $$('.page').forEach(p => p.hidden = true);
  const page = $('#page-' + route.name);
  if (page) page.hidden = false;
  const meta = ROUTES[route.name] || ROUTES.overview;
  $('#page-title').textContent = meta[0];
  $('#page-sub').textContent = meta[1];
  $('#breadcrumb').textContent = meta[2] + (route.name === 'review' ? ' · ' + route.id : '');
  window.scrollTo({ top: 0, behavior: 'auto' });
}
document.addEventListener('click', e => {
  const g = e.target.closest('[data-goto]');
  if (!g) return;
  e.preventDefault();
  go(g.dataset.goto);
});

/* ---------- shared render helpers ---------- */
function issuesHtml(issues) {
  if (!issues || !issues.length) return '<div class="issue ok">✓ 未发现阻断问题，可进入人工确认。</div>';
  return issues.map(i => `<div class="issue ${esc(i.severity)}"><span class="code">${esc(i.code)}</span><span>${esc(i.message)} <span class="muted">(${esc(i.field)})</span></span></div>`).join('');
}
function decisionActions(r, showNotice) {
  if (!OPEN_STATES.includes(r.state)) {
    return `<div class="issue ok">该核对单已${esc(STATE_CN[r.state] || r.state)}，如需修改请新建核对单。</div>`;
  }
  if (!CAN_DECIDE.includes(state.user.role)) {
    return showNotice ? `<div class="notice" style="margin:14px 0 0">当前角色无确认权限；可用「质量复核」或「客户岗位负责人」账号登录体验。</div>` : '';
  }
  return `<div class="decision-actions">
    <button class="btn-primary sm" data-decide="confirmed" data-rid="${esc(r.id)}">确认通过</button>
    <button class="btn-ghost" data-decide="returned" data-rid="${esc(r.id)}">退回补充</button>
  </div>`;
}
function reviewCard(r, showNotice) {
  const b = r.body.brief;
  return `<div class="card" data-state="${esc(r.state)}">
    <div class="card-top">
      <div>
        <b>${esc(b.job_id)}</b> · v${esc(b.version)} <span class="badge ${esc(r.state)}">${esc(STATE_CN[r.state] || r.state)}</span>
        <div class="card-meta">${esc(b.owner)} · ${esc(b.location)} · ${esc(r.actor)} · ${fmtTime(r.created)} · 修订 r${r.revision}</div>
      </div>
      <a class="btn-ghost" href="#/review/${encodeURIComponent(r.id)}">查看详情 →</a>
    </div>
    ${issuesHtml(r.result.issues)}
    ${decisionActions(r, showNotice)}
  </div>`;
}
function feedbackTable(r) {
  const fb = r.body.feedback || [], byId = Object.fromEntries((r.body.brief.conditions || []).map(c => [c.id, c]));
  return `<div class="panel">
    <div class="panel-head"><h3>面试反馈对照（${esc(r.body.brief.job_id)} v${esc(r.body.brief.version)}）</h3><span class="muted">共 ${fb.length} 条</span></div>
    ${fb.length ? `<table><thead><tr><th>反馈内容</th><th>引用版本</th><th>条件编号</th><th>记录位置</th><th>对照结果</th></tr></thead><tbody>
    ${fb.map(f => {
      const stale = f.brief_version !== r.body.brief.version, unknown = !byId[f.condition_id];
      const cls = stale || unknown ? 'returned' : 'confirmed';
      const txt = stale ? '旧版本 · 转人工' : (unknown ? '未对齐 · 转人工' : '已对齐');
      return `<tr><td>${esc(f.text || '')}</td><td>v${esc(f.brief_version)}</td><td>${esc(f.condition_id)}</td><td>${esc(f.evidence_ref)}</td>
        <td><span class="badge ${cls}">${txt}</span></td></tr>`;
    }).join('')}</tbody></table>` : '<p class="muted">该核对单没有面试反馈。</p>'}
  </div>`;
}
function scheduleTable(r) {
  const sc = r.body.schedule || [];
  return `<div class="panel">
    <div class="panel-head"><h3>面试官排期</h3><span class="muted">共 ${sc.length} 段</span></div>
    ${sc.length ? `<table><thead><tr><th>面试官</th><th>开始</th><th>结束</th><th>状态</th></tr></thead><tbody>
    ${sc.map((s, i) => {
      const conflict = (r.result.issues || []).some(x => x.code === 'SCHEDULE_CONFLICT' && x.field === `schedule[${i}]`);
      return `<tr><td>${esc(s.interviewer_id)}</td><td>${esc(s.start)}</td><td>${esc(s.end)}</td>
        <td>${conflict ? '<span class="badge returned">时间重叠 · 需协调</span>' : '<span class="badge confirmed">正常</span>'}</td></tr>`;
    }).join('')}</tbody></table>` : '<p class="muted">该核对单没有排期记录。</p>'}
  </div>`;
}

/* ---------- overview / decision ---------- */
function renderOverview() {
  $('#stat-reviews').textContent = state.summary.reviews;
  $('#stat-audits').textContent = state.summary.audits;
  $('#review-list').innerHTML = state.reviews.map(r => reviewCard(r, false)).join('')
    || '<div class="card muted">还没有核对单，去「岗位需求澄清」新建一张。</div>';
}
function renderDecision() {
  const open = state.reviews.filter(r => OPEN_STATES.includes(r.state));
  $('#decision-list').innerHTML = open.map(r => reviewCard(r, true)).join('')
    || `<div class="card muted">${CAN_DECIDE.includes(state.user.role) ? '没有待确认的核对单。' : '当前角色无确认权限，可切换质量复核或客户岗位负责人账号体验。'}</div>`;
}

/* ---------- review detail ---------- */
function renderReview(r, id) {
  if (!r) {
    $('#review-state').textContent = '';
    $('#review-detail').innerHTML = `<div class="card muted">找不到核对单 ${esc(id)}，可能已被删除。<br><a href="#/overview" class="btn-ghost" style="margin-top:12px">返回列表</a></div>`;
    return;
  }
  const b = r.body.brief;
  $('#review-state').className = 'badge ' + r.state;
  $('#review-state').textContent = STATE_CN[r.state] || r.state;
  const related = state.audit.filter(a => (a.detail || '').includes(r.id)).slice(0, 8);
  $('#review-detail').innerHTML = `
    <div class="detail-grid">
      <div class="panel">
        <div class="panel-head"><h3>岗位简报</h3><span class="muted">${esc(b.job_id)} · v${esc(b.version)}</span></div>
        <div class="kv">
          <span>岗位负责人</span><span>${esc(b.owner)}</span>
          <span>工作地点</span><span>${esc(b.location)}</span>
          <span>招聘人数</span><span>${esc(b.headcount)}</span>
          <span>来源编号</span><span>${esc(b.source_id)}</span>
          <span>创建 / 修订</span><span>${fmtTime(r.created)} · r${r.revision}</span>
        </div>
        <div class="mini-head">岗位条件</div>
        ${(b.conditions || []).map(c => `<div class="detail-cond">
          <div class="row"><span><span class="badge ${esc(c.kind)}">${esc(KIND_CN[c.kind] || c.kind)}</span> <b>${esc(c.id)}</b> ${esc(c.text)}</span></div>
          <div class="src">出处：${esc(c.source)}</div>
        </div>`).join('') || '<p class="muted">没有岗位条件。</p>'}
      </div>
      <div class="panel">
        <div class="panel-head"><h3>核对结论</h3><span class="badge ${esc(r.result.status)}">${esc(STATUS_CN[r.result.status] || r.result.status)}</span></div>
        <div class="detail-stamp">规则 ${esc(r.result.rule_version)} · 输入摘要 ${esc((r.result.source_hash || '').slice(0, 14))}…</div>
        ${issuesHtml(r.result.issues)}
        ${decisionActions(r, true)}
      </div>
    </div>
    <div class="panel">${feedbackTable(r).replace(/^<div class="panel">|<\/div>$/g, '')}</div>
    <div class="panel">${scheduleTable(r).replace(/^<div class="panel">|<\/div>$/g, '')}</div>
    <div class="panel">
      <div class="panel-head"><h3>相关操作留痕</h3><span class="muted">共 ${related.length} 条</span></div>
      ${related.length ? `<table><thead><tr><th>时间</th><th>身份</th><th>动作</th><th>详情</th></tr></thead><tbody>
        ${related.map(a => `<tr><td>${fmtTime(a.ts)}</td><td>${esc(a.actor)}</td>
          <td><span class="badge draft">${esc(ACTION_CN[a.action] || a.action)}</span></td>
          <td><span class="muted">${esc(a.detail).slice(0, 140)}</span></td></tr>`).join('')}
      </tbody></table>` : '<p class="muted">暂无相关操作留痕。</p>'}
    </div>`;
}

/* ---------- brief editor ---------- */
function renderBriefForm() {
  const b = state.draft.brief;
  $('#brief-form').innerHTML = `
    <div class="field-row"><label>岗位编号</label><input id="job_id" value="${esc(b.job_id)}"></div>
    <div class="field-row"><label>岗位版本</label><input id="ver" type="number" min="1" value="${esc(b.version)}"></div>
    <div class="field-row"><label>岗位负责人</label><input id="f-owner" value="${esc(b.owner)}"></div>
    <div class="field-row"><label>工作地点</label><input id="f-loc" value="${esc(b.location)}"></div>
    <div class="field-row"><label>招聘人数</label><input id="f-hc" type="number" min="1" value="${esc(b.headcount)}"></div>
    <div class="field-row"><label>来源编号</label><input id="f-src" value="${esc(b.source_id)}"></div>
    <div class="section-head" style="margin:14px 0 6px"><h3 style="font-size:13px">岗位条件</h3><button class="btn-ghost" id="add-cond">+ 添加条件</button></div>
    <div class="kind-legend"><span class="badge must">必备</span><span class="badge preferred">偏好</span><span class="badge clarify">待澄清</span><span class="muted" style="font-size:12px">每条都要有原文出处</span></div>
    <div id="cond-list">${(b.conditions || []).map((c, i) => `
      <div class="cond">
        <div class="cond-head">
          <input type="text" value="${esc(c.id)}" data-c="id" placeholder="条件ID">
          <select data-c="kind">
            ${['must','preferred','clarify'].map(k => `<option value="${k}" ${c.kind === k ? 'selected' : ''}>${KIND_CN[k]}</option>`).join('')}
          </select>
          <button class="btn-ghost" data-del="${i}">删</button>
        </div>
        <input type="text" value="${esc(c.text)}" data-c="text" placeholder="条件原文" style="width:100%;margin-bottom:6px">
        <input type="text" class="src" value="${esc(c.source)}" data-c="source" placeholder="出处（页码 / 记录位置）">
      </div>`).join('')}</div>`;
  $$('#cond-list input, #cond-list select').forEach(el => el.addEventListener('change', () => {
    const i = +el.closest('.cond').querySelector('[data-del]').dataset.del;
    state.draft.brief.conditions[i][el.dataset.c] = el.value;
  }));
  $$('[data-del]').forEach(btn => btn.addEventListener('click', () => {
    state.draft.brief.conditions.splice(+btn.dataset.del, 1); syncBriefFields(); renderBriefForm();
  }));
  $('#add-cond').addEventListener('click', () => {
    syncBriefFields();
    state.draft.brief.conditions.push({ id:'C' + (state.draft.brief.conditions.length + 1), kind:'preferred', text:'', source:'' });
    renderBriefForm();
  });
}
function syncBriefFields() {
  const b = state.draft.brief;
  const map = { 'job_id':'job_id','ver':'version','f-owner':'owner','f-loc':'location','f-hc':'headcount','f-src':'source_id' };
  for (const [id, key] of Object.entries(map)) {
    const el = document.getElementById(id);
    if (el) b[key] = (key === 'version' || key === 'headcount') ? +el.value : el.value;
  }
}
$('#run-check').addEventListener('click', async () => {
  syncBriefFields();
  const payload = {
    brief: state.draft.brief, feedback: state.draft.feedback, schedule: state.draft.schedule,
    adapter_mode:'stub', model_mode:'disabled'
  };
  try {
    const r = await api('/api/reviews/check', { method:'POST', body:{ body:payload } });
    showCheckResult(r.result, r.id); toast('核对单已生成：' + r.id);
    await refresh();
  } catch (err) { toast(err.message); }
});
function showCheckResult(result, rid) {
  $('#check-result').innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:8px">
      <b>${esc(result.summary)}</b><span class="badge ${esc(result.status)}">${esc(STATUS_CN[result.status] || result.status)}</span></div>
    <div class="muted" style="font-size:11.5px;margin-bottom:8px">规则 ${esc(result.rule_version)} · 输入摘要 ${esc((result.source_hash || '').slice(0, 12))}…</div>
    ${issuesHtml(result.issues)}
    ${rid ? `<div class="result-foot"><a class="btn-ghost" href="#/review/${encodeURIComponent(rid)}">查看生成的核对单 →</a></div>` : ''}`;
}

/* ---------- feedback / schedule pages ---------- */
function renderFeedback() {
  const r = state.reviews[0];
  $('#feedback-view').innerHTML = r ? feedbackTable(r) : '<div class="card muted">暂无数据</div>';
}
function renderSchedule() {
  const r = state.reviews[0];
  $('#schedule-view').innerHTML = r ? scheduleTable(r) : '<div class="card muted">暂无数据</div>';
}

/* ---------- knowledge ---------- */
function renderKB() {
  $('#kb-list').innerHTML = state.kb.map(p => `<div class="card kb-card">
    <div class="card-top"><b>${esc(p.title)}</b><span class="badge ${p.tier === 'pro' ? 'preferred' : 'confirmed'}">${p.tier === 'pro' ? '专业' : '基础'}</span></div>
    <p>${esc(p.body)}</p><div>${(p.tags || []).map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div>
    <div class="card-meta">${esc(p.id)} · ${esc(p.tier)}${p.source_url
      ? ` · <a href="${esc(p.source_url)}" target="_blank" rel="noopener">来源链接</a>`
      : (p.source_label ? ` · ${esc(p.source_label)}` : '')}</div></div>`).join('');
}
$('#ask-btn').addEventListener('click', async () => {
  const q = $('#ask-input').value.trim(); if (!q) { toast('请输入问题'); return; }
  try {
    const d = await api('/api/ask', { method:'POST', body:{ question:q } });
    const agentMeta = d.agent ? `<div class="card-meta" style="margin-bottom:10px">智能体 ${esc(d.agent.agent.name)} · 工具 ${esc((d.agent.tools || []).join(' / '))} · 记忆 ${(d.memory || []).length} 条</div>` : '';
    $('#ask-answer').innerHTML = `${agentMeta}<div style="display:flex;justify-content:space-between;margin-bottom:8px;gap:8px"><b>${esc(d.mode)}</b><span class="muted">${d.sources.length} 条出处${d.model && d.model.used ? ' · 模型已调用' : ''}</span></div>
      <div style="white-space:pre-wrap;font-size:12.5px">${esc(d.answer)}</div>
      ${d.sources.map(s => {
        const src = s.source_url
          ? ` · <a href="${esc(s.source_url)}" target="_blank" rel="noopener">${esc(s.source_label || '查看来源')}</a>`
          : (s.source_label ? ` · ${esc(s.source_label)}` : '');
        return `<div class="card-meta" style="margin-top:8px">出处：${esc(s.page_id)} ${esc(s.title)} · 匹配 ${s.score}${src}</div>`;
      }).join('')}`;
    $('#ask-trace').innerHTML = (d.trace || []).map(t => `<div class="trace-step ${t.ok ? 'ok' : 'no'}">
      <span class="n">${t.step}</span><div><b>${esc(t.name)}</b><small>${esc(t.detail)}</small></div></div>`).join('');
  } catch (err) { toast(err.message); }
});
$('#ask-input').addEventListener('keydown', e => { if (e.key === 'Enter') $('#ask-btn').click(); });

/* ---------- audit ---------- */
function renderAudit() {
  $('#audit-list').innerHTML = `<table><thead><tr><th>时间</th><th>身份</th><th>角色</th><th>动作</th><th>详情</th></tr></thead><tbody>
    ${state.audit.map(a => `<tr><td>${fmtTime(a.ts)}</td><td>${esc(a.actor)}</td><td>${esc(a.role)}</td>
      <td><span class="badge ${a.action === 'confirmed' ? 'confirmed' : (a.action === 'returned' ? 'returned' : 'draft')}">${esc(ACTION_CN[a.action] || a.action)}</span></td>
      <td><span class="muted">${esc(a.detail).slice(0, 120)}</span></td></tr>`).join('')}
  </tbody></table>`;
}

/* ---------- evaluation ---------- */
function statusBadge(text, kind) {
  const cls = kind === 'ok' ? 'confirmed' : (kind === 'warn' ? 'needs_review' : 'returned');
  return `<span class="badge ${cls}">${esc(text)}</span>`;
}
function evalEssenceItem(name, found, detail, extra) {
  return `<div class="eval-item compact">
    <div class="card-top"><b>${esc(name)}</b>${statusBadge(found ? '已查到' : '未查到', found ? 'ok' : 'no')}</div>
    <div class="muted" style="font-size:12px">${esc(detail)}</div>${extra || ''}</div>`;
}
function renderEvaluation() {
  const e = state.evaluation;
  if (!e) return;
  const vClass = e.verdict === '符合' ? 'confirmed' : (e.verdict === '部分符合' ? 'needs_review' : 'returned');
  $('#eval-verdict').innerHTML = `<div class="verdict-main">
      <span class="muted">综合判定</span><h3 class="badge ${vClass}">${esc(e.verdict)}</h3>
      <p>${esc(e.verdict_note)}</p></div>
    <p class="muted">${esc(e.disclaimer)}</p>`;
  $('#eval-task-count').textContent = `${e.tasks_found} / ${e.tasks.length} 已查到`;
  $('#eval-tasks').innerHTML = e.tasks.map(d => `<div class="eval-item">
      <div class="card-top"><b>${esc(d.title)}</b>${statusBadge(d.found ? '已查到' : '未查到', d.found ? 'ok' : 'no')}</div>
      <div class="card-meta">${esc(d.path)}</div>
      <p>${esc(d.excerpt || '')}</p>
      ${d.found ? `<a class="btn-ghost sm" href="${esc(d.url)}" target="_blank" rel="noopener">查看原文 →</a>` : ''}
    </div>`).join('');
  $('#eval-frameworks').innerHTML = e.frameworks.map(f => {
    const configured = f.status.includes('已配置');
    return `<div class="eval-item compact">
      <div class="card-top"><b>${esc(f.name)}</b>${statusBadge(configured ? '接口兼容' : '未接入', configured ? 'ok' : 'no')}</div>
      <div class="muted" style="font-size:12px">${esc(f.note)}</div>
    </div>`;
  }).join('');
  const s = e.essence;
  $('#eval-essence').innerHTML = [
    evalEssenceItem('可运行代码', s.code.found,
      `${s.code.health} · ${s.code.runnable} · ${s.code.evidence.length} 个核心文件`),
    evalEssenceItem('模型接入', s.model_access.found,
      `${s.model_access.adapters.join(' / ')}；${s.model_access.note}`,
      `<div class="card-meta">运行时配置：${s.model_access.configured ? '已配置' : '未配置'} · provider ${esc(s.model_access.provider)}</div>`),
    evalEssenceItem('智能体机制', s.mechanisms.found,
      `${s.mechanisms.items.length} 类机制：${s.mechanisms.items.map(i => i.name).join('、')}`),
  ].join('');
}

/* ---------- decision ---------- */
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-decide]'); if (!b) return;
  e.preventDefault();
  const rid = b.dataset.rid, dec = b.dataset.decide;
  const note = prompt(dec === 'confirmed' ? '确认意见：' : '退回原因：', dec === 'confirmed' ? '核对通过' : '请补充材料');
  if (!note) return;
  const r = state.reviews.find(x => x.id === rid);
  if (!r) { toast('核对单不存在'); return; }
  try {
    await api(`/api/reviews/${rid}/decision`, { method:'POST', body:{ revision:r.revision, decision:dec, note } });
    toast('已' + (dec === 'confirmed' ? '确认' : '退回'));
    await refresh();
  } catch (err) { toast(err.message); }
});

loadDemo().then(boot).catch(e => toast(e.message));
