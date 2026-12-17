"""交易计划算术自洽闸（L207 / L208，v0.16.0）。

伊利案例复现：模型在「未经校验」区写「风险收益比约 1:3（33.9 买入 / 33.3
止损 / 36.8 目标）」，按它自己的数算是 1:4.83，偏差 61%。计划进契约后，
排序与赔付比是纯算术，门禁必须自己算、自己拦。
"""

from __future__ import annotations

from datetime import date

import pytest

from caliper.pipeline import Status, verify
from caliper.registry import Registry
from caliper.render import render_report
from caliper.schema import Assertion, Claim, Evidence, Expr, Plan, Verdict
from caliper.view import SeriesView

ASOF = date(2026, 12, 11)

BARS = {
    "close": [33.0, 33.5, 34.0, 34.4, 34.7],
    "ma20": [32.9, 33.0, 33.1, 33.2, 33.329],
    "net_inflow_main": [1.0e8, -0.5e8, 1.0e8, -0.5e8, 2.0e8],
}

# 与伊利结论同形的「同类别」与「不同类别」claim 各一条，保证 L202 能过。
def _claims() -> list[Claim]:
    return [
        Claim(
            statement="收盘价站上20日均线",
            assertion=Assertion(
                op="gt",
                lhs=Expr(fn="last", field="close"),
                rhs=Expr(fn="last", field="ma20"),
                unit="CNY",
            ),
            evidence=[
                Evidence(kind="numeric", field="close", asof=ASOF, value=34.7),
                Evidence(kind="numeric", field="ma20", asof=ASOF, value=33.329),
            ],
            supports="direction",
            rule_id="ma_trend_v1",
        )
    ]


def _verdict(**overrides) -> Verdict:
    base = dict(
        schema_version="1.1",
        symbol="600887",
        asof=ASOF,
        direction="bullish",
        confidence=0.6,
        horizon="60个交易日",
        summary="中期趋势向上",
        claims=_claims(),
        invalidation="收盘价跌破20日均线则判断失效",
    )
    base.update(overrides)
    return Verdict.model_validate(base)


@pytest.fixture(scope="module")
def registry() -> Registry:
    return Registry.load_builtin("cn_equity")


def _run(verdict: Verdict, registry: Registry):
    view = SeriesView.from_bundle(
        {"dates": ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"],
         "bars": BARS, "docs": {}}
    )
    return verify(verdict, registry=registry, view=view, docs={}, meta={})


# ─── L207 排序自洽 ───

def test_plan_order_is_validated(registry):
    """止损高于买区、目标低于买区，必须 BLOCK。"""
    plan = Plan(buy_low=33.78, buy_high=34.02, stop=34.50, target=33.00)
    report = _run(_verdict(plan=plan), registry)
    assert report.status is Status.REFUSED
    assert any(f.rule_id == "L207" for f in report.failures)


def test_plan_buy_range_inverted(registry):
    """买区高低倒挂也是错误指令。"""
    plan = Plan(buy_low=34.02, buy_high=33.78, stop=33.33, target=37.0)
    report = _run(_verdict(plan=plan), registry)
    assert report.status is Status.REFUSED
    assert any(f.rule_id == "L207" for f in report.failures)


def test_valid_plan_passes(registry):
    plan = Plan(buy_low=33.78, buy_high=34.02, stop=33.33, target=37.0)
    report = _run(_verdict(plan=plan), registry)
    assert not any(f.rule_id == "L207" for f in report.failures)


# ─── L208 赔付比一致 ───

def test_stated_rr_mismatch_is_blocked(registry):
    """伊利原案：声称 1:3，实际 (36.8-33.9)/(33.9-33.3)=4.83。"""
    plan = Plan(buy_low=33.9, buy_high=33.9, stop=33.3, target=36.8)
    report = _run(
        _verdict(plan=plan, summary="中期趋势向上，盈亏比约 1:3，可分批参与"),
        registry,
    )
    assert report.status is Status.REFUSED
    failure = next(f for f in report.failures if f.rule_id == "L208")
    assert "4.83" in failure.expected or "4.8" in failure.expected
    assert "赔付比 3" in failure.actual


def test_stated_rr_matching_passes(registry):
    """同样价位，把声称改成真实值 1:4.83，不该拦。"""
    plan = Plan(buy_low=33.9, buy_high=33.9, stop=33.3, target=36.8)
    report = _run(_verdict(plan=plan, summary="中期趋势向上，盈亏比约 1:4.8"), registry)
    assert not any(f.rule_id == "L208" for f in report.failures)


def test_rr_within_tolerance_not_blocked(registry):
    """区间取值口径造成的小偏差（<20%）不拦——只抓真的口算错误。"""
    plan = Plan(buy_low=33.78, buy_high=34.02, stop=33.33, target=37.0)
    # 中值赔付比 = (37-33.9)/(33.9-33.33) = 5.44；声称 1:5.2 → 偏差 4.5%
    report = _run(_verdict(plan=plan, summary="盈亏比约 1:5.2"), registry)
    assert not any(f.rule_id == "L208" for f in report.failures)


def test_no_plan_is_backward_compatible(registry):
    """不给 plan 时行为与旧版一致：不新增失败项。"""
    report = _run(_verdict(), registry)
    assert not any(f.rule_id in ("L207", "L208") for f in report.failures)


def test_plan_rendered_with_computed_rr(registry):
    """报告里的赔付比必须由程序算出来（1:4.83），不是模型口算的文本。"""
    plan = Plan(buy_low=33.9, buy_high=33.9, stop=33.3, target=36.8)
    report = _run(_verdict(plan=plan, claims=_two_claims()), registry)
    assert report.status is Status.PASS
    text = render_report(report)
    assert "## 交易计划（算术由程序计算）" in text
    assert "1:4.83" in text
    assert "33.9" in text and "36.8" in text


def test_plan_requires_positive_prices():
    """schema 层就拒绝非正价格。"""
    with pytest.raises(ValueError):
        Plan(buy_low=0, buy_high=34.02, stop=33.33, target=37.0)
    with pytest.raises(ValueError):
        Plan(buy_low=33.78, buy_high=34.02, stop=-1, target=37.0)


# ─── v0.16.1 自审修复回归 ───

GOOD_PLAN = Plan(buy_low=33.78, buy_high=34.02, stop=33.33, target=37.0)  # RR≈5.44


def _two_claims() -> list[Claim]:
    """两条独立类别 claim（价格趋势 + 资金流），供 L202/降级测试用。"""
    claims = _claims()
    claims.append(
        Claim(
            statement="近三日主力资金净流入为正",
            assertion=Assertion(
                op="gt",
                lhs=Expr(fn="sum", field="net_inflow_main", window=3),
                rhs=0.0,
                unit="CNY",
            ),
            evidence=[
                Evidence(kind="numeric", field="net_inflow_main", asof=ASOF, value=2.0e8)
            ],
            supports="direction",
            rule_id="capital_flow_v1",
        )
    )
    return claims


def test_rr_before_keyword_is_caught(registry):
    """①「以1:3的盈亏比」比例在关键词前，旧版会漏。"""
    report = _run(_verdict(plan=GOOD_PLAN, summary="以1:3的盈亏比参与"), registry)
    assert report.status is Status.REFUSED
    assert any(f.rule_id == "L208" for f in report.failures)


def test_rr_in_invalidation_is_caught(registry):
    """②比例写在 invalidation 里也要核。"""
    report = _run(
        _verdict(plan=GOOD_PLAN, invalidation="跌破33.33失效；盈亏比约1:3"), registry
    )
    assert any(f.rule_id == "L208" for f in report.failures)


def test_multiple_rr_all_checked(registry):
    """③summary 正确但 chat_note 错误，不能只核第一处。"""
    report = _run(
        _verdict(plan=GOOD_PLAN, summary="盈亏比约1:5.4", chat_note="补充：盈亏比约1:3"),
        registry,
    )
    assert any(f.rule_id == "L208" for f in report.failures)


def test_rr_substring_no_false_positive(registry):
    """④CURRENT 里的 RR 不该误命中（词边界）。"""
    report = _run(
        _verdict(plan=GOOD_PLAN, summary="CURRENT 仓位与基准比例 1:3 无关赔付"), registry
    )
    assert not any(f.rule_id == "L208" for f in report.failures)


def test_no_call_with_plan_is_refused(registry):
    """⑤不给方向却带买入计划 = 方向走私，L209 fatal。"""
    report = _run(
        _verdict(plan=GOOD_PLAN, direction="no_call", confidence=0.0,
                 claims=_two_claims(), summary=""),
        registry,
    )
    assert report.status is Status.REFUSED
    assert any(f.rule_id == "L209" for f in report.failures)


def test_bearish_with_long_plan_is_refused(registry):
    """⑥看空却带多头买入计划，矛盾，L209 fatal。"""
    report = _run(
        _verdict(plan=GOOD_PLAN, direction="bearish", claims=_two_claims(), summary="看空"),
        registry,
    )
    assert report.status is Status.REFUSED
    assert any(f.rule_id == "L209" for f in report.failures)


def test_neutral_with_plan_allowed(registry):
    """neutral（震荡）下的条件式买入计划是自洽的，不触发 L209。"""
    report = _run(
        _verdict(plan=GOOD_PLAN, direction="neutral", claims=_two_claims()), registry
    )
    assert not any(f.rule_id == "L209" for f in report.failures)


def test_notation_risk_first_not_false_killed(registry):
    """⑦「风险收益比 2:1」= 风险2:收益1 → RR=0.5，正确声称不该被误杀。"""
    plan = Plan(buy_low=34.0, buy_high=34.0, stop=33.5, target=34.25)  # RR=0.5
    report = _run(_verdict(plan=plan, summary="风险收益比 2:1"), registry)
    assert not any(f.rule_id == "L208" for f in report.failures)


def test_degraded_strips_plan(registry):
    """P0：方向归零的降级产物不能再携带交易计划。"""
    claims = _two_claims()
    # 弄坏第一条 claim 的证据值（literal）→ G2 BLOCK → 该 claim 被裁 → DEGRADED
    claims[0].evidence[0].value = 99.0
    report = _run(_verdict(plan=GOOD_PLAN, claims=claims), registry)
    assert report.status is Status.DEGRADED
    assert report.verdict.plan is None
    assert "## 交易计划" not in render_report(report)


def test_rr_without_plan_warns(registry):
    """L210：自称比例但无 plan → WARN 标注未复算（不阻断，推动结构化）。"""
    report = _run(_verdict(summary="盈亏比约1:3"), registry)
    failure = next(f for f in report.failures if f.rule_id == "L210")
    assert failure.severity.value == "warn"


def test_pointer_mode_plan_gate_works(registry):
    """pointer（1.2，推荐模式）下 plan 闸同样生效，物化副本保留 plan。"""
    v = _verdict(plan=GOOD_PLAN, summary="盈亏比约1:3").model_dump(mode="json")
    v["schema_version"] = "1.2"
    v["evidence_mode"] = "pointer"
    for claim in v["claims"]:
        for ev in claim["evidence"]:
            ev["value"] = None
    report = _run(Verdict.model_validate(v), registry)
    assert report.status is Status.REFUSED
    assert any(f.rule_id == "L208" for f in report.failures)


# ─── v0.16.2 抽取器自审修复回归 ───


def test_general_ratio_caught(registry):
    """①非 1:N 比例「2:5」旧版整体漏检；真值 2.5 vs 5.44 应拦。"""
    report = _run(_verdict(plan=GOOD_PLAN, summary="盈亏比约2:5"), registry)
    assert report.status is Status.REFUSED
    assert any(f.rule_id == "L208" for f in report.failures)


def test_general_ratio_matching_passes(registry):
    """通用 a:b 的正确声称（RR=2.5 ↔ 2:5）不该被拦。"""
    plan = Plan(buy_low=34.0, buy_high=34.0, stop=33.5, target=35.25)  # RR=2.5
    report = _run(_verdict(plan=plan, summary="盈亏比约2:5"), registry)
    assert not any(f.rule_id == "L208" for f in report.failures)


def test_multi_digit_ratio_not_misparsed(registry):
    """②「11:3」旧版误读成 1:3，正确声称反被误杀；「3:11」同理。"""
    low = Plan(buy_low=34.0, buy_high=34.0, stop=32.9, target=34.3)  # RR=3/11
    report = _run(_verdict(plan=low, summary="盈亏比 11:3"), registry)
    assert not any(f.rule_id == "L208" for f in report.failures)
    high = Plan(buy_low=34.0, buy_high=34.0, stop=33.7, target=35.1)  # RR=11/3
    report = _run(_verdict(plan=high, summary="盈亏比 3:11"), registry)
    assert not any(f.rule_id == "L208" for f in report.failures)


def test_zero_ratio_is_refused(registry):
    """③荒谬声称「1:0」「0:1」旧版被跳过；候选 0 偏差 100% 应拦。"""
    for text in ("盈亏比 1:0", "盈亏比 0:1"):
        report = _run(_verdict(plan=GOOD_PLAN, summary=text), registry)
        assert report.status is Status.REFUSED, text
        assert any(f.rule_id == "L208" for f in report.failures), text


def test_cross_sentence_ratio_not_false_killed(registry):
    """④跨句无关比例不该误杀：关键词与比例必须同句。"""
    report = _run(
        _verdict(plan=GOOD_PLAN, summary="盈亏比历史表现良好。当前仓位与基准 1:3"),
        registry,
    )
    assert not any(f.rule_id == "L208" for f in report.failures)


def test_far_ratio_in_same_sentence_caught(registry):
    """⑤同句远距离（>40字符）错误比例，旧固定窗口漏检，按句扫描应拦。"""
    report = _run(
        _verdict(
            plan=GOOD_PLAN,
            summary="盈亏比方面，结合前述所有价位、仓位管理约束、分批建仓节奏以及大盘环境综合测算后约为 1:3",
        ),
        registry,
    )
    assert report.status is Status.REFUSED
    assert any(f.rule_id == "L208" for f in report.failures)


def test_comma_clause_correct_ratio_passes(registry):
    """对照：逗号不断句，「盈亏比方面，约为 1:5.4」仍是同一声称且正确。"""
    report = _run(
        _verdict(plan=GOOD_PLAN, summary="盈亏比方面，按上述价位测算约为 1:5.4"), registry
    )
    assert not any(f.rule_id == "L208" for f in report.failures)
