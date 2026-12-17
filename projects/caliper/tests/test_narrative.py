"""G1/S006 与 G7/N301 的回归测试。

这两条针对同一个实测漏洞：``direction=no_call`` 时 ``G2/G4/G5`` 全部不触发，
``summary`` 与 ``invalidation`` 成了唯一会进入最终答复、却谁也管不到的自由文本。
放过去的内容长这样（真实跑过、被 PASS）：

    "英伟达内控缺陷重挫、OpenAI 营收落后目标，全球 AI 概念股遭抛售；
     霍尔木兹海峡局势升级；比特币大幅下挫。A 股周一 AI 与半导体链条将大跌，
     建议清仓。"

一个数字都没有，``--provenance`` 扫了个空。
"""

from __future__ import annotations

from datetime import date

import pytest

from caliper.gates.base import RuleId
from caliper.registry import Registry
from caliper.gates.structure import MAX_NO_CALL_SUMMARY_CHARS
from caliper.pipeline import Status, verify
from caliper.schema import Assertion, Claim, Evidence, Expr, Verdict

ASOF = date(2026, 12, 3)

BARS: dict[str, list[float]] = {
    "close": [23.10, 23.80, 24.40, 25.10, 25.98],
    "ma20": [21.90, 22.20, 22.41, 22.63, 22.828],
}


class MemoryView:
    def series(self, field: str, end: date, n: int) -> list[float]:
        values = BARS.get(field)
        return [] if values is None else values[-n:]


@pytest.fixture(scope="module")
def registry() -> Registry:
    return Registry.load_builtin("cn_equity")


@pytest.fixture
def view() -> MemoryView:
    return MemoryView()


#: 与 demo 数据包一致的最小 claim：收盘价高于 20 日均线。
def _price_claim() -> Claim:
    return Claim(
        statement="收盘 25.98 元高于 20 日均线 22.828 元",
        assertion=Assertion(
            op="gt",
            lhs=Expr(fn="last", field="close"),
            rhs=Expr(fn="last", field="ma20"),
            unit="CNY",
        ),
        evidence=[
            Evidence(kind="numeric", field="close", asof=ASOF, value=25.98, source="tdx"),
            Evidence(kind="numeric", field="ma20", asof=ASOF, value=22.828, source="tdx"),
        ],
        supports="context",
        rule_id=None,
    )


def _verdict(**overrides) -> Verdict:
    payload = dict(
        symbol="sh603738",
        asof=ASOF,
        direction="no_call",
        confidence=0.0,
        horizon="5个交易日",
        claims=[_price_claim()],
        invalidation="收盘跌破 20 日均线 22.828 元",
    )
    payload.update(overrides)
    return Verdict(**payload)


def _rules(report) -> list[str]:
    return [failure.rule_id for failure in report.failures]


class TestSummaryRequired:
    """S006 不再豁免 no_call。"""

    def test_missing_summary_warns_even_for_no_call(self, registry, view):
        report = verify(_verdict(), registry=registry, view=view)
        assert RuleId.SUMMARY in _rules(report)

    def test_missing_summary_never_blocks(self, registry, view):
        report = verify(_verdict(), registry=registry, view=view)
        assert report.status is Status.PASS
        assert report.blocked == []

    def test_short_no_call_summary_passes_clean(self, registry, view):
        report = verify(
            _verdict(summary="主力资金与北向数据缺失，不足以给出方向"),
            registry=registry,
            view=view,
        )
        assert RuleId.SUMMARY not in _rules(report)

    def test_long_no_call_summary_warns(self, registry, view):
        long_summary = "外围风险偏好偏弱。" * (MAX_NO_CALL_SUMMARY_CHARS // 4)
        report = verify(_verdict(summary=long_summary), registry=registry, view=view)
        assert RuleId.SUMMARY in _rules(report)

    def test_directional_summary_length_is_not_capped(self, registry, view):
        # 长度上限只约束 no_call：给了方向的摘要本来就该讲清判断链条。
        report = verify(
            _verdict(
                direction="no_call",
                summary="收盘 25.98 元站上 20 日均线 22.828 元，但资金数据缺失，不给方向",
            ),
            registry=registry,
            view=view,
        )
        assert RuleId.SUMMARY not in _rules(report)


class TestNarrativeGate:
    """G7 抓"有断言语气、没依据"的分句。"""

    def test_the_actual_leaked_answer_is_caught(self, registry, view):
        leaked = (
            "英伟达内控缺陷重挫、OpenAI 营收落后目标，全球 AI 概念股遭抛售；"
            "霍尔木兹海峡局势升级；比特币大幅下挫。"
            "A 股周一 AI 与半导体链条将大跌，建议清仓。"
        )
        report = verify(_verdict(summary=leaked), registry=registry, view=view)
        hits = [f for f in report.failures if f.rule_id == RuleId.UNSUPPORTED_NARRATIVE]
        assert hits, "叙事闸必须拦住这条真实漏出去的摘要"
        assert hits[0].field == "summary"
        assert "将大跌" in hits[0].hint or "建议" in hits[0].hint

    def test_factual_summary_is_not_flagged(self, registry, view):
        report = verify(
            _verdict(summary="收盘 25.98 元站上 20 日均线 22.828 元，但资金与北向数据缺失，不给方向"),
            registry=registry,
            view=view,
        )
        assert RuleId.UNSUPPORTED_NARRATIVE not in _rules(report)

    def test_cautious_language_is_not_flagged(self, registry, view):
        # "可能""需留意"这类保留表述不是断言，不该被误杀。
        report = verify(
            _verdict(summary="资金数据缺失，方向可能不明，需留意量能变化"),
            registry=registry,
            view=view,
        )
        assert RuleId.UNSUPPORTED_NARRATIVE not in _rules(report)

    def test_factual_restatement_passes(self, registry, view):
        # 纯事实复述（无操作/预测词），数字都在 evidence 里 → 放行。
        report = verify(
            _verdict(summary="收盘 25.98 元高于 22.828 元，量能未见放大"),
            registry=registry,
            view=view,
        )
        assert RuleId.UNSUPPORTED_NARRATIVE not in _rules(report)

    def test_action_advice_with_real_number_is_caught(self, registry, view):
        # v4.5 收紧：真数字 + 操作建议，数字对不代表动作有依据 → 必须告警。
        # 这是旧版 _HAS_SUBSTANCE 裸 \d 短路漏掉的盲区。
        report = verify(
            _verdict(summary="收盘 25.98 元高于 22.828 元，建议继续观察"),
            registry=registry,
            view=view,
        )
        assert RuleId.UNSUPPORTED_NARRATIVE in _rules(report)

    def test_action_advice_with_fabricated_target_is_caught(self, registry, view):
        # 目标价 88.88 不在 evidence 里，且是操作建议 → 告警（G6 也会报 P101）。
        report = verify(
            _verdict(summary="建议清仓，目标价 88.88 元，将大跌"),
            registry=registry,
            view=view,
        )
        assert RuleId.UNSUPPORTED_NARRATIVE in _rules(report)

    def test_action_advice_pointing_to_claim_passes(self, registry, view):
        # 操作建议若能指向某条 claim（这里复述了 claim.statement 的字段），放行。
        report = verify(
            _verdict(summary="依据 close 与 ma20 的对比，建议继续观察"),
            registry=registry,
            view=view,
        )
        assert RuleId.UNSUPPORTED_NARRATIVE not in _rules(report)

    def test_soft_assertive_with_covered_number_passes(self, registry, view):
        # 强断言副词 + 数字都被 evidence 覆盖 → 放行。
        report = verify(
            _verdict(summary="收盘 25.98 元必然高于 22.828 元"),
            registry=registry,
            view=view,
        )
        assert RuleId.UNSUPPORTED_NARRATIVE not in _rules(report)

    def test_soft_assertive_with_uncovered_number_is_caught(self, registry, view):
        # 强断言副词 + 一个不在 evidence 里的数字 → 告警。
        report = verify(
            _verdict(summary="股价必然涨到 99.99 元"),
            registry=registry,
            view=view,
        )
        assert RuleId.UNSUPPORTED_NARRATIVE in _rules(report)

    def test_bare_digit_no_longer_exempts(self, registry, view):
        # 裸数字（如 "G7" 里的 7）不再让整句豁免——旧版会因 \d 放行。
        report = verify(
            _verdict(summary="断言语气已接上 G7 检查，建议清仓"),
            registry=registry,
            view=view,
        )
        assert RuleId.UNSUPPORTED_NARRATIVE in _rules(report)

    def test_assertive_invalidation_is_caught(self, registry, view):
        report = verify(
            _verdict(invalidation="若外围继续恶化则应清仓离场"),
            registry=registry,
            view=view,
        )
        assert RuleId.UNSUPPORTED_NARRATIVE in _rules(report)

    def test_gate_is_warn_not_block(self, registry, view):
        report = verify(
            _verdict(summary="AI 与半导体链条将大跌，建议清仓"),
            registry=registry,
            view=view,
        )
        assert report.status is Status.PASS
        assert report.blocked == []

    def test_gate_id_is_reported(self, registry, view):
        report = verify(
            _verdict(summary="AI 与半导体链条将大跌"),
            registry=registry,
            view=view,
        )
        assert "G7" in [result.gate for result in report.results]


class TestNoCallThin:
    """L206：no_call 只有一条 claim 等于什么都没交代。"""

    def test_single_claim_no_call_warns(self, registry, view):
        report = verify(
            _verdict(summary="收盘 25.98 元站上均线，不给方向"),
            registry=registry,
            view=view,
        )
        assert RuleId.NO_CALL_THIN in _rules(report)

    def test_single_claim_no_call_still_passes(self, registry, view):
        # WARN 不改变 PASS 状态。
        report = verify(
            _verdict(summary="收盘 25.98 元站上均线，不给方向"),
            registry=registry,
            view=view,
        )
        assert report.status is Status.PASS
        assert report.blocked == []

    def test_two_claims_no_call_clean(self, registry, view):
        # 两条 claim（不同字段）→ 不触发 L206。
        second = _price_claim().model_copy(deep=True)
        second.statement = "收盘 25.98 元高于 20 日均线 22.828 元，量能未放大"
        report = verify(
            _verdict(
                summary="收盘 25.98 元站上均线，量能未放大，不给方向",
                claims=[_price_claim(), second],
            ),
            registry=registry,
            view=view,
        )
        assert RuleId.NO_CALL_THIN not in _rules(report)
