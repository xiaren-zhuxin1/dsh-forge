"""把已校验的 :class:`Report` 渲染成用户可见的最终答复。

为什么需要这一层：
hook 校验的是 ``caliper_handoff.json`` 里的结构化 ``Verdict``，不是模型最后
那段自然语言。模型完全可以交一份 PASS handoff，然后在聊天里另说一套。
``caliper render`` 让最终答复直接由已验证的 ``Report`` 生成，Stop hook 再用
``answer_path`` 对比最终消息，至少能保证“用户看到的文本就是已校验的那份”。
"""

from __future__ import annotations

import hashlib

from .gates.base import GateFailure
from .pipeline import Report, Status
from .schema import Assertion, Evidence, Expr

_DIRECTION_LABELS = {
    "bullish": "看多",
    "bearish": "看空",
    "neutral": "中性",
    "no_call": "不给方向",
}

_SUPPORT_LABELS = {
    "direction": "方向",
    "confidence": "置信度",
    "context": "背景",
}


def normalize_answer(text: str) -> str:
    """统一换行和行尾空白，供最终消息与渲染文件做确定性比较。"""
    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    lines = [line.rstrip() for line in normalized.split("\n")]
    return "\n".join(lines).strip()


def answer_sha256(text: str) -> str:
    """返回规范化后答复的 SHA-256；审计和 handoff 都可复用。"""
    return hashlib.sha256(normalize_answer(text).encode("utf-8")).hexdigest()


def _fmt_number(value: float | None) -> str:
    if value is None:
        return "null"
    if float(value).is_integer():
        return str(int(value))
    return f"{value:.6g}"


_OP_LABELS = {
    "gt": ">",
    "ge": ">=",
    "lt": "<",
    "le": "<=",
    "eq": "==",
    "neq": "!=",
    "between": "between",
}


def _fmt_expr(expr: Expr) -> str:
    if expr.fn == "ratio":
        args = [expr.field or "?", expr.denominator or "?"]
    elif expr.fn == "last":
        args = [expr.field or "?"]
    else:
        args = [expr.field or "?", str(expr.window if expr.window is not None else "?")]
    rendered = f"{expr.fn}({', '.join(args)})"
    if expr.asof is not None:
        rendered += f" @{expr.asof.isoformat()}"
    return rendered


def describe_assertion(assertion: Assertion, detail: dict | None = None) -> str:
    lhs = _fmt_expr(assertion.lhs)
    op = _OP_LABELS.get(assertion.op, assertion.op)
    if assertion.op == "between":
        rhs = f"{_fmt_number(float(assertion.rhs))} 到 {_fmt_number(assertion.rhs_high)}"
        core = f"{lhs} ∈ [{rhs}]"
    elif isinstance(assertion.rhs, Expr):
        core = f"{lhs} {op} {_fmt_expr(assertion.rhs)}"
    else:
        core = f"{lhs} {op} {_fmt_number(float(assertion.rhs))}"
    if assertion.unit:
        core += f" {assertion.unit}"
    if detail is not None:
        actual = _fmt_number(detail.get("lhs"))
        core += f"（实际左值 {actual} {assertion.unit}）"
    return core


def _fmt_model_text(value: str) -> str:
    return " ".join(str(value).split())


def _fmt_evidence(evidence: Evidence) -> str:
    if evidence.kind == "numeric":
        parts = [f"{evidence.field} = {_fmt_number(evidence.value)}"]
        if evidence.asof is not None:
            parts.append(f"asof {evidence.asof.isoformat()}")
        if evidence.source:
            parts.append(f"source {evidence.source}")
        return "；".join(parts)
    return f"{evidence.doc_id}：「{evidence.quote}」"


def _fmt_failure(failure: GateFailure) -> str:
    marker = "BLOCK" if failure.severity.value == "block" else "WARN"
    where = (
        f"claim[{failure.claim_idx}]"
        if failure.claim_idx is not None
        else "全局"
    )
    return f"- {marker} `{failure.rule_id}` {where}：{failure.hint}"


def _compiled_conclusion(report: Report) -> list[str]:
    """结论区由确定性字段编译，不再使用模型写的 summary。

    v4 的叙事编译器原则：用户看到的「结论」只能来自契约字段
    （direction/confidence/horizon）与已通过复算的断言——模型的自然语言
    判断全部移入隔离区，逐句做绑定检查。
    """
    verdict = report.verdict
    direction = _DIRECTION_LABELS.get(verdict.direction, verdict.direction)
    horizon = _fmt_model_text(verdict.horizon)
    n_direction = sum(1 for c in verdict.claims if c.supports == "direction")
    if verdict.direction == "no_call":
        head = f"不给方向（no_call）：{verdict.symbol} · 周期 {horizon}。以下仅列可复算事实。"
    else:
        head = (
            f"{direction} {verdict.symbol} · 置信度 {verdict.confidence:.0%} · 周期 {horizon}。"
            f"支撑断言 {n_direction} 条已通过确定性复算（见下节）。"
        )
    return [
        "## 结论（由已验证契约编译）",
        "",
        head,
        "",
        "> 本段由程序从契约字段编译，非模型自由文本。模型的自然语言判断见文末隔离区。",
        "",
    ]


def _compile_free_text(text: str, verdict) -> tuple[list[str], int]:
    """把模型自由文本编译成可交付句子：

    * 能绑定到 claim 的分句 → 保留，并标注依据编号；
    * 带断言语气却绑不到任何 claim 的分句 → **剔除**（不是警告，是不交付）；
    * 其余平叙分句 → 原样保留（仍标注"未校验"）。

    返回 (保留行, 剔除句数)。原文始终保留在 verdict.json 里供审计。
    """
    from .gates.narrative import _CLAUSE_SPLIT, bound_claims, is_assertive

    kept: list[str] = []
    dropped = 0
    for clause in _CLAUSE_SPLIT.split(text or ""):
        stripped = clause.strip()
        if not stripped:
            continue
        bindings = bound_claims(stripped, verdict)
        if bindings:
            marks = "、".join(f"claim[{i + 1}]" for i in bindings)
            kept.append(f"{stripped}（依据：{marks}）")
        elif is_assertive(stripped):
            dropped += 1
        else:
            kept.append(stripped)
    return kept, dropped


def render_report(report: Report) -> str:
    """把报告渲染成 Markdown。REFUSED 不泄露原结论的 claim。"""
    lines: list[str] = []

    if report.status is Status.REFUSED:
        lines.extend(
            [
                "# 金融结论：已拒绝（REFUSED）",
                "",
                "> 这份结论未通过 caliper 门禁，不能作为投资判断交付。",
                "",
                f"- 标的：{report.verdict.symbol}",
                f"- 基准日：{report.verdict.asof.isoformat()}",
                f"- 判断周期：{report.verdict.horizon}",
                "",
                "## 未通过项",
                "",
            ]
        )
        if report.failures:
            lines.extend(_fmt_failure(failure) for failure in report.failures)
        else:
            lines.append("- 门禁拒绝了这份结论，但没有返回可读的失败项。")
        lines.extend(
            [
                "",
                "## 处理建议",
                "",
                "按上面的失败项修改结构化结论，重新运行 `caliper verify`；"
                "未通过前不要把这段内容当成分析结论。",
                "",
                "---",
                "",
                "由 caliper render v4 生成；REFUSED 不包含任何 claim。",
            ]
        )
        return "\n".join(lines).strip() + "\n"

    if report.status is Status.DEGRADED:
        failure_count = len(report.failures)
        lines.extend(
            [
                f"# 校验附注（DEGRADED：只保留事实，含 {failure_count} 条未通过项）",
                "",
                "部分 claim 未通过校验，方向已归零；下面只有可复算的事实，不构成方向性判断。",
                "",
            ]
        )
    else:
        warning_count = sum(1 for failure in report.failures if failure.severity.value != "block")
        title = (
            f"# 校验附注（PASS，含 {warning_count} 条警告）"
            if warning_count
            else "# 校验附注（PASS）"
        )
        lines.extend([title, "", *_compiled_conclusion(report)])

    direction = _DIRECTION_LABELS.get(report.verdict.direction, report.verdict.direction)
    if report.status is Status.DEGRADED:
        direction = "不给方向（DEGRADED）"
    lines.extend(
        [
            f"标的：{report.verdict.symbol} · 方向：{direction} · 置信度：{report.verdict.confidence:.0%} · 基准日：{report.verdict.asof.isoformat()}",
            "口径：A 股个股日线，截至基准日；盘中与实时变化不在本校验范围",
            "",
            "## 已校验事实",
            "",
        ]
    )

    # pointer 模式：依据的数值/引文用物化副本（来自数据，不是模型手写）。
    effective = report.materialized or report.verdict
    snapshots = {item.get("claim_idx"): item for item in report.assertions}
    for index, claim in enumerate(effective.claims, start=1):
        detail = snapshots.get(index - 1)
        lines.append(f"{index}. {describe_assertion(claim.assertion, detail)}")
        for evidence in claim.evidence:
            lines.append(f"   - 依据：{_fmt_evidence(evidence)}")
        lines.append("")

    if not effective.claims:
        lines.extend(["- 没有可渲染的 claim。", ""])

    # 交易计划（v0.16.0）：价位来自契约，赔付比由程序计算——不再是模型口算。
    plan = report.verdict.plan
    if plan is not None:
        rr = plan.reward_risk
        lines.extend(["## 交易计划（算术由程序计算）", ""])
        lines.append("> 价位为模型提案，非数据事实；程序校验其排序自洽并计算赔付比。")
        lines.append(
            f"- 买入区间：{plan.buy_low:g} ~ {plan.buy_high:g}（按中值 {plan.entry_mid:g} 计）"
        )
        lines.append(f"- 止损：{plan.stop:g}（距中值 {plan.risk:.2f}）")
        lines.append(f"- 目标：{plan.target:g}（距中值 {plan.reward:.2f}）")
        if rr is None:
            lines.append("- 赔付比：无法计算（风险 ≤ 0，请检查价位）")
        else:
            lines.append(f"- 赔付比：1:{rr:.2f}（收益 {plan.reward:.2f} / 风险 {plan.risk:.2f}，程序计算）")
        lines.append("")

    if report.patches:
        lines.extend(["## 自愈记录", ""])
        lines.extend(f"- {patch}" for patch in report.patches)
        lines.append("")

    if report.failures:
        heading = (
            "## 门禁警告（未拦截）"
            if report.status is Status.PASS
            else "## 门禁未通过项"
        )
        lines.extend([heading, ""])
        lines.extend(_fmt_failure(failure) for failure in report.failures)
        lines.append("")

    # ---- 模型判断隔离区：逐句编译，无依据的断言句不交付 ----
    verdict = report.verdict
    dropped_total = 0
    line_blocks: list[list[str]] = []

    summary_lines, dropped = _compile_free_text(verdict.summary, verdict)
    dropped_total += dropped
    if summary_lines:
        line_blocks.append(["### 模型结论（未校验）", ""] + summary_lines + [""])

    claim_lines = [f"- claim[{i}]：{_fmt_model_text(c.statement)}"
                   for i, c in enumerate(verdict.claims, start=1)]
    inv_lines, dropped = _compile_free_text(verdict.invalidation, verdict)
    dropped_total += dropped
    line_blocks.append(
        ["### 判断要素（模型原文）", "",
         f"- 判断周期：{_fmt_model_text(verdict.horizon)}"]
        + claim_lines
        + [f"- 失效条件：{line}" for line in inv_lines]
        + [""]
    )

    if verdict.data_gaps:
        line_blocks.append(["### 数据缺口", ""]
                           + [f"- {_fmt_model_text(gap)}" for gap in verdict.data_gaps] + [""])
    if verdict.methodology:
        line_blocks.append(["### 方法论", ""]
                           + [f"- {_fmt_model_text(item)}" for item in verdict.methodology] + [""])

    chat_lines, dropped = _compile_free_text(verdict.chat_note, verdict)
    dropped_total += dropped
    if chat_lines:
        line_blocks.append(["### 本回合实际回答（未校验）", ""] + chat_lines + [""])

    lines.extend(["## 模型判断（未校验·隔离展示）", ""])
    for block in line_blocks:
        lines.extend(block)
    if dropped_total:
        lines.extend([
            f"> 已剔除 {dropped_total} 句无依据断言（带操作建议/方向预测/强断言语气，"
            f"却绑不到任何已验证 claim）。原文保留在 verdict.json 供审计。",
            "",
        ])

    mode_note = (
        "依据数值与引文由指针物化（模型只给坐标，事实来自数据）。"
        if report.materialized is not None
        else ""
    )
    lines.extend(
        [
            "---",
            "",
            "由 caliper render v4 生成。结论区由已验证契约编译；「已校验事实」来自结构化复算；"
            "「模型判断」隔离展示，无依据断言句已剔除。"
            + mode_note
            + "依据中的 source 是模型标注，caliper 不独立核验来源标签。",
        ]
    )
    return "\n".join(lines).strip() + "\n"
