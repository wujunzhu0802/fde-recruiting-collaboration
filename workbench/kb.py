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
         source_label='仓库合成访谈证据', source_url='',
         body=('岗位需求必须把必备条件（must）、偏好条件（preferred）与待澄清（clarify）分开记录，'
               '每条都要带原文出处。必备条件是岗位能否开展工作的硬门槛；偏好条件只作为加分项，'
               '不得在没有负责人确认的情况下升级成硬要求。来源：合成访谈 f10、f11、f15。')),
    dict(id='KB-02', title='面试反馈对照需求的方法', tier='basic', tags=['反馈', '版本'],
         source_label='仓库合成访谈证据', source_url='',
         body=('每条面试反馈必须引用当前岗位简报版本、具体条件编号与记录位置。'
               '旧版本反馈不能直接覆盖新需求，应转人工核对。反馈若指向不存在的条件编号，'
               '视为未对齐。来源：合成访谈 f11、f23、f24。')),
    dict(id='KB-03', title='排期冲突与面试官占用', tier='basic', tags=['排期', '冲突'],
         source_label='仓库合成访谈证据', source_url='',
         body=('同一面试官在同一时区的时间段不得重叠；首尾相接是允许的。'
               '每条排期需要时区与面试官代号。发现重叠时交给排期协调员处理，'
               '系统不自动发送邀请或写日历。来源：合成访谈 f01、f20。')),
    dict(id='KB-04', title='人工确认与阻断项', tier='basic', tags=['审批', '闭环'],
         source_label='仓库合成访谈证据', source_url='',
         body=('核对单可由顾问、协调员或质量创建；质量复核或客户岗位负责人可以确认或退回。'
               '只要存在阻断问题就不能确认通过；修改必须新建记录并保留旧单和退回原因。'
               '来源：合成访谈 f14、f22、f41。')),
    dict(id='KB-05', title='证据、审计与边界', tier='pro', tags=['审计', '边界'],
         source_label='仓库合成访谈证据', source_url='',
         body=('所有记录保存 UTC 时间、演练身份、规则版本、输入 SHA256 与人工决定。'
               '本演练只读核对与人工交接，不评价候选人是否录用，不读取真实简历，'
               '合成训练不代表真实授权或客户验收。来源：合成访谈 f43、f45。')),
    dict(id='KB-06', title='岗位条件判定：必备、偏好与待澄清', tier='basic', tags=['需求', '判定', '岗位分析'],
         source_label='SHRM Job Description Guide；University of Idaho Recruitment Guide（2026-12-17 检索）',
         source_url='https://shrm.org/topics-tools/tools/job-descriptions',
         body=('岗位条件应来自岗位分析，围绕知识、技能、能力、工作环境与基本职能展开。判定必备条件时问三件事：'
               '不满足是否无法履职、是否能二元判定、是否有书面理由关联基本职能。可培训的工具能力宜列为偏好；'
               '信息缺失应标为待澄清，不能等同于不符合。最低条件尽量宽，避免把未经论证的年限或学位门槛写成硬要求。')),
    dict(id='KB-07', title='结构化面试与需求—问题—证据—评分对照', tier='basic', tags=['面试', '结构化', '证据'],
         source_label='CIPD Selection Methods；OPM Structured Interviews（2026-12-17 检索）',
         source_url='https://www.cipd.org/ie/knowledge/factsheets/selection-factsheet',
         body=('结构化面试要求对所有人使用相同核心问题与预先约定的追问，并按客观标准评分；'
               '面试官先独立记录与评分，再集体讨论。每条反馈应能对照四个字段：岗位分析得出的能力项、'
               '使用的核心问题、候选人的可观察回答证据、命中的评分锚点。建议每次面试聚焦4至6项能力，'
               '避免按总体印象或人格标签打分。')),
    dict(id='KB-08', title='评分锚点与“证据不足”状态', tier='basic', tags=['评分', '锚点', 'NE'],
         source_label='OPM Structured Interviews: A Practical Guide；OPM 评分 FAQ（2026-12-17 检索）',
         source_url='https://www.govinfo.gov/content/pkg/GOVPUB-PM-PURL-gpo1952/pdf/GOVPUB-PM-PURL-gpo1952.pdf',
         body=('统一评分量表应先定义等级范围（如1至5），至少标注三个等级，并由熟悉岗位的人员为每个等级写出可观察行为示例。'
               '示例是参考而非绝对标准。未测到或候选人未给出可评估回答时应标记为 NE（证据不足），'
               '不要按0分或负面证据处理；改分需保留理由，原始笔记不得被覆盖。')),
    dict(id='KB-09', title='面试笔记与评分的合规边界', tier='pro', tags=['合规', '笔记', '隐私'],
         source_label='OPM Structured Interviews FAQ；Watershed GDPR 面试笔记说明（2026-12-17 检索）',
         source_url='https://opm.gov/frequently-asked-questions/assessment-policy-faq/structured-interviews/',
         body=('结构化面试笔记只记录候选人对岗位相关问题的回答，不记录外貌、性格或年龄、婚育、宗教、健康等与岗位无关特征。'
               '笔记属于招聘案卷，发生争议时可能被调取，因此必须足以支撑对应评分。个人数据按适用法域处理；'
               '例如 GDPR 下求职者可依法请求查阅电子面试笔记，保留期限需在隐私告知中说明并按风险与法规定期复核。')),
    dict(id='KB-10', title='排期冲突、改期与资源占用规则', tier='basic', tags=['排期', '改期', '时区'],
         source_label='Sarra Candidate Scheduling；candidate.fyi 跨业务单元排期（2026-12-17 检索）',
         source_url='https://sarra.ai/resources/guides/candidate-scheduling-best-practices',
         body=('向候选人发出时段前，先确认所有面试官日历、所需时长、缓冲和时区，并指定唯一的排期责任人。'
               '同一面试官时间不得重叠，首尾相接允许；跨团队共享面试官或高管资源时应集中可见并预先约定冲突裁决规则。'
               '改期要按原因分类记录：候选方、公司方、技术故障或合理便利请求；便利请求不应计入普通改期次数。')),
    dict(id='KB-11', title='人工复核与决策留痕清单', tier='pro', tags=['人工确认', 'AI', '留痕'],
         source_label='GMU AI 招聘指引；High-Impact HR 负责任 HR 指南（2026-12-17 检索）',
         source_url='https://hr.gmu.edu/wp-content/uploads/2025/06/Guidance-on-using-AI-tools-in-University-Recruitment.pdf',
         body=('自动化输出（分数、摘要、排序）进入决定前必须由人复核；招聘负责人对最终决定负责。'
               '凡偏离评分表或系统建议的决定，应记录岗位相关理由、决定人、时间与依据证据。'
               '建议维护追加写入的决策日志、变更日志与事件日志，并保存用途、负责人、适用范围、输入数据、模型或供应商、'
               '上线日期等系统说明。')),
    dict(id='KB-12', title='审计日志与招聘记录保留', tier='pro', tags=['审计', '日志', '保留期'],
         source_label='ISO/IEC 27001:2022 A.8.15；ISO 30414:2025；Dutch DPA（2026-12-17 检索）',
         source_url='https://controlstack.au/controls/iso27001-annex-a-8-15-logging-of-activities-and-events/',
         body=('日志应覆盖产生、存储、保护与分析四个环节，每条记录包含操作者、动作、对象、时间、来源与结果，'
               '并采用追加写入或不可变存储防止篡改；管理员不应能修改自身行为记录。'
               '保留期限由组织依风险和法域确定，标准本身不规定统一年限；需有人定期审阅日志并留下审阅痕迹。'
               'ISO 30414 将招聘纳入可审计的人力资本披露领域。')),
    dict(id='KB-13', title='引用质量四问与知识库校验', tier='pro', tags=['知识库', '引用', '校验'],
         source_label='NIST Evaluation Probes；NIST AI 600-1；QS Advisory（2026-12-17 检索）',
         source_url='https://www.nist.gov/programs-projects/building-evaluation-probes-agentic-ai',
         body=('引用标签只用于导航，不等于证明。每条主张应依次过四问：引用是否解析到预期来源、'
               '原文是否支持该主张且保留限定语、来源是否现行且适用、当前角色是否有权获取。'
               'RAG 不能保证引用真实，需对检索与引用链路单独审计；评测记录保留问题、角色、来源版本、输出、'
               '评估日期与失败原因，并对应当拒答的问题设置测试。')),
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
                self.chunks.append(dict(id=f"{page['id']}:{i}", page_id=page['id'], title=page['title'],
                                        tier=page['tier'], tags=page['tags'], text=chunk,
                                        source_label=page.get('source_label', ''),
                                        source_url=page.get('source_url', ''), chunk=i))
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

    def run_harness(self, question, role, tier='basic', allowed_roles=None, generator=None):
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
        trace.append(dict(step=2, name='只读检索',
                          detail=f'工具 kb.search 命中 {len(hits)} 个证据块', ok=True, tool='kb.search'))
        if not hits:
            trace.append(dict(step=3, name='生成/摘录', detail='依据不足，明确拒答', ok=False))
            trace.append(dict(step=4, name='引用校验', detail='无引用可校验', ok=False))
            return dict(trace=trace, mode='extractive', answer='现有知识库不足以回答这个问题，请转人工核对。',
                        sources=[], rule_version=RULE_VERSION)
        evidence = [dict(id=h['id'], title=h['title'], text=h['text']) for h in hits]
        extractive = '\n\n'.join('【%s】%s' % (h['title'], h['text']) for h in hits)
        answer, mode = extractive, 'extractive'
        model_meta = dict(used=False, provider='none', reason='未配置模型服务，返回原文摘录')
        if generator:
            try:
                out = generator(question, evidence)
                ids = out.get('source_ids') or []
                if not isinstance(out.get('answer'), str) or not ids or not set(ids) <= {e['id'] for e in evidence}:
                    raise ValueError('模型引用未通过校验')
                answer = out['answer']
                mode = 'llm'
                model_meta = dict(used=True, provider=out.get('provider', 'model'),
                                  model=out.get('model', ''), reason='引用校验通过')
            except Exception as exc:
                model_meta['reason'] = f'模型调用或引用校验失败，降级为摘录：{exc}'
        trace.append(dict(step=3, name='生成/摘录',
                          detail=('模型生成' if mode == 'llm' else '原文摘录：' + model_meta['reason']),
                          ok=True, tool='model.generate' if mode == 'llm' else 'extractive'))
        trace.append(dict(step=4, name='引用校验',
                          detail=('模型引用均属于已检索证据' if mode == 'llm' else '每条摘录均带知识页编号'),
                          ok=True, tool='citation.validate'))
        sources_map = {}
        for h in hits:
            item = dict(page_id=h['page_id'], title=h['title'], score=h['score'],
                        source_label=h.get('source_label', ''),
                        source_url=h.get('source_url', ''))
            prev = sources_map.get(h['page_id'])
            if prev is None or item['score'] > prev['score']:
                sources_map[h['page_id']] = item
        sources = list(sources_map.values())
        return dict(trace=trace, mode=mode, answer=answer, sources=sources,
                    model=model_meta, rule_version=RULE_VERSION)


KB = KnowledgeBase()
