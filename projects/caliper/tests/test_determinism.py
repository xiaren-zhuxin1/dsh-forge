"""v0.11.0 确定性加固的回归测试。

覆盖：C008 引用逐字相等 / N305 chat_note 数字溯源 / F104 累计口径白名单 /
L202 独立性按来源不按日期 / F110 覆盖范围归因 / G5 反证失败显式化。
"""
from __future__ import annotations

from datetime import date

import pytest

from caliper.gates.semantic import SemanticGate
from caliper.llm.client import LLMError
from caliper.pipeline import Status, verify
from caliper.registry import Registry
from caliper.schema import Assertion, Claim, Evidence, Expr, Verdict
from caliper.view import SeriesView

ASOF = date(2026, 12, 2)
DATES = ["2026-11-30", "2026-12-01", "2026-12-02"]
BARS = {
    "close": [10.0, 10.2, 10.6],
    "net_inflow_main": [1.0e8, -0.5e8, 2.0e8],
}


@pytest.fixture(scope="module")
def registry() -> Registry:
    return Registry.load_builtin("cn_equity")


@pytest.fixture
def view() -> SeriesView:
    return SeriesView(DATES, BARS)


def _price_claim() -> Claim:
    return Claim(
        statement="收盘价 10.6 元",
        assertion=Assertion(op="gt", lhs=Expr(fn="last", field="close"), rhs=0.0, unit="CNY"),
        evidence=[Evidence(kind="numeric", source="quote", field="close", asof=ASOF, value=10.6)],
        supports="direction",
        rule_id=None,
    )


def _flow_claim(asof: date = ASOF, value: float = 2.0e8, op: str = "gt") -> Claim:
    return Claim(
        statement="主力资金净流入",
        assertion=Assertion(op=op, lhs=Expr(fn="last", field="net_inflow_main"), rhs=0.0, unit="CNY"),
        evidence=[Evidence(kind="numeric", source="capital_flow", field="net_inflow_main",
                           asof=asof, value=value)],
        supports="direction",
        rule_id=None,
    )


def _verdict(claims: list[Claim], **overrides) -> Verdict:
    payload = dict(
        symbol="sh603738",
        asof=ASOF,
        direction="bullish",
        confidence=0.6,
        horizon="5个交易日",
        claims=claims,
        summary="收盘 10.6 元，主力资金净流入 2 亿元",
        invalidation="若明日主力资金净流出超过 2 亿元则失效",
    )
    payload.update(overrides)
    return Verdict(**payload)


class TestQuoteVerbatim:
    DOC = "公司不存在重大经营风险，生产经营正常。"

    def _text_claim(self, quote: str, span: list[int]) -> Claim:
        return Claim(
            statement="公告称经营正常",
            assertion=Assertion(op="gt", lhs=Expr(fn="last", field="close"), rhs=0.0, unit="CNY"),
            evidence=[Evidence(kind="text", doc_id="d1", span=span, quote=quote)],
            supports="context",
            rule_id=None,
        )

    def test_deleted_negation_blocks_c008(self, registry, view):
        """删一个"不"字：相似度 0.95，旧版放行并印成已校验事实；现在必须 C008 拦截。"""
        quote = "公司存在重大经营风险，生产经营正常"   # 原文是"不存在"
        claim = self._text_claim(quote, [0, len(quote)])
        report = verify(
            _verdict([_price_claim(), _flow_claim(), claim]),
            registry=registry, view=view, docs={"d1": self.DOC},
        )
        assert "C008" in {f.rule_id for f in report.blocked}
        assert report.status is Status.DEGRADED
        # normalize 不得把 span 修到"相似"窗口
        assert report.patches == []

    def test_exact_quote_wrong_span_self_heals(self, registry, view):
        quote = "生产经营正常"
        start = self.DOC.index(quote)
        claim = self._text_claim(quote, [0, len(quote)])   # 坐标错但逐字存在
        report = verify(
            _verdict([_price_claim(), _flow_claim(), claim]),
            registry=registry, view=view, docs={"d1": self.DOC},
        )
        assert report.status is Status.PASS
        assert report.patches
        fixed = report.verdict.claims[2].evidence[0]
        assert fixed.span == [start, start + len(quote)]


class TestChatNote:
    def test_fabricated_number_blocks_and_redacts(self, registry, view):
        report = verify(
            _verdict([_price_claim(), _flow_claim()],
                     chat_note="公司拟 30 亿定增，目标价 25 元。"),
            registry=registry, view=view,
        )
        assert "N305" in {f.rule_id for f in report.blocked}
        assert report.status is Status.DEGRADED
        # 降级产物必须剔除 chat_note，编造数字不能随回答交付
        assert report.verdict.chat_note == ""

    def test_covered_numbers_pass(self, registry, view):
        report = verify(
            _verdict([_price_claim(), _flow_claim()],
                     chat_note="收盘 10.6 元，主力净流入 2 亿元。"),
            registry=registry, view=view,
        )
        assert report.status is Status.PASS
        assert "N305" not in {f.rule_id for f in report.failures}

    def test_action_word_warns_not_blocks(self, registry, view):
        report = verify(
            _verdict([_price_claim(), _flow_claim()], chat_note="建议满仓买入。"),
            registry=registry, view=view,
        )
        assert report.status is Status.PASS
        warns = [f for f in report.failures if f.rule_id == "N301" and f.field == "chat_note"]
        assert warns and warns[0].severity.value == "warn"


class TestCumulativeWhitelist:
    def _issues(self, registry, expr: Expr) -> set[str]:
        assertion = Assertion(op="gt", lhs=expr, rhs=0.0, unit="CNY")
        return {i.rule_id for i in registry.check_assertion(assertion, 5)}

    @pytest.mark.parametrize("fn", ["sum", "mean", "share", "streak", "pct"])
    def test_cross_period_aggregation_blocked(self, registry, fn):
        assert "F104" in self._issues(registry, Expr(fn=fn, field="revenue", window=2))

    def test_last_allowed(self, registry):
        assert "F104" not in self._issues(registry, Expr(fn="last", field="revenue"))

    def test_ratio_mixed_accumulation_blocked(self, registry):
        expr = Expr(fn="ratio", field="revenue", denominator="close")
        assert "F104" in self._issues(registry, expr)
        expr2 = Expr(fn="ratio", field="close", denominator="revenue")
        assert "F104" in self._issues(registry, expr2)

    def test_ratio_same_accumulation_allowed(self, registry):
        expr = Expr(fn="ratio", field="revenue", denominator="net_profit")
        assert "F104" not in self._issues(registry, expr)


class TestIndependenceBySource:
    def test_same_field_different_dates_not_independent(self, registry, view):
        """同一字段不同日期是自相关序列的两个采样，不是两条独立证据。"""
        claims = [
            _flow_claim(asof=date(2026, 12, 1), value=-0.5e8, op="lt"),
            _flow_claim(asof=ASOF, value=2.0e8, op="gt"),
        ]
        report = verify(_verdict(claims), registry=registry, view=view)
        assert "L202" in {f.rule_id for f in report.blocked}


class TestAsOfAttribution:
    def test_out_of_range_not_called_non_trading(self, registry, view):
        claim = _price_claim()
        claim.evidence[0].asof = date(2026, 9, 30)   # 早于日历起点
        report = verify(_verdict([claim, _flow_claim()]), registry=registry, view=view)
        f110 = [f for f in report.failures if f.rule_id == "F110"]
        assert f110
        assert "超出数据日历覆盖范围" in f110[0].hint
        assert "不在交易日历内" not in f110[0].hint

    def test_in_range_gap_still_non_trading(self, registry):
        view = SeriesView(["2026-11-30", "2026-12-02"], {"close": [10.0, 10.6],
                                                        "net_inflow_main": [1.0e8, 2.0e8]})
        claim = _price_claim()
        claim.evidence[0].asof = date(2026, 12, 1)   # 覆盖范围内但不在日历
        report = verify(_verdict([claim, _flow_claim()]), registry=registry, view=view)
        f110 = [f for f in report.failures if f.rule_id == "F110"]
        assert f110
        assert "不在交易日历内" in f110[0].hint


class TestCounterargumentFailure:
    class _Client:
        model_verify = "fake"

        def __init__(self):
            self.n = 0

        def chat_json(self, **kw):
            self.n += 1
            if self.n == 1:
                return {"judgements": [
                    {"index": 0, "label": "supported", "reason": "ok"},
                    {"index": 1, "label": "supported", "reason": "ok"},
                ]}, {}
            raise LLMError("counter call failed")

    def test_failure_is_explicit_warn(self, registry, view):
        report = verify(
            _verdict([_price_claim(), _flow_claim()]),
            registry=registry, view=view,
            extra_gates=[SemanticGate(self._Client())],
        )
        hits = [f for f in report.failures if f.rule_id == "L203"]
        assert hits and hits[0].actual == "调用失败"
        assert hits[0].severity.value == "warn"
        assert report.status is Status.PASS   # 未执行≠有反证，显式警告但不拦截