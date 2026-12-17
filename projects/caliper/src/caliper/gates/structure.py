"""G1 结构闸。

pydantic 已经在构造 :class:`~caliper.schema.Verdict` 时保证了字段齐备、枚举合法、
置信度在 [0,1]、非 no_call 必有一条 direction claim、没有未来函数。
所以这一道只剩 pydantic 管不了的业务规则。
"""

from __future__ import annotations

import re

from ..registry import parse_horizon
from ..schema import SUPPORTED_SCHEMA_VERSIONS
from .base import GateContext, GateResult, RuleId, Severity

#: ``direction=no_call`` 时 summary 的字数上限。
#: 不给方向的结论只需要说清"哪条依据不足"，100 字足够；超出说明模型在写叙事。
MAX_NO_CALL_SUMMARY_CHARS = 100


def _symbol_parts(value: str) -> tuple[str, str] | None:
    """'600000' / 'sh600000' / '600000.SH' → (market|'', code)；非法返回 None。"""
    raw = str(value).strip().lower()
    if raw.endswith((".sh", ".sz", ".bj")):
        raw = raw[-2:] + raw[:-3]
    m = re.fullmatch(r"(sh|sz|bj)?(\d{6})", raw)
    return (m.group(1) or "", m.group(2)) if m else None


class StructureGate:
    name = "G1"

    def check(self, ctx: GateContext) -> GateResult:
        result = GateResult(self.name)
        verdict = ctx.verdict
        result.checked = 1

        if verdict.schema_version not in SUPPORTED_SCHEMA_VERSIONS:
            # 版本不符意味着字段语义无法保证（1.0 没有 symbol、receipt 口径不同）。
            # 在错的契约上继续校验得到的 PASS 是假保证 → fatal，整份拒绝。
            result.fail(
                rule_id=RuleId.SCHEMA_VERSION,
                claim_idx=None,
                field="schema_version",
                expected=" / ".join(SUPPORTED_SCHEMA_VERSIONS),
                actual=verdict.schema_version,
                hint=f"schema_version 必须是 {SUPPORTED_SCHEMA_VERSIONS} 之一；"
                     f"版本不符时字段语义无法保证，请升级结论格式后重跑",
                fatal=True,
            )

        # S007：标的是契约的一部分。没有它，同一份数字改个标签就能当成另一只票发布；
        # 收据也无法证明"这份结论讲的是谁"。
        verdict_symbol = _symbol_parts(verdict.symbol)
        if verdict_symbol is None:
            result.fail(
                rule_id=RuleId.SYMBOL,
                claim_idx=None,
                field="symbol",
                expected="6 位代码，可带 sh/sz/bj 前缀",
                actual=verdict.symbol,
                hint="symbol 缺失或非法；结论必须绑定到具体标的",
                fatal=True,
            )
        elif str(ctx.meta.get("symbol", "") or "").strip():
            meta_symbol = str(ctx.meta["symbol"]).strip()
            meta_parts = _symbol_parts(meta_symbol)
            if meta_parts is None:
                result.fail(
                    rule_id=RuleId.SYMBOL,
                    claim_idx=None,
                    field="symbol",
                    expected="数据包 meta.symbol 为合法代码",
                    actual=meta_symbol,
                    hint="数据包的 meta.symbol 非法，无法确认这份数据属于谁；拒绝签发",
                    fatal=True,
                )
            else:
                v_mkt, v_code = verdict_symbol
                m_mkt, m_code = meta_parts
                mismatch = v_code != m_code or (bool(v_mkt) and bool(m_mkt) and v_mkt != m_mkt)
                if mismatch:
                    result.fail(
                        rule_id=RuleId.SYMBOL,
                        claim_idx=None,
                        field="symbol",
                        expected=f"与数据包一致：{meta_symbol}",
                        actual=verdict.symbol,
                        hint=(
                            "结论标的与数据包标的不是同一只：同一份数字不能当作另一只标的的结论；"
                            "请用该标的自己的数据重新生成，或改回正确 symbol"
                        ),
                        fatal=True,
                    )

        try:
            parse_horizon(verdict.horizon)
        except ValueError as exc:
            result.fail(
                rule_id=RuleId.HORIZON,
                claim_idx=None,
                field="horizon",
                expected="可解析的周期，如 '5个交易日'",
                actual=verdict.horizon,
                hint=f"{exc}；请改写成 '5个交易日' / '两周' / '明日' 这类形式",
                fatal=True,
            )

        if (
            verdict.direction != "no_call"
            and verdict.confidence > 0.7
            and len(verdict.claims) < 2
        ):
            result.fail(
                rule_id=RuleId.CONFIDENCE_DENSITY,
                claim_idx=None,
                field="confidence",
                expected="confidence > 0.7 时应有 >= 2 条 claim 支撑",
                actual=f"confidence={verdict.confidence}, claims={len(verdict.claims)}",
                hint="降低 confidence，或补充独立依据",
                severity=Severity.WARN,
            )

        # S006：不给方向 / 没给依据的摘要 —— 隔离区的模型判断会空着或跑偏。
        #
        # v4.5 起不再豁免 ``no_call``：``direction`` 归零时 ``G2/G4/G5`` 全部不触发，
        # ``summary`` 成了隔离区里唯一会进入最终答复、却谁也管不到的自由文本。允许它在
        # 完全没有结构化依据的情况下写"将大跌 / 建议清仓"，等于给门禁开一条旁路。
        summary = verdict.summary.strip()
        if not summary:
            result.fail(
                rule_id=RuleId.SUMMARY,
                claim_idx=None,
                field="summary",
                expected="一句话结论：方向 + 周期 + 最关键的一条依据",
                actual="空",
                hint=(
                    "summary 会进入最终答复的模型判断隔离区；不写的话读者只能看到元数据。"
                    "请补一句方向与周期的判断，不要写归因"
                ),
                severity=Severity.WARN,
            )
        elif verdict.direction == "no_call" and len(summary) > MAX_NO_CALL_SUMMARY_CHARS:
            # no_call 的摘要只能是"为什么给不出方向"，不能借这个位置写长文叙事。
            # 长度是唯一能确定性判定的代理指标：方向性结论一定短，归因长文一定长。
            result.fail(
                rule_id=RuleId.SUMMARY,
                claim_idx=None,
                field="summary",
                expected=f"不给方向时 summary 不超过 {MAX_NO_CALL_SUMMARY_CHARS} 字，只说明依据不足",
                actual=f"{len(summary)} 字",
                hint=(
                    "方向为 no_call 时没有方向性断言支撑摘要，长文本只能是模型叙事，"
                    "读者会把它当成结论。请压到一句'哪条依据不足、因此不给方向'，"
                    "归因与分析放到 claim 里或干脆不写"
                ),
                severity=Severity.WARN,
            )

        return result
