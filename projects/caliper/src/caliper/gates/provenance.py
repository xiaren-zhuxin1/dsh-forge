"""G6 数字溯源：claim 的人话里出现的每个数字，必须能在 evidence 或断言结果里找到。

合并自 financial-gate 的“数字覆盖”检查。caliper 原来的 NumericGate 只校验
**evidence 自己**的取值，不校验 ``claim.statement`` 里随手写的数字——模型完全可以在
statement 里加一个“毛利率 35%”而 evidence 只放了收盘价。

默认不挂进四道闸（避免对历史 verdict 误杀），通过 ``verify(extra_gates=[ProvenanceGate()])``
或 CLI ``--provenance`` 启用。
"""
from __future__ import annotations

import re

from ..expr import EvalError, check_assertion
from .base import GateContext, GateResult, RuleId

_NUM = re.compile(r"(?P<sign>[+-]?)(?P<num>\d+(?:\.\d+)?)\s*(?P<unit>亿|万|%|％)?")
_MULT = {"亿": 1e8, "万": 1e4, "%": 0.01, "％": 0.01}


def _field_tokens(registry) -> tuple[str, ...]:
    """含数字的字段名与别名。

    它们不是数值主张：``ma20``、``atr14``、``vol_ma5`` 里的数字是字段标识的一部分，
    扫描前必须摘掉，否则会把字段名当成"编造的数字"拦下来。
    长名优先，避免 ``ma5`` 先把 ``vol_ma5`` 咬掉一半。
    """
    names: set[str] = set(registry.fields)
    for spec in registry.fields.values():
        names.update(spec.aliases)
    return tuple(sorted((n for n in names if any(ch.isdigit() for ch in n)), key=len, reverse=True))


def _clean(text: str, tokens: tuple[str, ...] = ()) -> str:
    text = text.replace("−", "-").replace("–", "-").replace("—", "-")
    for token in tokens:
        text = re.sub(re.escape(token), " ", text, flags=re.IGNORECASE)
    for pat in (r"(19|20)\d{2}[-/]\d{1,2}[-/]\d{1,2}", r"\b(19|20)\d{2}\b", r"\b\d{6}\b",
                r"(?i)ma\d+", r"n=\d+"):
        text = re.sub(pat, " ", text)
    return text


def _numbers(text: str, tokens: tuple[str, ...] = ()):
    line = _clean(text, tokens)
    for m in _NUM.finditer(line):
        raw_num, unit = m.group("num"), m.group("unit")
        negative = m.group("sign") == "-"
        raw = ("-" if negative else "") + raw_num
        value = float(raw_num) * _MULT.get(unit or "", 1.0)
        if negative:
            value = -value
        after = line[m.end():m.end() + 1]
        if unit is None:
            if "." not in raw_num and abs(float(raw_num)) <= 12:
                continue
            if after in ("日", "年", "月", "期", "类", "个", "周"):
                continue
        yield raw, value, len(raw_num.split(".")[1]) if "." in raw_num else 0


def _covered(value: float, dec: int, allowed: list[float]) -> bool:
    for v in allowed:
        # 只在符号一致时比较四舍五入结果。否则 -0.012 与 +0.012
        # 在 dec=1 时都会变成 0.0，G6 会把方向相反的数字误判为有出处。
        same_sign = (v == 0 or value == 0 or (v > 0) == (value > 0))
        if same_sign and round(v, dec) == round(value, dec):
            return True
        if v != 0 and abs(v - value) / abs(v) < 2e-3:
            return True
    return False


class ProvenanceGate:
    name = "G6"

    def check(self, ctx: GateContext) -> GateResult:
        result = GateResult(gate=self.name)
        if ctx.view is None:
            return result
        global_allowed: list[float] = []
        tokens = _field_tokens(ctx.registry)
        for idx, claim in enumerate(ctx.verdict.claims):
            result.checked += 1
            allowed = [float(e.value) for e in claim.evidence
                       if e.kind == "numeric" and e.value is not None]
            # 文本依据里引用的数字也算“有出处”：statement 可以复述公告里的金额
            for e in claim.evidence:
                if e.kind == "text" and e.quote:
                    allowed += [value for _, value, _ in _numbers(e.quote, tokens)]
            try:
                _, detail = check_assertion(claim.assertion, ctx.view, ctx.verdict.asof)
                allowed += [float(detail["lhs"]), float(detail["rhs"])]
                if detail.get("rhs_high") is not None:
                    allowed.append(float(detail["rhs_high"]))
            except (EvalError, KeyError, TypeError):
                pass
            global_allowed += allowed
            for raw, value, dec in _numbers(claim.statement, tokens):
                if not _covered(value, dec, allowed):
                    result.fail(
                        rule_id=RuleId.PROVENANCE,
                        claim_idx=idx,
                        field="statement",
                        expected=f"数字 {raw} 需来自 evidence 或断言结果",
                        actual=f"允许值 {allowed[:6]}{'…' if len(allowed) > 6 else ''}",
                        hint=f"“{raw}”没有对应依据：补一条 evidence，或从 statement 删掉这个数字",
                    )

        # summary / invalidation / data_gaps 也会进入最终答复和收据。它们没有
        # “本 claim 的 evidence”可绑定，只能要求数字至少能在全篇 evidence 或
        # 断言结果中找到；找不到就说明是模型另写的数字，不能签进 PASS。
        for field_name in ("summary", "invalidation"):
            text = getattr(ctx.verdict, field_name, "") or ""
            result.checked += 1
            for raw, value, dec in _numbers(text, tokens):
                if not _covered(value, dec, global_allowed):
                    result.fail(
                        rule_id=RuleId.PROVENANCE,
                        claim_idx=None,
                        field=field_name,
                        expected=f"数字 {raw} 需来自全篇 evidence 或断言结果",
                        actual=f"允许值 {global_allowed[:6]}{'…' if len(global_allowed) > 6 else ''}",
                        hint=f"“{raw}”没有对应依据：补 evidence，或从 {field_name} 删掉这个数字",
                    )
        for i, gap in enumerate(ctx.verdict.data_gaps):
            result.checked += 1
            for raw, value, dec in _numbers(gap, tokens):
                if not _covered(value, dec, global_allowed):
                    result.fail(
                        rule_id=RuleId.PROVENANCE,
                        claim_idx=None,
                        field=f"data_gaps[{i}]",
                        expected=f"数字 {raw} 需来自全篇 evidence 或断言结果",
                        actual=f"允许值 {global_allowed[:6]}{'…' if len(global_allowed) > 6 else ''}",
                        hint=f"“{raw}”没有对应依据：补 evidence，或从 data_gaps 删掉这个数字",
                    )
        return result
