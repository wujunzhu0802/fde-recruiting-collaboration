"""招聘协同工作台端到端验证。运行：python -m workbench.verify"""
import os
import tempfile

os.environ['WB_DB'] = os.path.join(tempfile.gettempdir(), 'wb_verify.sqlite3')
if os.path.exists(os.environ['WB_DB']):
    os.remove(os.environ['WB_DB'])

from fastapi.testclient import TestClient
from workbench.app import app

PASS = 0
FAIL = 0


def check(name, cond):
    global PASS, FAIL
    if cond:
        PASS += 1
        print('PASS', name)
    else:
        FAIL += 1
        print('FAIL', name)


def login(client, email, password):
    r = client.post('/api/login', json={'email': email, 'password': password})
    assert r.status_code == 200, (email, r.status_code, r.text)
    return r.json()['token']


with TestClient(app) as c:
    h = c.get('/api/health').json()
    check('health project', h.get('project') == 'fsg-recruiting')
    check('health no llm', h.get('llm_configured') is False)

    accounts = c.get('/api/demo-accounts').json()
    check('5 demo accounts', len(accounts) == 5)

    tokens = {a['role']: login(c, a['email'], a['password']) for a in accounts}
    check('all roles login', len(tokens) == 5)

    bad = c.post('/api/login', json={'email': 'consultant@fde.demo', 'password': 'wrong'})
    check('bad password rejected', bad.status_code == 401)

    t = tokens['consultant']
    def q(tok): return {'token': tok}
    me = c.get('/api/me', params=q(t)).json()
    check('me role', me['role'] == 'consultant')

    # query token works; header is optional
    check('query token auth', c.get('/api/me', params=q(t)).status_code == 200)
    check('bearer token auth', c.get('/api/me', headers={'Authorization': 'Bearer ' + t}).status_code == 200)

    reviews = c.get('/api/reviews', params=q(t)).json()
    check('seed review exists', len(reviews) >= 1)
    seed = reviews[0]
    codes = [i['code'] for i in seed['result']['issues']]
    check('seed shows clarify', 'NEEDS_CLARIFICATION' in codes)
    check('seed shows stale feedback', 'STALE_VERSION' in codes)
    check('seed shows schedule conflict', 'SCHEDULE_CONFLICT' in codes)

    # knowledge / harness
    kb = c.get('/api/knowledge', params=q(t)).json()
    check('kb basic accessible', len(kb) >= 4)
    check('kb expanded', len(kb) >= 8)
    check('kb external sources', sum(1 for p in kb if p.get('source_url')) >= 4)
    check('kb pro hidden for consultant', all(p['tier'] != 'pro' for p in kb))
    kb_q = c.get('/api/knowledge', params=q(tokens['quality'])).json()
    check('kb pro visible for quality', any(p['tier'] == 'pro' for p in kb_q))

    ask = c.post('/api/ask', params=q(t), json={'question': '必备条件和偏好应该怎么区分？'}).json()
    check('ask extractive mode', ask['mode'] == 'extractive')
    check('ask has sources', len(ask['sources']) >= 1)
    check('harness 4 steps', len(ask['trace']) == 4)
    check('harness steps named', [s['name'] for s in ask['trace']] == ['授权','只读检索','生成/摘录','引用校验'])
    check('agent tools traced', len(ask.get('agent', {}).get('tools', [])) >= 1)
    check('agent memory field', 'memory' in ask)

    # evaluation evidence and model adapter
    ev = c.get('/api/evaluation', params=q(t)).json()
    check('evaluation three tasks', ev['tasks_found'] == 3)
    check('evaluation verdict', ev['verdict'] == '符合')
    check('evaluation model adapter', any('Ollama' in a for a in ev['essence']['model_access']['adapters']))

    # create a clean review (no blockers) to exercise confirmation
    clean = {
        'brief': {'job_id': 'JOB-CLEAN', 'version': 1, 'owner': '客户', 'location': '上海',
                  'headcount': 1, 'source_id': 'S-CLEAN',
                  'conditions': [{'id': 'C01', 'kind': 'must', 'text': '本科及以上', 'source': 'p1'}]},
        'feedback': [], 'schedule': [], 'adapter_mode': 'stub', 'model_mode': 'disabled'
    }
    made = c.post('/api/reviews/check', params=q(t), json={'body': clean})
    check('create review', made.status_code == 200)
    rid = made.json()['id']
    check('clean review ready', made.json()['result']['status'] == 'ready_for_review')

    # permission: consultant cannot decide
    dec = c.post(f'/api/reviews/{rid}/decision', params=q(t),
                 json={'revision': 1, 'decision': 'confirmed', 'note': 'ok'})
    check('consultant cannot decide', dec.status_code == 403)

    # quality confirms
    ok = c.post(f'/api/reviews/{rid}/decision', params=q(tokens['quality']),
                json={'revision': 1, 'decision': 'confirmed', 'note': '核对通过'})
    check('quality confirm', ok.status_code == 200 and ok.json()['state'] == 'confirmed')

    # version conflict on second decision
    again = c.post(f'/api/reviews/{rid}/decision', params=q(tokens['quality']),
                   json={'revision': 1, 'decision': 'confirmed', 'note': '重复'})
    check('version conflict', again.status_code == 409)

    # blocker cannot be confirmed
    blocked = c.post(f'/api/reviews/{seed["id"]}/decision', params=q(tokens['client']),
                     json={'revision': seed['revision'], 'decision': 'confirmed', 'note': '强行通过'}) \
        if False else c.post(f'/api/reviews/{seed["id"]}/decision', params=q(tokens['client']),
                             json={'revision': seed['revision'], 'decision': 'confirmed', 'note': '强行通过'})
    check('blocker cannot confirm', blocked.status_code == 409)

    # audit recorded
    audits = c.get('/api/audit', params=q(t)).json()
    check('audit has entries', len(audits) >= 3)
    check('audit has decision', any(a['action'] == 'confirmed' for a in audits))

    summary = c.get('/api/summary', params=q(t)).json()
    check('summary counts', summary['reviews'] >= 2 and summary['audits'] >= 3)

    # static assets and client-side routing contract
    index = c.get('/')
    js = c.get('/assets/app.js')
    css = c.get('/assets/style.css')
    check('index page', index.status_code == 200)
    check('app.js', js.status_code == 200)
    check('style.css', css.status_code == 200)
    check('nav anchors', 'href="#/brief"' in index.text and 'href="#/decision"' in index.text)
    check('hash router', 'hashchange' in js.text and 'parseRoute' in js.text)
    check('review deep link', '#/review/' in js.text)
    check('color tokens', '--primary' in css.text and '--accent' in css.text)

print(f'\nSUMMARY: {PASS} passed, {FAIL} failed')
if FAIL:
    raise SystemExit(1)
