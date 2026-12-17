"""G8 标的锚定闸的回归测试。

针对本次实测漏出去的那句摘要：一个断言词都没有、一个数字都没有，却整段在评价
caliper 自己，进入 render 的模型判断隔离区。G6（查数字）和 G7（查断言语气）都
拦不住它——它是"根本不在讲这个标的"，需要单独的锚定检查。
"""

from __future__ import annotations

from datetime import date

import pytest

from caliper.gates.base import RuleId
from caliper.pipeline import Status, verify
from caliper.registry import Registry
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


class TestSelfReferential:
    def test_the_actual_meta_summary_is_caught(self, registry, view):
        # 本次 session 真实漏出去的摘要。
        report = verify(
            _verdict(summary="已阻止叙事泄漏，但尚未收口：摘要缺失与长叙事已会告警，断言语气已接上 G7 检查"),
            registry=registry,
            view=view,
        )
        assert RuleId.SELF_REFERENTIAL_SUMMARY in _rules(report)

    def test_caliper_word_is_caught(self, registry, view):
        report = verify(
            _verdict(summary="caliper 校验通过，可以交付"),
            registry=registry,
            view=view,
        )
        assert RuleId.SELF_REFERENTIAL_SUMMARY in _rules(report)

    def test_verdict_word_is_caught(self, registry, view):
        report = verify(
            _verdict(summary="verdict 已生成，收盘 25.98 元高于均线"),
            registry=registry,
            view=view,
        )
        assert RuleId.SELF_REFERENTIAL_SUMMARY in _rules(report)

    def test_normal_financial_summary_not_self_referential(self, registry, view):
        report = verify(
            _verdict(summary="收盘 25.98 元站上 20 日均线 22.828 元，量能未见放大，不给方向"),
            registry=registry,
            view=view,
        )
        assert RuleId.SELF_REFERENTIAL_SUMMARY not in _rules(report)


class TestUnanchored:
    def test_pure_filler_is_caught(self, registry, view):
        report = verify(
            _verdict(summary="整体情况尚在观察之中，后续仍需持续跟踪确认"),
            registry=registry,
            view=view,
        )
        assert RuleId.UNANCHORED_SUMMARY in _rules(report)

    def test_summary_with_claim_field_is_anchored(self, registry, view):
        # 提到 claim 的字段名 close → 锚定成功。
        report = verify(
            _verdict(summary="close 与 ma20 的关系偏多，但资金数据缺失"),
            registry=registry,
            view=view,
        )
        assert RuleId.UNANCHORED_SUMMARY not in _rules(report)

    def test_summary_with_financial_word_is_anchored(self, registry, view):
        # 含金融标的词（均线/量能）→ 至少还在讲市场，不算空话。
        report = verify(
            _verdict(summary="均线结构尚未走坏，但量能不足，暂不给方向"),
            registry=registry,
            view=view,
        )
        assert RuleId.UNANCHORED_SUMMARY not in _rules(report)

    def test_generic_market_word_is_not_an_anchor(self, registry, view):
        # 实测漏网：「个股」两字就能过旧版锚定检查，但这句跟 603738 毫无关系。
        report = verify(
            _verdict(summary="市场情绪偏弱，个股机会有限，暂不给方向"),
            registry=registry,
            view=view,
        )
        assert RuleId.UNANCHORED_SUMMARY in _rules(report)

    def test_the_real_weekend_stub_is_caught(self, registry, view):
        # session-2d330fd1 的真实摘要：通用市场词齐全，但没有一个字讲这只股票。
        report = verify(
            _verdict(
                summary="外围压力延续、传导路径未定，个股方向依据不足，本期不给方向；外围要点与情景分水岭另见研究报告。"
            ),
            registry=registry,
            view=view,
        )
        assert RuleId.UNANCHORED_SUMMARY in _rules(report)

    def test_stock_technical_term_still_anchors(self, registry, view):
        # 均线/量能是个股技术词，仍算锚定（不误伤合法的概括性摘要）。
        report = verify(
            _verdict(summary="均线结构尚未走坏，但量能不足，暂不给方向"),
            registry=registry,
            view=view,
        )
        assert RuleId.UNANCHORED_SUMMARY not in _rules(report)

    def test_claim_number_still_anchors(self, registry, view):
        report = verify(
            _verdict(summary="按 25.98 与 22.828 的对比看，暂不给方向"),
            registry=registry,
            view=view,
        )
        assert RuleId.UNANCHORED_SUMMARY not in _rules(report)

    def test_empty_summary_not_double_fired(self, registry, view):
        # 空摘要由 G1/S006 负责，G8 不重复开火。
        report = verify(_verdict(summary=""), registry=registry, view=view)
        assert RuleId.UNANCHORED_SUMMARY not in _rules(report)


class TestSelfExemption:
    """N304：摘要替自己声明"这段不归门禁管"。"""

    def test_the_real_report_exemption_is_caught(self, registry, view):
        # session-2d330fd1 报告开头的原句。
        report = verify(
            _verdict(summary="本文只梳理外围市场与宏观事件，不含 A 股个股结论，因此不涉及本项目门禁的个股签发流程。"),
            registry=registry,
            view=view,
        )
        assert RuleId.SELF_EXEMPTION in _rules(report)

    def test_see_report_pointer_is_caught(self, registry, view):
        report = verify(
            _verdict(summary="收盘 25.98 元站上均线，细节另见研究报告"),
            registry=registry,
            view=view,
        )
        assert RuleId.SELF_EXEMPTION in _rules(report)

    def test_plain_summary_not_exempting(self, registry, view):
        report = verify(
            _verdict(summary="收盘 25.98 元站上 20 日均线 22.828 元，但资金数据缺失，不给方向"),
            registry=registry,
            view=view,
        )
        assert RuleId.SELF_EXEMPTION not in _rules(report)


class TestGateShape:
    def test_g8_is_warn_not_block(self, registry, view):
        report = verify(
            _verdict(summary="caliper 校验通过"),
            registry=registry,
            view=view,
        )
        assert report.status is Status.PASS
        assert report.blocked == []

    def test_g8_id_is_reported(self, registry, view):
        report = verify(
            _verdict(summary="caliper 校验通过"),
            registry=registry,
            view=view,
        )
        assert "G8" in [result.gate for result in report.results]
