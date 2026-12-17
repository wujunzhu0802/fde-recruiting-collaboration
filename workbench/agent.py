"""角色化智能体编排层：工具规划、会话记忆、人工闸门与轨迹描述。

核心规则仍然复用 src/engine.py，知识检索复用 workbench/kb.py；
本模块不替代业务规则，只把“谁在调用什么工具、依据什么记忆、是否允许决定”显式化。
"""
from workbench import llm

AGENTS = {
    'consultant': dict(name='招聘顾问智能体', goal='澄清必备/偏好/待澄清，保留原文出处',
                       tools=['kb.search', 'rules.check', 'memory.recall'], can_decide=False),
    'coordinator': dict(name='排期协调智能体', goal='核对面试官占用、时区与改期记录',
                        tools=['kb.search', 'rules.check', 'audit.read'], can_decide=False),
    'quality': dict(name='质量复核智能体', goal='核对证据、版本与阻断项，执行人工确认',
                    tools=['kb.search', 'rules.check', 'audit.read', 'decision.gate'], can_decide=True),
    'client': dict(name='客户岗位负责人智能体', goal='确认业务口径与最终交接',
                   tools=['kb.search', 'audit.read', 'decision.gate'], can_decide=True),
    'engineer': dict(name='系统工程师智能体', goal='查看轨迹、接口与故障路径，不参与决定',
                     tools=['kb.search', 'audit.read'], can_decide=False),
}

WORKFLOW = [
    dict(step=1, name='授权', detail='角色与知识层级校验'),
    dict(step=2, name='只读检索', detail='工具 kb.search + 可选 rules.check / audit.read'),
    dict(step=3, name='生成/摘录', detail='模型调用或原文摘录，失败自动降级'),
    dict(step=4, name='引用校验', detail='source_ids 必须属于已检索证据'),
    dict(step=5, name='人工闸门', detail='阻断项不可自动确认，决定留痕'),
    dict(step=6, name='审计追溯', detail='记录身份、动作、输入摘要与规则版本'),
]

_RULE_HINTS = ('核对', '规则', '阻断', '确认', '版本', '排期', '必备', '偏好', '澄清')
_AUDIT_HINTS = ('审计', '留痕', '记录', '追溯', '日志')


def agent_for(role):
    return AGENTS.get(role, dict(name='只读智能体', goal='按权限检索知识', tools=['kb.search'], can_decide=False))


def plan_tools(question, memory=None, tier='basic'):
    tools = ['kb.search']
    if memory:
        tools.append('memory.recall')
    if any(word in question for word in _RULE_HINTS):
        tools.append('rules.check')
    if any(word in question for word in _AUDIT_HINTS):
        tools.append('audit.read')
    if llm.status()['configured']:
        tools.append('model.generate')
    return tools


def decision_gate(role, has_blocker=False):
    agent = agent_for(role)
    return dict(
        can_decide=agent['can_decide'],
        blocked_by_rule=bool(has_blocker),
        allowed=agent['can_decide'] and not has_blocker,
        note=('可进入人工确认；阻断项仍禁用自动通过。' if agent['can_decide']
              else '当前角色只有查看/核对权限，确认需质量复核或客户岗位负责人。'),
    )


def describe(question, role, tier='basic', memory=None, has_blocker=False):
    """返回可写入审计和前端展示的智能体轨迹摘要。"""
    agent = agent_for(role)
    tools = plan_tools(question, memory, tier)
    return dict(
        agent=dict(role=role, name=agent['name'], goal=agent['goal']),
        tools=tools,
        memory=list(memory or []),
        model=llm.status(),
        decision_gate=decision_gate(role, has_blocker),
        workflow=WORKFLOW,
    )
