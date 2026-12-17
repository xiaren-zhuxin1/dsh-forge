"""G2 事实闸：取值 / 口径 / 求值。

这是投入产出比最高的一道，全部确定性代码，没有任何模型参与。
它拦的是 F1（编造）与 F3（断言为假），以及 F2（口径错配）。
"""

from __future__ import annotations

import math

from ..expr import EvalError, check_assertion
from ..schema import Expr
from .base import GateContext, GateResult, RuleId, Severity

#: 数值比对容差。行情最小单位是分，1e-6 足够宽容又不至于放过 0.1% 的偏差。
REL_TOL = 1e-6


class NumericGate:
    name = "G2"

    def check(self, ctx: GateContext) -> GateResult:
        result = GateResult(self.name)

        if ctx.view is None:
            result.fail(
                rule_id=RuleId.EVAL_ERROR,
                claim_idx=None,
                field="view",
                expected="提供数据视图",
                actual="None",
                hint="没有数据视图无法复算，闸门跳过等于没有门禁",
                severity=Severity.BLOCK,
                fatal=True,
            )
            return result

        for index, claim in enumerate(ctx.verdict.claims):
            result.checked += 1

            # --- 2b 口径 ---------------------------------------------------
            for issue in ctx.registry.check_assertion(claim.assertion, ctx.horizon_days):
                result.fail(
                    rule_id=issue.rule_id,
                    claim_idx=index,
                    field="assertion",
                    expected="字段频率 / 单位 / 累计口径自洽",
                    actual=str(issue),
                    hint=str(issue),
                )

            # --- 2b'' 未复权数据上的跨日变化率 ------------------------------
            # 有数据收据时以**签名声明**为准（meta.adjust 只是自述）：
            #   收据证实 adjust=none 且无复权因子 → F113 BLOCK（确知不可复权，拒开 pct）；
            #   收据声明已复权 → 信任签名声明，不再警示。
            # 无收据时退回 meta.adjust=="none" 的 F112 WARN（怀疑，非确知）。
            has_pct = any(expr.fn == "pct" for expr in claim.assertion.iter_exprs())
            receipt = ctx.meta.get("data_receipt")
            if has_pct and isinstance(receipt, dict) and receipt:
                if receipt.get("adjust") == "none" and not receipt.get("adj_factor_available"):
                    result.fail(
                        rule_id=RuleId.UNADJUSTED_PCT_BLOCK,
                        claim_idx=index,
                        field="assertion",
                        expected="复权价序列，或数据收据声明复权因子可用",
                        actual="数据收据证实 adjust='none' 且无复权因子",
                        hint=(
                            "已验证的数据收据证实这是未复权价且无复权因子：pct 跨除权日"
                            "会把送转/分红当成涨跌，无法定位也无法剔除。拒开此类断言——"
                            "请改用复权数据源，或改用同日比较（last/ratio）"
                        ),
                        severity=Severity.BLOCK,
                    )
            elif has_pct and ctx.meta.get("adjust") == "none":
                result.fail(
                    rule_id=RuleId.UNADJUSTED_PCT,
                    claim_idx=index,
                    field="assertion",
                    expected="复权价序列，或数据包提供复权因子",
                    actual="meta.adjust='none'（未复权，无数据收据佐证）",
                    hint=(
                        "数据包自述未复权，pct 跨除权日会把送转/分红当成涨跌。"
                        "请改用复权数据源，或在结论中注明该变化率未剔除除权影响"
                    ),
                    severity=Severity.WARN,
                )

            # --- 2b' 依据与断言是否相干 --------------------------------------
            # 实测见过：断言写成 close >= close（恒真无意义），依据却是另一批字段。
            # 这种 claim 能通过数值校验，但对结论没有任何支撑作用。
            assertion_keys = {
                key
                for key in (claim.assertion.lhs.field, claim.assertion.lhs.denominator)
                if key
            }
            if isinstance(claim.assertion.rhs, Expr) and claim.assertion.rhs.field:
                assertion_keys.add(claim.assertion.rhs.field)
            evidence_keys = {
                e.field for e in claim.evidence if e.kind == "numeric" and e.field
            }
            if evidence_keys and assertion_keys and not (evidence_keys & assertion_keys):
                result.fail(
                    rule_id=RuleId.EVIDENCE_MISMATCH,
                    claim_idx=index,
                    field="evidence",
                    expected=f"依据涉及断言里的字段（{sorted(assertion_keys)}）",
                    actual=f"依据涉及 {sorted(evidence_keys)}",
                    hint="列出的依据与断言引用的字段完全不相干，等于没有支撑；请换成相关字段",
                    severity=Severity.WARN,
                )

            # --- 2b'' 恒真断言 ----------------------------------------------
            # lhs 与 rhs 是同一个取值且 op 允许相等时，断言恒成立、零信息量。
            # 它比"依据无关"更严重：连错都算不上，只是让一条空 claim 通过全部校验。
            rhs = claim.assertion.rhs
            lhs = claim.assertion.lhs
            if (
                isinstance(rhs, Expr)
                and lhs.field
                and lhs.field == rhs.field
                and lhs.fn == rhs.fn
                and (lhs.window or 0) == (rhs.window or 0)
                and claim.assertion.op in ("ge", "le", "eq")
            ):
                result.fail(
                    rule_id=RuleId.TAUTOLOGY,
                    claim_idx=index,
                    field="assertion",
                    expected="断言应对数据有约束力",
                    actual=f"{lhs.fn}({lhs.field}) {claim.assertion.op} 它自己，恒成立",
                    hint=(
                        "这条断言永远为真，不构成任何判断。"
                        "请改成与另一个字段或一个具体阈值的比较"
                    ),
                )

            # --- 2a 取值 ---------------------------------------------------
            for evidence in claim.evidence:
                if evidence.kind != "numeric":
                    continue
                # 未注册字段不能因为"数据包里刚好有值"就放行：
                # 没有 Registry 元数据，单位、频率、符号、来源全都无法核对。
                if evidence.field is None or not ctx.registry.has_field(evidence.field):
                    result.fail(
                        rule_id=RuleId.FIELD_UNKNOWN,
                        claim_idx=index,
                        field=f"evidence[{evidence.field}]",
                        expected="Registry 已注册字段",
                        actual=repr(evidence.field),
                        hint=(
                            f"依据字段 {evidence.field!r} 未在 Registry 注册；"
                            f"请改用已注册字段，或先在口径表里补上它的单位/频率/符号约定"
                        ),
                    )
                    continue
                if evidence.value is None or evidence.asof is None:
                    continue

                # 日期必须是交易日。不是的话 series() 会静默回退到之前最近一期，
                # 模型写个周日也能"取到"周五的数据并通过校验 —— 这种回退要暴露出来。
                # 但要区分两种"不在日历"：覆盖范围内非交易日（真问题）与
                # 超出覆盖范围（数据窗口不足，季频字段的报告期日常见）——
                # 后者不能误报成"非交易日"。
                has_date = getattr(ctx.view, "has_date", None)
                if callable(has_date) and not has_date(evidence.asof):
                    cal_range = getattr(ctx.view, "calendar_range", None)
                    out_of_range = (
                        cal_range is not None
                        and not (cal_range[0] <= evidence.asof <= cal_range[1])
                    )
                    if out_of_range:
                        lo, hi = cal_range
                        expected = f"数据日历覆盖范围 {lo} ~ {hi} 内的交易日"
                        hint = (
                            f"{evidence.asof} 超出数据日历覆盖范围（{lo} ~ {hi}），"
                            f"无法确认是否交易日，也无法按该日取值；"
                            f"请扩大数据包日期窗口，或把 asof 改为覆盖范围内的披露/交易日"
                        )
                    else:
                        expected = "交易日历内的日期"
                        hint = (
                            f"{evidence.asof} 不在交易日历内，实际取到的是它之前最近一期的数据；"
                            f"请改用日历内出现的日期"
                        )
                    result.fail(
                        rule_id=RuleId.ASOF_NOT_TRADING,
                        claim_idx=index,
                        field=f"evidence[{evidence.field}].asof",
                        expected=expected,
                        actual=str(evidence.asof),
                        hint=hint,
                        severity=Severity.WARN,
                    )

                values = list(ctx.view.series(evidence.field, evidence.asof, 1))
                if not values:
                    result.fail(
                        rule_id=RuleId.VALUE_MISSING,
                        claim_idx=index,
                        field=f"evidence[{evidence.field}]",
                        expected=f"{evidence.asof} 存在取值",
                        actual="无数据",
                        hint=(
                            f"数据源中 {evidence.field} 在 {evidence.asof} 无记录；"
                            f"若当日停牌或无披露，请改写依据或列入 data_gaps"
                        ),
                    )
                    continue

                actual = values[-1]

                # 符号合法性：收盘价为负、成交量为负这类错误必须先拦
                sign_issue = ctx.registry.field(evidence.field).check_sign(actual)
                if sign_issue:
                    result.fail(
                        rule_id=RuleId.SIGN,
                        claim_idx=index,
                        field=f"evidence[{evidence.field}].value",
                        expected="非负",
                        actual=f"{actual:,.6g}",
                        hint=f"{sign_issue}；请核对数据源或字段映射",
                    )

                if not math.isclose(evidence.value, actual, rel_tol=REL_TOL, abs_tol=0.0):
                    result.fail(
                        rule_id=RuleId.VALUE,
                        claim_idx=index,
                        field=f"evidence[{evidence.field}].value",
                        expected=f"{actual:,.6g}",
                        actual=f"{evidence.value:,.6g}",
                        hint=(
                            f"{evidence.field} 在 {evidence.asof} 的真实值为 {actual:,.6g}，"
                            f"不是你写的 {evidence.value:,.6g}；请按真实值重写"
                        ),
                    )

            # --- 2c 求值 ---------------------------------------------------
            try:
                ok, detail = check_assertion(claim.assertion, ctx.view, ctx.verdict.asof)
            except EvalError as exc:
                result.fail(
                    rule_id=RuleId.EVAL_ERROR,
                    claim_idx=index,
                    field="assertion",
                    expected="可求值的断言",
                    actual=str(exc),
                    hint=f"断言无法计算：{exc}；请检查窗口期数与字段是否有足够历史",
                )
                continue

            if not ok:
                result.fail(
                    rule_id=RuleId.ASSERTION,
                    claim_idx=index,
                    field="assertion",
                    expected=f"按声明口径求值应满足 {detail['op']} {detail['rhs']:,.6g}",
                    actual=f"{detail['lhs']:,.6g}",
                    hint=(
                        f"断言不成立：按原始数据算出的结果是 {detail['lhs']:,.6g}，"
                        f"不满足 {detail['op']} {detail['rhs']:,.6g}。"
                        f"请改写 statement 与 assertion，或更换依据"
                    ),
                )

        return result
