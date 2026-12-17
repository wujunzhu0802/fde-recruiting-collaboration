/* 招聘协同工作台前端 — 无构建步骤，围绕 fsg-recruiting 业务动线 */
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
let state = { user: null, reviews: [], summary: null, kb: [], draft: null };
let authToken = sessionStorage.getItem('wb_token') || '';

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
const ROLE_CN = { consultant:'招聘顾问', coordinator:'排期协调员', quality:'质量复核', client:'客户岗位负责人', engineer:'系统工程师' };
const KIND_CN = { must:'必备', preferred:'偏好', clarify:'待澄清' };
const CAN_CHECK = ['consultant', 'coordinator', 'quality'];
const CAN_DECIDE = ['quality', 'client'];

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
  authToken = ''; sessionStorage.removeItem('wb_token'); location.reload();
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
    showPage('overview');
  } catch (err) {
    $('#auth').hidden = false; $('#shell').hidden = true;
    if (authToken) toast('登录已过期，请重新登录');
  }
}
async function refresh() {
  state.reviews = await api('/api/reviews');
  state.summary = await api('/api/summary');
  state.kb = await api('/api/knowledge');
  if (!state.draft) state.draft = state.reviews[0] ? clone(state.reviews[0].body) : blankPayload();
  renderOverview(); renderFeedback(); renderSchedule(); renderAudit(); renderKB(); renderBriefForm();
}
function clone(o) { return JSON.parse(JSON.stringify(o)); }
function blankPayload() {
  return { brief:{ job_id:'', version:1, owner:'', location:'', headcount:1, source_id:'', conditions:[] },
           feedback:[], schedule:[], adapter_mode:'stub', model_mode:'disabled' };
}

/* ---------- navigation ---------- */
const TITLES = {
  overview:['工作台概览','需求澄清 → 反馈对照 → 排期 → 人工确认'],
  brief:['岗位需求澄清','区分必备 / 偏好 / 待澄清，并标注原文出处'],
  feedback:['面试反馈对照','每条反馈对齐岗位版本与条件编号'],
  schedule:['排期核对','同一面试官时间不得重叠'],
  knowledge:['知识库问答','Harness 四步轨迹 · 原文摘录'],
  audit:['审计与轨迹','留痕、版本与人工决定']
};
function showPage(name) {
  $$('aside nav button').forEach(b => b.classList.toggle('active', b.dataset.page === name));
  $$('.page').forEach(p => p.hidden = true);
  $('#page-' + name).hidden = false;
  $('#page-title').textContent = TITLES[name][0];
  $('#page-sub').textContent = TITLES[name][1];
}
$$('aside nav button').forEach(b => b.addEventListener('click', () => showPage(b.dataset.page)));
document.addEventListener('click', e => {
  const g = e.target.closest('[data-goto]');
  if (g) showPage(g.dataset.goto);
});

/* ---------- overview ---------- */
function renderOverview() {
  $('#stat-reviews').textContent = state.summary.reviews;
  $('#stat-audits').textContent = state.summary.audits;
  $('#review-list').innerHTML = state.reviews.map(r => {
    const issues = r.result.issues || [];
    const open = r.state === 'draft' || r.state === 'needs_review';
    return `<div class="card">
      <div class="card-top">
        <div><b>${esc(r.body.brief.job_id)}</b> · v${esc(r.body.brief.version)}
          <span class="badge ${esc(r.state)}">${esc(r.state)}</span>
          <div class="card-meta">${esc(r.body.brief.owner)} · ${esc(r.body.brief.location)} · ${esc(r.actor)} · ${new Date(r.created*1000).toLocaleString('zh-CN')} · 修订 r${r.revision}</div>
        </div>
        <button class="btn-ghost" data-view="${esc(r.id)}">查看详情</button>
      </div>
      ${issues.length ? issues.map(i => `<div class="issue ${esc(i.severity)}"><span class="code">${esc(i.code)}</span><span>${esc(i.message)} <span class="muted">(${esc(i.field)})</span></span></div>`).join('')
        : '<div class="issue" style="background:var(--green-l);color:var(--green-d)">✓ 无阻断问题，可进入人工确认</div>'}
      ${open && CAN_DECIDE.includes(state.user.role) ? `<div style="margin-top:12px;display:flex;gap:8px">
        <button class="btn-primary sm" data-decide="confirmed" data-rid="${esc(r.id)}">确认通过</button>
        <button class="btn-ghost" data-decide="returned" data-rid="${esc(r.id)}">退回补充</button>
      </div>` : ''}
    </div>`;
  }).join('') || '<p class="muted">还没有核对单，去「岗位需求澄清」新建一张。</p>';
  $$('[data-view]').forEach(b => b.addEventListener('click', () => {
    const r = state.reviews.find(x=>x.id===b.dataset.view);
    if (r) { state.draft = clone(r.body); renderBriefForm(); showPage('brief'); showCheckResult(r.result); }
  }));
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
    <div id="cond-list">${(b.conditions||[]).map((c,i)=>`
      <div class="cond">
        <div class="cond-head">
          <input type="text" value="${esc(c.id)}" data-c="id" placeholder="条件ID">
          <select data-c="kind">
            ${['must','preferred','clarify'].map(k=>`<option value="${k}" ${c.kind===k?'selected':''}>${KIND_CN[k]}</option>`).join('')}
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
    state.draft.brief.conditions.push({ id:'C'+(state.draft.brief.conditions.length+1), kind:'preferred', text:'', source:'' });
    renderBriefForm();
  });
}
function syncBriefFields() {
  const b = state.draft.brief;
  const map = { 'job_id':'job_id','ver':'version','f-owner':'owner','f-loc':'location','f-hc':'headcount','f-src':'source_id' };
  for (const [id,key] of Object.entries(map)) {
    const el = document.getElementById(id);
    if (el) b[key] = (key==='version'||key==='headcount') ? +el.value : el.value;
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
    showCheckResult(r.result); toast('核对单已生成：' + r.id);
    await refresh();
  } catch (err) { toast(err.message); }
});
function showCheckResult(result) {
  const issues = result.issues || [];
  $('#check-result').innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
      <b>${esc(result.summary)}</b><span class="badge ${esc(result.status)}">${esc(result.status)}</span></div>
    <div class="muted" style="font-size:11.5px;margin-bottom:8px">规则 ${esc(result.rule_version)} · 输入摘要 ${esc((result.source_hash||'').slice(0,12))}…</div>
    ${issues.length ? issues.map(i=>`<div class="issue ${esc(i.severity)}"><span class="code">${esc(i.code)}</span><span>${esc(i.message)} <span class="muted">(${esc(i.field)})</span></span></div>`).join('')
      : '<div class="issue" style="background:var(--green-l);color:var(--green-d)">✓ 未发现阻断问题，可进入人工确认。</div>'}`;
}

/* ---------- feedback / schedule ---------- */
function renderFeedback() {
  const r = state.reviews[0];
  if (!r) { $('#feedback-view').innerHTML='<div class="card muted">暂无数据</div>'; return; }
  const fb = r.body.feedback || [], byId = Object.fromEntries((r.body.brief.conditions||[]).map(c=>[c.id,c]));
  $('#feedback-view').innerHTML = `<div class="panel">
    <div class="panel-head"><h3>面试反馈对照（${esc(r.body.brief.job_id)} v${esc(r.body.brief.version)}）</h3><span class="muted">共 ${fb.length} 条</span></div>
    <table><thead><tr><th>反馈内容</th><th>引用版本</th><th>条件编号</th><th>记录位置</th><th>对照结果</th></tr></thead><tbody>
    ${fb.map(f=>{
      const stale = f.brief_version !== r.body.brief.version, unknown = !byId[f.condition_id];
      const cls = stale||unknown ? 'returned' : 'confirmed';
      const txt = stale ? '旧版本 · 转人工' : (unknown ? '未对齐 · 转人工' : '已对齐');
      return `<tr><td>${esc(f.text||'')}</td><td>v${esc(f.brief_version)}</td><td>${esc(f.condition_id)}</td><td>${esc(f.evidence_ref)}</td>
        <td><span class="badge ${cls}">${txt}</span></td></tr>`;
    }).join('')}</tbody></table></div>`;
}
function renderSchedule() {
  const r = state.reviews[0];
  if (!r) { $('#schedule-view').innerHTML='<div class="card muted">暂无数据</div>'; return; }
  const sc = r.body.schedule || [];
  $('#schedule-view').innerHTML = `<div class="panel">
    <div class="panel-head"><h3>面试官排期</h3><span class="muted">共 ${sc.length} 段</span></div>
    <table><thead><tr><th>面试官</th><th>开始</th><th>结束</th><th>状态</th></tr></thead><tbody>
    ${sc.map((s,i)=>{
      const conflict = (r.result.issues||[]).some(x=>x.code==='SCHEDULE_CONFLICT' && x.field===`schedule[${i}]`);
      return `<tr><td>${esc(s.interviewer_id)}</td><td>${esc(s.start)}</td><td>${esc(s.end)}</td>
        <td>${conflict?'<span class="badge returned">时间重叠 · 需协调</span>':'<span class="badge confirmed">正常</span>'}</td></tr>`;
    }).join('')}</tbody></table></div>`;
}

/* ---------- knowledge ---------- */
function renderKB() {
  $('#kb-list').innerHTML = state.kb.map(p => `<div class="card kb-card">
    <div class="card-top"><b>${esc(p.title)}</b><span class="badge ${p.tier==='pro'?'preferred':'confirmed'}">${p.tier==='pro'?'专业':'基础'}</span></div>
    <p>${esc(p.body)}</p><div>${(p.tags||[]).map(t=>`<span class="tag">${esc(t)}</span>`).join('')}</div>
    <div class="card-meta">${esc(p.id)} · ${esc(p.tier)}</div></div>`).join('');
}
$('#ask-btn').addEventListener('click', async () => {
  const q = $('#ask-input').value.trim(); if (!q) { toast('请输入问题'); return; }
  try {
    const d = await api('/api/ask', { method:'POST', body:{ question:q } });
    $('#ask-answer').innerHTML = `<div style="display:flex;justify-content:space-between;margin-bottom:8px"><b>${esc(d.mode)}</b><span class="muted">${d.sources.length} 条出处</span></div>
      <div style="white-space:pre-wrap;font-size:12.5px">${esc(d.answer)}</div>
      ${d.sources.map(s=>`<div class="card-meta" style="margin-top:8px">出处：${esc(s.page_id)} ${esc(s.title)} · 匹配 ${s.score}</div>`).join('')}`;
    $('#ask-trace').innerHTML = (d.trace||[]).map(t=>`<div class="trace-step ${t.ok?'ok':'no'}">
      <span class="n">${t.step}</span><div><b>${esc(t.name)}</b><small>${esc(t.detail)}</small></div></div>`).join('');
  } catch (err) { toast(err.message); }
});

/* ---------- audit ---------- */
async function renderAudit() {
  const list = await api('/api/audit');
  $('#audit-list').innerHTML = `<table><thead><tr><th>时间</th><th>身份</th><th>角色</th><th>动作</th><th>详情</th></tr></thead><tbody>
    ${list.map(a=>`<tr><td>${new Date(a.ts*1000).toLocaleString('zh-CN')}</td><td>${esc(a.actor)}</td><td>${esc(a.role)}</td>
      <td><span class="badge ${a.action==='confirmed'?'confirmed':(a.action==='returned'?'returned':'draft')}">${esc(a.action)}</span></td>
      <td><span class="muted">${esc(a.detail).slice(0,120)}</span></td></tr>`).join('')}</tbody></table>`;
}

/* ---------- decision ---------- */
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-decide]'); if (!b) return;
  const rid = b.dataset.rid, dec = b.dataset.decide;
  const note = prompt(dec === 'confirmed' ? '确认意见：' : '退回原因：', dec === 'confirmed' ? '核对通过' : '请补充材料');
  if (!note) return;
  const r = state.reviews.find(x=>x.id===rid);
  try {
    await api(`/api/reviews/${rid}/decision`, { method:'POST', body:{ revision:r.revision, decision:dec, note } });
    toast('已' + (dec==='confirmed'?'确认':'退回'));
    await refresh();
  } catch (err) { toast(err.message); }
});

loadDemo().then(boot).catch(e => toast(e.message));
