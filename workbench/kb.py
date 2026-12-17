"""招聘协同知识库与 Harness 运行轨迹。

知识库是合成访谈要点的纯文本分块 + 本地 TF-IDF 双字词余弦检索；
Harness 固定四步：授权 → 只读检索 → 原文摘录/拒答 → 引用校验。
没有接入任何真实模型或候选人数据，未配置模型时明确以 extractive 模式运行。
"""
import hashlib
import math
import re
from collections import Counter

from src.engine import RULE_VERSION

# 合成知识页：均来自仓库 docs/ 中的合成访谈要点，标注合成性质。
PAGES = [
    dict(id='KB-01', title='必备条件与偏好条件的区分规则', tier='basic', tags=['需求', '分类'],
         body=('岗位需求必须把必备条件（must）、偏好条件（preferred）与待澄清（clarify）分开记录，'
               '每条都要带原文出处。必备条件是岗位能否开展工作的硬门槛；偏好条件只作为加分项，'
               '不得在没有负责人确认的情况下升级成硬要求。来源：合成访谈 f10、f11、f15。')),
    dict(id='KB-02', title='面试反馈对照需求的方法', tier='basic', tags=['反馈', '版本'],
         body=('每条面试反馈必须引用当前岗位简报版本、具体条件编号与记录位置。'
               '旧版本反馈不能直接覆盖新需求，应转人工核对。反馈若指向不存在的条件编号，'
               '视为未对齐。来源：合成访谈 f11、f23、f24。')),
    dict(id='KB-03', title='排期冲突与面试官占用', tier='basic', tags=['排期', '冲突'],
         body=('同一面试官在同一时区的时间段不得重叠；首尾相接是允许的。'
               '每条排期需要时区与面试官代号。发现重叠时交给排期协调员处理，'
               '系统不自动发送邀请或写日历。来源：合成访谈 f01、f20。')),
    dict(id='KB-04', title='人工确认与阻断项', tier='basic', tags=['审批', '闭环'],
         body=('核对单可由顾问、协调员或质量创建；质量复核或客户岗位负责人可以确认或退回。'
               '只要存在阻断问题就不能确认通过；修改必须新建记录并保留旧单和退回原因。'
               '来源：合成访谈 f14、f22、f41。')),
    dict(id='KB-05', title='证据、审计与边界', tier='pro', tags=['审计', '边界'],
         body=('所有记录保存 UTC 时间、演练身份、规则版本、输入 SHA256 与人工决定。'
               '本演练只读核对与人工交接，不评价候选人是否录用，不读取真实简历，'
               '合成训练不代表真实授权或客户验收。来源：合成访谈 f43、f45。')),
]


def _bigrams(text):
    text = re.sub(r'[\s，。、；：（）()【】\[\]《》,.!?]+', ' ', text.lower())
    out = []
    for token in text.split():
        if len(token) == 1:
            out.append(token)
        else:
            out.extend(token[i:i + 2] for i in range(len(token) - 1))
    return out


class KnowledgeBase:
    def __init__(self):
        self.chunks = []
        for page in PAGES:
            # 约 120 字分块，40 字重叠（演示规模，纯本地）
            body = page['body']
            step = 80
            for i, start in enumerate(range(0, len(body), step)):
                chunk = body[start:start + 120]
                self.chunks.append(dict(page_id=page['id'], title=page['title'],
                                        tier=page['tier'], tags=page['tags'], text=chunk,
                                        chunk=i))
        self.docs = [_bigrams(c['text']) for c in self.chunks]
        self.df = Counter()
        for doc in self.docs:
            self.df.update(set(doc))
        self.n = len(self.docs)

    def _vec(self, tokens):
        tf = Counter(tokens)
        vec = {}
        for term, count in tf.items():
            idf = math.log((self.n + 1) / (self.df.get(term, 0) + 1)) + 1
            vec[term] = (1 + math.log(count)) * idf
        norm = math.sqrt(sum(v * v for v in vec.values())) or 1
        return {k: v / norm for k, v in vec.items()}

    def retrieve(self, question, tier='basic', top_k=3):
        qvec = self._vec(_bigrams(question))
        scored = []
        for i, doc in enumerate(self.docs):
            chunk = self.chunks[i]
            if chunk['tier'] == 'pro' and tier != 'pro':
                continue
            dvec = self._vec(doc)
            score = sum(v * dvec.get(k, 0) for k, v in qvec.items())
            if score > 0:
                scored.append((score, i))
        scored.sort(reverse=True)
        return [dict(self.chunks[i], score=round(s, 4)) for s, i in scored[:top_k]]

    def run_harness(self, question, role, tier='basic', allowed_roles=None):
        """固定四步轨迹：授权 → 只读检索 → 摘录/拒答 → 引用校验。"""
        allowed_roles = allowed_roles or {'consultant', 'coordinator', 'quality', 'client', 'engineer', 'viewer'}
        trace = []
        trace.append(dict(step=1, name='授权', detail=f'角色={role}；知识层级={tier}',
                          ok=role in allowed_roles))
        if role not in allowed_roles:
            trace.append(dict(step=2, name='只读检索', detail='未授权，停止检索', ok=False))
            return dict(trace=trace, mode='blocked', answer='当前角色无权访问知识库。',
                        sources=[], rule_version=RULE_VERSION)
        hits = self.retrieve(question, tier=tier)
        trace.append(dict(step=2, name='只读检索', detail=f'检索到 {len(hits)} 个证据块', ok=True))
        if not hits:
            trace.append(dict(step=3, name='生成/摘录', detail='依据不足，明确拒答', ok=False))
            trace.append(dict(step=4, name='引用校验', detail='无引用可校验', ok=False))
            return dict(trace=trace, mode='extractive', answer='现有知识库不足以回答这个问题，请转人工核对。',
                        sources=[], rule_version=RULE_VERSION)
        answer = '\n\n'.join('【%s】%s' % (h['title'], h['text']) for h in hits)
        trace.append(dict(step=3, name='生成/摘录', detail='未接模型，返回原文摘录', ok=True))
        trace.append(dict(step=4, name='引用校验', detail='每条摘录均带知识页编号', ok=True))
        sources = [dict(page_id=h['page_id'], title=h['title'], score=h['score']) for h in hits]
        return dict(trace=trace, mode='extractive', answer=answer, sources=sources,
                    rule_version=RULE_VERSION)


KB = KnowledgeBase()
