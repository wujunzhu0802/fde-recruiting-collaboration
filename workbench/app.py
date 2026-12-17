"""招聘协同工作台 — 面向 fsg-recruiting「招聘需求澄清与面试协同」。

业务动线：岗位简报(必备/偏好/待澄清) → 面试反馈对照 → 排期核对 → 人工确认闭环 → 审计。
内核复用 src/engine.py 的确定性规则；知识问答走 workbench/kb.py 的 Harness 四步轨迹。

启动：python -m workbench.app  （或 uvicorn workbench.app:app --port $PORT）
仅合成数据，不做候选人录用决策，不读取真实简历。
"""
import base64
import hashlib
import hmac
import json
import os
import secrets
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from src.engine import Invalid, VERSION, RULE_VERSION, check, fingerprint
from workbench.kb import KB, PAGES

BASE = Path(__file__).resolve().parent
ROOT = BASE.parent
SECRET = os.getenv('WB_TOKEN_SECRET', 'fsg-recruiting-workbench-v1').encode()
DB_PATH = os.getenv('WB_DB', str(ROOT / 'runtime' / 'workbench.sqlite3'))

DEMO_ACCOUNTS = [
    dict(email='consultant@fde.demo', password='Consult12345', role='consultant', label='招聘顾问'),
    dict(email='coordinator@fde.demo', password='Coordi12345', role='coordinator', label='排期协调员'),
    dict(email='quality@fde.demo', password='Quality12345', role='quality', label='质量复核'),
    dict(email='client@fde.demo', password='Client12345', role='client', label='客户岗位负责人'),
    dict(email='engineer@fde.demo', password='Engineer12345', role='engineer', label='系统工程师'),
]
ROLE_LABEL = {a['role']: a['label'] for a in DEMO_ACCOUNTS} if False else {a['role']: a['label'] for a in DEMO_ACCOUNTS}


# ---------- persistence ----------
def _connect():
    import sqlite3
    db = sqlite3.connect(DB_PATH, timeout=30)
    db.row_factory = sqlite3.Row
    return db


@contextmanager
def database():
    Path(DB_PATH).parent.mkdir(parents=True, exist_ok=True)
    db = _connect()
    try:
        yield db
        db.commit()
    finally:
        db.close()


def pw_hash(pw, salt=None):
    salt = salt or secrets.token_hex(16)
    d = hashlib.scrypt(pw.encode(), salt=bytes.fromhex(salt), n=16384, r=8, p=1).hex()
    return salt + ':' + d


def pw_verify(pw, saved):
    try:
        return hmac.compare_digest(pw_hash(pw, saved.split(':')[0]), saved)
    except Exception:
        return False


def init_db():
    with database() as db:
        db.executescript('''
        CREATE TABLE IF NOT EXISTS users(
            email TEXT PRIMARY KEY, role TEXT NOT NULL, label TEXT NOT NULL, pwhash TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS reviews(
            id TEXT PRIMARY KEY, role TEXT NOT NULL, actor TEXT NOT NULL,
            body TEXT NOT NULL, result TEXT NOT NULL, state TEXT NOT NULL,
            revision INTEGER NOT NULL, created REAL NOT NULL, updated REAL NOT NULL);
        CREATE TABLE IF NOT EXISTS audit(
            id TEXT PRIMARY KEY, ts REAL NOT NULL, actor TEXT NOT NULL, role TEXT NOT NULL,
            action TEXT NOT NULL, detail TEXT NOT NULL);
        ''')
        for a in DEMO_ACCOUNTS:
            db.execute('INSERT OR IGNORE INTO users VALUES(?,?,?,?)',
                       (a['email'], a['role'], a['label'], pw_hash(a['password'])))
        if db.execute('SELECT COUNT(*) c FROM reviews').fetchone()['c'] == 0:
            db.execute('INSERT INTO reviews VALUES(?,?,?,?,?,?,?,?,?)',
                       (SEED['id'], 'consultant', 'consultant@fde.demo',
                        json.dumps(SEED['body'], ensure_ascii=False),
                        json.dumps(SEED['result'], ensure_ascii=False), 'draft', 1,
                        time.time(), time.time()))


# ---------- auth (query token: hosted proxies rewrite Authorization/Cookie) ----------
def _b64e(raw):
    return base64.urlsafe_b64encode(raw).decode().rstrip('=')


def _b64d(text):
    return base64.urlsafe_b64decode(text + '=' * (-len(text) % 4))


def make_token(user):
    payload = dict(email=user['email'], role=user['role'], label=user['label'],
                   exp=int(time.time()) + 28800)
    body = _b64e(json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode())
    return body + '.' + _b64e(hmac.new(SECRET, body.encode(), hashlib.sha256).digest())


def read_token(token):
    try:
        body, sig = token.split('.', 1)
        if not hmac.compare_digest(sig, _b64e(hmac.new(SECRET, body.encode(), hashlib.sha256).digest())):
            return None
        p = json.loads(_b64d(body))
        if int(p.get('exp', 0)) <= int(time.time()):
            return None
        return p if p.get('email') and p.get('role') else None
    except Exception:
        return None


def current(request: Request):
    token = request.query_params.get('token', '')
    if not token:
        h = request.headers.get('authorization', '')
        token = h[7:] if h.startswith('Bearer ') else request.cookies.get('wb_session', '')
    user = read_token(token) if token else None
    if not user:
        raise HTTPException(401, '请先登录')
    return user


def need(user, roles):
    if user['role'] not in roles:
        raise HTTPException(403, '当前角色无此权限')


def audit(db, user, action, detail):
    db.execute('INSERT INTO audit VALUES(?,?,?,?,?,?)',
               (uuid.uuid4().hex, time.time(), user['email'], user['role'], action,
                json.dumps(detail, ensure_ascii=False)))


# ---------- seed: one realistic fsg-recruiting scenario ----------
SEED_BODY = {
    'brief': {
        'job_id': 'JOB-FSG-2026-014', 'version': 2, 'owner': '叶书（客户岗位负责人）',
        'location': '上海·浦东', 'headcount': 2, 'source_id': '岗位简报V2 / 合成 f11',
        'conditions': [
            {'id': 'C01', 'kind': 'must', 'text': '本科及以上学历', 'source': '简报V2 第1页'},
            {'id': 'C02', 'kind': 'must', 'text': '3年以上 Java 后端经验', 'source': '简报V2 第1页'},
            {'id': 'C03', 'kind': 'preferred', 'text': '有金融行业项目经验', 'source': '简报V2 第2页'},
            {'id': 'C04', 'kind': 'clarify', 'text': '加班接受度', 'source': '客户口头补充 f10，待书面确认'},
        ],
    },
    'feedback': [
        {'brief_version': 2, 'condition_id': 'C02', 'evidence_ref': '面试记录 f23',
         'text': '候选人具备5年 Java 经验'},
        {'brief_version': 1, 'condition_id': 'C03', 'evidence_ref': '面试记录 f24',
         'text': '旧版：金融背景优先'},
    ],
    'schedule': [
        {'interviewer_id': 'I-01', 'start': '2026-12-18T10:00:00+08:00', 'end': '2026-12-18T11:00:00+08:00'},
        {'interviewer_id': 'I-01', 'start': '2026-12-18T10:30:00+08:00', 'end': '2026-12-18T11:30:00+08:00'},
    ],
    'adapter_mode': 'stub', 'model_mode': 'disabled',
}
SEED_RESULT = check(SEED_BODY, 'consultant')
SEED = dict(id='RV-DEMO-001', body=SEED_BODY, result=SEED_RESULT)


# ---------- app ----------
app = FastAPI(title='招聘协同工作台', version=VERSION,
              description='fsg-recruiting 招聘需求澄清与面试协同 · 合成演练')


@app.on_event('startup')
def on_start():
    init_db()


@app.get('/api/health')
def health():
    return dict(ok=True, version=VERSION, rule_version=RULE_VERSION,
                project='fsg-recruiting', llm_configured=False)


@app.get('/api/demo-accounts')
def demo_accounts():
    return DEMO_ACCOUNTS


class Login(BaseModel):
    email: str
    password: str


@app.post('/api/login')
def login(body: Login):
    with database() as db:
        row = db.execute('SELECT * FROM users WHERE email=?', (body.email.lower().strip(),)).fetchone()
    if not row or not pw_verify(body.password, row['pwhash']):
        raise HTTPException(401, '账号或密码错误')
    user = dict(email=row['email'], role=row['role'], label=row['label'])
    return dict(token=make_token(user), user=user)


@app.get('/api/me')
def me(user=Depends(current)):
    return user


# ---- knowledge / harness ----
class Ask(BaseModel):
    question: str
    tier: str = 'basic'


@app.post('/api/ask')
def ask(body: Ask, user=Depends(current)):
    if body.tier not in ('basic', 'pro'):
        raise HTTPException(400, '无效的知识层级')
    if body.tier == 'pro' and user['role'] not in ('quality', 'client', 'engineer'):
        raise HTTPException(403, '当前角色无权读取专业知识')
    out = KB.run_harness(body.question, user['role'], tier=body.tier)
    with database() as db:
        audit(db, user, 'ask', dict(question=body.question, mode=out['mode'], sources=len(out['sources'])))
    return out


@app.get('/api/knowledge')
def knowledge(user=Depends(current)):
    tier_ok = user['role'] in ('quality', 'client', 'engineer')
    return [p for p in PAGES if p['tier'] == 'basic' or tier_ok]


# ---- reviews (core business flow) ----
def _read_review(db, rid):
    row = db.execute('SELECT * FROM reviews WHERE id=?', (rid,)).fetchone()
    if not row:
        raise HTTPException(404, '核对单不存在')
    return dict(id=row['id'], role=row['role'], actor=row['actor'],
                body=json.loads(row['body']), result=json.loads(row['result']),
                state=row['state'], revision=row['revision'],
                created=row['created'], updated=row['updated'])


@app.get('/api/reviews')
def reviews(user=Depends(current)):
    with database() as db:
        return [_read_review(db, r['id']) for r in
                db.execute('SELECT id FROM reviews ORDER BY created DESC LIMIT 100')]


@app.get('/api/reviews/{rid}')
def review(rid: str, user=Depends(current)):
    with database() as db:
        return _read_review(db, rid)


class CheckIn(BaseModel):
    body: dict


@app.post('/api/reviews/check')
def check_review(body: CheckIn, user=Depends(current)):
    need(user, ['consultant', 'coordinator', 'quality'])
    try:
        result = check(body.body, user['role'])
    except (Invalid, ValueError, TypeError) as exc:
        raise HTTPException(400, str(exc))
    rid = 'RV-' + uuid.uuid4().hex[:8].upper()
    with database() as db:
        db.execute('INSERT INTO reviews VALUES(?,?,?,?,?,?,?,?,?)',
                   (rid, user['role'], user['email'], json.dumps(body.body, ensure_ascii=False),
                    json.dumps(result, ensure_ascii=False), result['status'], 1, time.time(), time.time()))
        audit(db, user, 'check', dict(review_id=rid, status=result['status'],
                                      source_hash=result['source_hash']))
        return _read_review(db, rid)


class Decision(BaseModel):
    revision: int
    decision: str
    note: str


@app.post('/api/reviews/{rid}/decision')
def decide(rid: str, body: Decision, user=Depends(current)):
    need(user, ['quality', 'client'])
    if body.decision not in ('confirmed', 'returned') or not body.note.strip():
        raise HTTPException(400, '需填写 confirmed/returned 及处理意见')
    with database() as db:
        db.execute('BEGIN IMMEDIATE')
        cur = _read_review(db, rid)
        if cur['revision'] != body.revision:
            raise HTTPException(409, '版本冲突，请刷新后重试')
        if cur['state'] in ('confirmed', 'returned'):
            raise HTTPException(409, '已处理；如需修改请新建核对单')
        if body.decision == 'confirmed' and any(i['severity'] == 'blocker' for i in cur['result']['issues']):
            raise HTTPException(409, '存在阻断问题，不能确认通过')
        db.execute('UPDATE reviews SET state=?,revision=revision+1,updated=? WHERE id=?',
                   (body.decision, time.time(), rid))
        audit(db, user, body.decision, dict(review_id=rid, note=body.note,
                                            previous_revision=body.revision))
        return _read_review(db, rid)


@app.get('/api/audit')
def audits(user=Depends(current)):
    with database() as db:
        return [dict(r) for r in db.execute('SELECT * FROM audit ORDER BY ts DESC LIMIT 200')]


@app.get('/api/summary')
def summary(user=Depends(current)):
    with database() as db:
        total = db.execute('SELECT COUNT(*) c FROM reviews').fetchone()['c']
        states = {r['state']: r['c'] for r in db.execute('SELECT state, COUNT(*) c FROM reviews GROUP BY state')}
        audit_count = db.execute('SELECT COUNT(*) c FROM audit').fetchone()['c']
    return dict(reviews=total, states=states, audits=audit_count,
                rules=RULE_VERSION, version=VERSION)


# ---- static ----
@app.get('/')
def index():
    return FileResponse(BASE / 'web' / 'index.html')


app.mount('/assets', StaticFiles(directory=BASE / 'web'), name='assets')


if __name__ == '__main__':
    import uvicorn
    uvicorn.run(app, host='0.0.0.0', port=int(os.environ.get('PORT', '8000')))
