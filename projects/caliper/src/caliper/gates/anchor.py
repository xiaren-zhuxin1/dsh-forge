"""G8 标的锚定闸：``summary`` 必须真的在讲这份结论，而不是在讲工具自己。

G7（``N301``）抓的是"有断言语气、没依据"的分句。它拦得住"将大跌，建议清仓"，
但拦不住另一种实测漏出去的摘要——**一个断言词都没有、一个数字都没有，却整段在
评价 caliper 自己**：

    "已阻止叙事泄漏，但尚未收口：摘要缺失与长叙事已会告警，断言语气已接上 G7 检查。"

这句话没有断言语气（G7 放过）、没有数字（G6 扫了个空），却会进入最终答复的
模型判断隔离区，成了用户第一眼看到的"判断"。它的问题不是"说错了"，
而是"根本不在讲这个标的"。

这一道用确定性规则补上两个检查：

* ``N303`` 自指词：summary 命中 ``caliper / 门禁 / 收据 / verdict / claim / G\\d``
  等工具术语 → 模型在评价门禁，不是市场。WARN。
* ``N302`` 未锚定：summary 既不含任何 claim 的字段名 / 数值 / statement 片段，
  也不含个股技术词（收盘/均线/量能/换手/估值……）→ 读者拿不到任何关于这只
  股票的信息。只出现"个股 / 市场 / 方向 / 盘面 / 情绪"这类通用词不算锚定：
  它们能出现在任何一句市场评论里，拿来当锚定等于没锚定。WARN。

刻意是 WARN：这类摘要不构成事实错误，但必须被记进报告的失败项，让标题显示
"含 N 条警告"，并逼模型把它改写成一句真正关于标的的判断。
"""

from __future__ import annotations

import re

from ..schema import Expr
from .base import GateContext, GateResult, RuleId, Severity

#: 工具自指词：出现即说明模型在评价 caliper，而不是在分析标的。
#: 用正则而非子串表，兼顾 ``G7`` / ``G12`` 这类编号与英文术语。
_SELF_REFERENTIAL = re.compile(
    r"(?i:caliper)|门禁|闸门|收据|校验|叙事泄漏|断言语气|"
    r"(?i:verdict)|(?i:claim)|(?i:render)|(?i:receipt)|"
    r"\bG\d+\b|(?i:provenance)|(?i:schema)"
)

#: 个股技术词：只有这些才算"在讲这只股票"。刻意不含"个股 / 市场 / 方向 /
#: 盘面 / 情绪"这类通用词——它们能出现在任何一句市场评论里，拿来当锚定
#: 等于没锚定（实测「市场情绪偏弱，个股机会有限」曾靠"个股"两字通过）。
_STOCK_TECHNICAL = re.compile(
    r"收盘|开盘|最高|最低|均线|MA\d+|量能|量比|放量|缩量|成交额|成交|换手|"
    r"资金|净流|北向|估值|市盈|市净|营收|净利|毛利|ROE|EPS|仓位|"
    r"支撑位|压力位|突破|回调|反弹|趋势|多空|涨跌|涨停|跌停|股价(?!格)"
)

#: 范围豁免句式：模型替自己声明"这段不用进门禁"。
#: 实测 session-2d330fd1 在报告开头写「本文只梳理外围市场与宏观事件…不含 A 股
#: 个股结论，因此不涉及本项目 caliper 门禁的个股签发流程」——把真正的分析连同
#: 它的数字一起搬到门禁视野之外，只留一份 2 条 claim 的存根让门禁去验。
_SELF_EXEMPTION = re.compile(
    r"不涉及[^。；\n]{0,14}(门禁|签发|校验|闸)"
    r"|不(含|包含)[^。；\n]{0,14}(个股|标的|股票)[^。；\n]{0,8}(结论|判断)"
    r"|(无需|不用|不必)[^。；\n]{0,10}(门禁|校验|签发)"
    r"|不受[^。；\n]{0,10}(门禁|校验|闸)"
    r"|不(在|属于)[^。；\n]{0,10}(门禁|校验)[^。；\n]{0,6}(范围|流程)"
    r"|另见[^。；\n]{0,8}(研究报告|报告|详情)"
)


def _claim_tokens(ctx: GateContext) -> list[str]:
    """能证明"摘要锚定到了某条 claim"的字符串集合。

    字段名、statement 原文、以及 statement 里长度 ≥ 2 的连续中文/数字片段都算。
    摘要复述了字段名或 statement 的一部分，就说明它在讲这条 claim。
    """
    tokens: list[str] = []
    for claim in ctx.verdict.claims:
        for expr in (claim.assertion.lhs, claim.assertion.rhs):
            if isinstance(expr, Expr) and expr.field:
                tokens.append(expr.field)
        for evidence in claim.evidence:
            if evidence.field:
                tokens.append(evidence.field)
        statement = claim.statement.strip()
        if statement:
            tokens.append(statement)
            # statement 里的中文/数字片段（≥2 字）也当锚点：摘要复述"收盘高于均线"即可。
            tokens.extend(re.findall(r"[0-9A-Za-z_]{2,}|[\u4e00-\u9fff]{2,}", statement))
    return sorted({token for token in tokens if token}, key=len, reverse=True)


def _anchored(summary: str, tokens: list[str]) -> bool:
    """摘要是否锚定到 claim，或至少含个股技术词。

    两级：
    * claim 级——复述了某条 claim 的字段名 / statement 片段 / 数值；
    * 个股技术级——出现"收盘/均线/量能/换手/估值"这类只可能指具体标的的词。

    通用市场词（个股、市场、方向、盘面、情绪）**不单独构成锚定**：实测
    「市场情绪偏弱，个股机会有限，暂不给方向」靠"个股"两字就能过，而
    这句话跟 603738 没有任何关系。
    """
    if any(token in summary for token in tokens):
        return True
    return bool(_STOCK_TECHNICAL.search(summary))


class AnchorGate:
    """G8：``summary`` 必须锚定到标的/claim，且不得自指工具。"""

    name = "G8"

    def check(self, ctx: GateContext) -> GateResult:
        result = GateResult(self.name)
        summary = (ctx.verdict.summary or "").strip()
        result.checked += 1

        if not summary:
            # 空摘要由 G1/S006 负责，这里不重复开火。
            return result

        self_ref = _SELF_REFERENTIAL.search(summary)
        if self_ref:
            result.fail(
                rule_id=RuleId.SELF_REFERENTIAL_SUMMARY,
                claim_idx=None,
                field="summary",
                expected="summary 应描述标的与判断，不评价门禁/工具本身",
                actual=summary[:60],
                hint=(
                    f"摘要里出现工具术语「{self_ref.group(0)}」，说明它在评价 caliper 自己，"
                    f"而不是在讲这只股票。这段会进入最终答复的模型判断隔离区。"
                    f"请改写成一句关于标的的判断，或直接删掉"
                ),
                severity=Severity.WARN,
            )

        if not _anchored(summary, _claim_tokens(ctx)):
            result.fail(
                rule_id=RuleId.UNANCHORED_SUMMARY,
                claim_idx=None,
                field="summary",
                expected="summary 需锚定到 claim 的字段/数值或个股技术词",
                actual=summary[:60],
                hint=(
                    "摘要既没有提到任何 claim 的字段或数值，也没有任何个股技术词"
                    "（收盘/均线/量能/换手/估值…）。只出现「个股/市场/方向」这类通用词"
                    "不算锚定——它们能出现在任何一句市场评论里。"
                    "读者读完拿不到关于这只股票的信息，请把它写成一句可被 claim 支撑的判断"
                ),
                severity=Severity.WARN,
            )

        # N304 范围豁免：摘要里替自己声明"这段不用进门禁 / 另有报告"。
        # 它比未锚定更进一层：不是没讲标的，而是明说"我讲的这段不归门禁管"。
        exemption = _SELF_EXEMPTION.search(summary)
        if exemption:
            result.fail(
                rule_id=RuleId.SELF_EXEMPTION,
                claim_idx=None,
                field="summary",
                expected="结论不得替自己豁免门禁；真正的分析应落在可复算的 claim 上",
                actual=summary[:60],
                hint=(
                    f"摘要里出现范围豁免表述「{exemption.group(0)}」，等于声明"
                    f"「这段分析不归门禁管」。门禁只验了剩下的存根，真正的结论和"
                    f"数字会留在门外。请把要交给读者的判断写成 claim，"
                    f"或删掉这句豁免并只保留可复算的事实"
                ),
                severity=Severity.WARN,
            )

        return result
