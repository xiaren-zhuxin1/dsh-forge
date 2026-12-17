"""G7 叙事闸：自由文本里的断言语气，必须能找到依据。

G6（``--provenance``）只查**数字**：``statement`` / ``summary`` / ``invalidation``
里出现的每个数值都得能在 evidence 或断言结果里找到出处。它拦得住"编造 35% 毛利"，
拦不住"将大跌，建议清仓"——后者一个数字都没有，扫描器扫了个空。

而 ``summary`` 和 ``invalidation`` 恰恰是模型自由文本里最接近结论的部分：
render v4 把它们放进「模型判断（未校验·隔离展示）」区逐句编译——无绑定的断言句
会被剔除，但词表近似语义，换个说法仍可能漏过。``direction=no_call`` 时
``G2/G4/G5`` 全部不触发，这两段就成了无人看管的输出通道。

这一道用确定性的词表把它补上，不做语义判断，只问一句：

    这句（分句级）带了断言语气，却拿不到任何可复核的依据？
    → WARN，点名是哪一句。

## 两类断言词，放行条件不同（v4.5 收紧）

早期版本只要分句里出现**任意数字**就整句放行（``_HAS_SUBSTANCE`` 里的裸 ``\\d``）。
这留下一个实测盲区：``"收盘 25.98 元高于 22.828 元，建议继续观察"`` —— 数字是真的、
有出处，但"建议继续观察"这个**操作动作**跟那两个数字毫无关系，却被数字一起放过了。
"真数字 + 错建议"是最危险的组合：用对的数包装错的判断。

因此把断言词拆成两类：

* ``_ACTION_ASSERTIVE``：操作建议 / 方向预测（建议、清仓、将大跌、目标价……）。
  这类**不能**因为分句里有数字就放行——数字只证明数字对，不证明这个动作有依据。
  必须能指向某条 claim（字段名 / statement 原文 / doc_id）才放行。
* ``_SOFT_ASSERTIVE``：强断言副词（必然、势必、应该……）。这类只要分句里的数字
  都能被 evidence 覆盖、或能指向 claim，就放行。

"数字能被 evidence 覆盖"下沉 G6 的 ``_covered`` 逻辑到分句级：分句里出现的每个
数字都要能在全篇 evidence / 断言结果里找到出处，否则视为"没有可复核依据"。

刻意是 WARN 而不是 BLOCK：断言语气是修辞，不是事实错误。误杀一条合理判断
的代价（模型被逼着删掉真正的结论）高于漏掉一句空话的代价。但它必须被记进
报告的失败项，让读者在标题里看见"含 N 条警告"。
"""

from __future__ import annotations

import re

from ..schema import Expr
from .base import GateContext, GateResult, RuleId, Severity
from .provenance import _covered, _field_tokens, _numbers

#: 操作建议 / 方向预测词：对未发生的事下判断，或直接给出买卖动作。
#: 这类词**不因分句里有数字而放行**——数字对不代表这个动作有依据。
_ACTION_ASSERTIVE = (
    "将大跌", "将上涨", "将下跌", "将走弱", "将走强", "将承压", "将反弹", "将回调",
    "建议", "务必", "清仓", "减仓", "加仓", "建仓", "抄底", "止损", "止盈",
    "看多", "看空", "利好", "利空", "目标价",
    "值得买入", "可以买入", "可以卖出",
)

#: 强断言副词：语气强，但不像操作词那样直接下买卖指令。
#: 分句里的数字能被 evidence 覆盖、或能指向 claim，就放行。
_SOFT_ASSERTIVE = (
    "必然", "势必", "一定会", "注定", "应当", "应该",
)

#: 全部断言词（用于统计命中、生成提示）。
_ASSERTIVE = _ACTION_ASSERTIVE + _SOFT_ASSERTIVE

#: 分句切分：中英文句读 + 换行。断言语气和依据很少跨分句。
_CLAUSE_SPLIT = re.compile(r"[。；;！!？?\n]+")


def _claim_key_pairs(verdict) -> list[tuple[str, int]]:
    """(可绑定字符串, claim 下标) 对，按长度降序。

    claim 的字段名、statement 原文、以及 text evidence 的 ``doc_id`` 都算：
    模型引用"依据 1"也好，直接复述 ``net_inflow_main`` 也好，都说明它有出处。
    供 G7 判定与 render v4 的断言句编译共用。
    """
    pairs: dict[str, int] = {}
    for index, claim in enumerate(verdict.claims):
        for key in (f"claim[{index}]", claim.statement.strip()):
            if key:
                pairs.setdefault(key, index)
        for expr in (claim.assertion.lhs, claim.assertion.rhs):
            if isinstance(expr, Expr) and expr.field:
                pairs.setdefault(expr.field, index)
        for evidence in claim.evidence:
            if evidence.field:
                pairs.setdefault(evidence.field, index)
            if evidence.doc_id:
                pairs.setdefault(evidence.doc_id, index)
    return sorted(pairs.items(), key=lambda kv: len(kv[0]), reverse=True)


def _claim_keys(ctx: GateContext) -> list[str]:
    return [key for key, _ in _claim_key_pairs(ctx.verdict)]


def bound_claims(clause: str, verdict) -> list[int]:
    """这个分句能绑定到哪些 claim（去重、按出现顺序）。render v4 用它做绑定标注。"""
    seen: list[int] = []
    for key, index in _claim_key_pairs(verdict):
        if key in clause and index not in seen:
            seen.append(index)
    return seen


def is_assertive(clause: str) -> bool:
    """分句是否带断言语气（操作建议/方向预测/强断言副词）。"""
    return any(word in clause for word in _ASSERTIVE)


def _evidence_numbers(ctx: GateContext) -> list[float]:
    """全篇 evidence 与断言结果里出现过的数值，供分句级"数字是否被覆盖"判断。"""
    from ..expr import EvalError, check_assertion

    allowed: list[float] = []
    for claim in ctx.verdict.claims:
        for evidence in claim.evidence:
            if evidence.kind == "numeric" and evidence.value is not None:
                allowed.append(float(evidence.value))
        if ctx.view is not None:
            try:
                _, detail = check_assertion(claim.assertion, ctx.view, ctx.verdict.asof)
                allowed.append(float(detail["lhs"]))
                allowed.append(float(detail["rhs"]))
                if detail.get("rhs_high") is not None:
                    allowed.append(float(detail["rhs_high"]))
            except (EvalError, KeyError, TypeError):
                pass
    return allowed


def _numbers_all_covered(clause: str, allowed: list[float], tokens: tuple[str, ...]) -> bool:
    """分句里出现的每个数字都能在 allowed 里找到出处（四舍五入级）。

    没有任何数字时返回 ``False``——"没有数字"不等于"数字都被覆盖"，
    调用方要区分这两种情况。
    """
    found = False
    for _raw, value, dec in _numbers(clause, tokens):
        found = True
        if not _covered(value, dec, allowed):
            return False
    return found


def _scan(
    result: GateResult,
    text: str,
    field_name: str,
    keys: list[str],
    allowed: list[float],
    tokens: tuple[str, ...],
) -> None:
    result.checked += 1
    for clause in _CLAUSE_SPLIT.split(text or ""):
        stripped = clause.strip()
        if not stripped:
            continue
        action_hits = [word for word in _ACTION_ASSERTIVE if word in stripped]
        soft_hits = [word for word in _SOFT_ASSERTIVE if word in stripped]
        hits = action_hits + soft_hits
        if not hits:
            continue

        # 能指向某条 claim（字段名 / statement / doc_id）→ 有出处，放行。
        if any(key in stripped for key in keys):
            continue

        if action_hits:
            # 操作建议 / 方向预测：数字不能替代依据，必须指向 claim。
            # 走到这里说明既没有 claim 指向，也（可能）有数字——一律告警。
            reason = "操作建议或方向预测"
        else:
            # 强断言副词：分句里每个数字都被 evidence 覆盖就放行，否则告警。
            if _numbers_all_covered(stripped, allowed, tokens):
                continue
            reason = "强断言表述"

        result.fail(
            rule_id=RuleId.UNSUPPORTED_NARRATIVE,
            claim_idx=None,
            field=field_name,
            expected="带断言语气的分句需指向某条 claim（字段名 / statement / 文档）",
            actual=stripped[:60],
            hint=(
                f"「{stripped[:40]}」含{reason}（{'、'.join(hits[:3])}），"
                f"却没有任何指向 claim 的可复核依据。数字对不代表这个判断成立——"
                f"render v4 会把这类无绑定断言句从隔离区剔除。请改写成可复算的 claim，"
                f"或删掉断言语气、只陈述事实"
            ),
            severity=Severity.WARN,
        )


class NarrativeGate:
    """G7：``summary`` / ``invalidation`` / ``chat_note`` 的断言语气必须有依据。

    不查 ``claim.statement``——G6 已经在查它的数字，且 statement 直接由
    assertion 支撑，断言成立就说明它可复算。

    ``chat_note``（本回合实际回答）额外做**数字溯源**（N305，BLOCK）：
    它被 render 原样印进最终答复，是唯一不经 assertion 支撑的长文本输出通道。
    修辞性断言语气仍是 WARN（与 summary 同档），但"30 亿定增"这类无出处数字
    是事实错误，不是修辞——必须拦截，且降级产物中剔除 chat_note。
    """

    name = "G7"

    def check(self, ctx: GateContext) -> GateResult:
        result = GateResult(self.name)
        keys = _claim_keys(ctx)
        allowed = _evidence_numbers(ctx)
        tokens = _field_tokens(ctx.registry)
        _scan(result, ctx.verdict.summary, "summary", keys, allowed, tokens)
        _scan(result, ctx.verdict.invalidation, "invalidation", keys, allowed, tokens)
        chat_note = ctx.verdict.chat_note or ""
        if chat_note:
            _scan(result, chat_note, "chat_note", keys, allowed, tokens)
            self._check_chat_numbers(result, chat_note, allowed, tokens)
        return result

    @staticmethod
    def _check_chat_numbers(result: GateResult, text: str,
                            allowed: list[float], tokens: tuple[str, ...]) -> None:
        """chat_note 的每个数字必须能在全篇 evidence / 断言结果里找到出处。

        与 G6 对 summary 的口径一致（四舍五入级 + 相对误差 2e-3），但 G6 是
        可选闸而 chat_note 是默认输出通道，所以放在默认启用的 G7 里。
        """
        result.checked += 1
        seen: set[str] = set()
        for clause in _CLAUSE_SPLIT.split(text):
            stripped = clause.strip()
            if not stripped:
                continue
            for raw, value, dec in _numbers(stripped, tokens):
                if raw in seen or _covered(value, dec, allowed):
                    continue
                seen.add(raw)
                result.fail(
                    rule_id=RuleId.CHAT_NOTE_NUMBER,
                    claim_idx=None,
                    field="chat_note",
                    expected=f"数字 {raw} 需来自全篇 evidence 或断言结果",
                    actual=stripped[:60],
                    hint=(
                        f"chat_note 里的“{raw}”没有任何依据支撑。这段文字会原样"
                        f"进入最终答复——请为该数字补一条可复算的 claim/evidence，"
                        f"或从回答中删掉它。无出处的数字不能随回答交付"
                    ),
                )
