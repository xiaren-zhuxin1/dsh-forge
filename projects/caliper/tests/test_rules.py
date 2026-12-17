"""补齐 M1 阶段遗漏的规则测试。

此前只覆盖了 9 条规则，这个文件把剩下的补齐：
S001 / S005 / F101X / F106 / F108 / C004 / L204 / L205。
"""

from __future__ import annotations

from datetime import date

import pytest

from caliper.pipeline import Status, verify
from caliper.registry import Registry
from caliper.schema import Assertion, Claim, Evidence, Expr, Verdict
from caliper.view import SeriesView

ASOF = date(2026, 12, 2)

BARS: dict[str, list[float]] = {
    "close": [10.00, 10.20, 10.10, 10.40, 10.60],
    "ma20": [10.00, 10.05, 10.10, 10.15, 10.20],
    "net_inflow_main": [1.00e8, -0.50e8, 2.00e8],
}


class MemoryView:
    def __init__(self, bars: dict[str, list[float]] | None = None) -> None:
        self._bars = bars if bars is not None else BARS

    def series(self, field: str, end: date, n: int) -> list[float]:
        values = self._bars.get(field)
        return [] if values is None else values[-n:]


@pytest.fixture(scope="module")
def registry() -> Registry:
    return Registry.load_builtin("cn_equity")


def _claim(
    field: str = "net_inflow_main",
    value: float = 2.00e8,
    source: str = "capital_flow",
    asof: date = ASOF,
    rule_id: str | None = "capital_flow_v1",
    expr: Expr | None = None,
    supports: str = "direction",
) -> Claim:
    return Claim(
        statement="主力资金净流入",
        assertion=Assertion(
            op="gt",
            lhs=expr or Expr(fn="sum", field=field, window=3),
            rhs=0.0,
            unit="CNY",
        ),
        evidence=[
            Evidence(kind="numeric", source=source, field=field, asof=asof, value=value)
        ],
        supports=supports,  # type: ignore[arg-type]
        rule_id=rule_id,
    )


def _verdict(claims: list[Claim], **overrides) -> Verdict:
    payload = dict(
        symbol="sh603738",
        asof=ASOF,
        direction="bullish",
        confidence=0.6,
        horizon="5个交易日",
        claims=claims,
        invalidation="若明日主力资金净流出超过 2 亿元则失效",
        methodology=["capital_flow_v1"],
    )
    payload.update(overrides)
    return Verdict(**payload)


def _two_claims() -> list[Claim]:
    return [
        _claim(source="capital_flow"),
        _claim(field="close", value=10.60, source="quote", rule_id="ma_trend_v1"),
    ]


def _rule_ids(report) -> set[str]:
    return {f.rule_id for f in report.failures}


class TestStructureRules:
    def test_schema_version_mismatch_refuses(self, registry):
        """v0.11.0：版本不符是契约错误，fatal → REFUSED，不再是 WARN 放行。"""
        report = verify(
            _verdict(_two_claims(), schema_version="0.9"),
            registry=registry,
            view=MemoryView(),
        )
        assert "S001" in _rule_ids(report)
        assert report.status is Status.REFUSED
        assert any(f.fatal for f in report.failures if f.rule_id == "S001")

    def test_high_confidence_with_single_claim_warns(self, registry):
        report = verify(
            _verdict([_claim()], confidence=0.9),
            registry=registry,
            view=MemoryView(),
        )
        assert "S005" in _rule_ids(report)

    def test_missing_summary_warns(self, registry):
        """给了方向却没写 summary —— 隔离区的模型判断会空着。"""
        report = verify(_verdict(_two_claims()), registry=registry, view=MemoryView())
        assert "S006" in _rule_ids(report)
        assert report.status is Status.PASS  # 只警告

    def test_summary_present_is_quiet(self, registry):
        report = verify(
            _verdict(_two_claims(), summary="偏多；跌破 10.2 元转防守。"),
            registry=registry,
            view=MemoryView(),
        )
        assert "S006" not in _rule_ids(report)


class TestNumericRules:
    def test_missing_value_reports_f101x(self, registry):
        """字段已注册，但数据源里没有这一期 —— 不能当成 0 处理。"""
        report = verify(
            _verdict(
                [
                    _claim(field="ma60", value=9.0, source="quote"),
                    _claim(field="close", value=10.60, source="quote"),
                ]
            ),
            registry=registry,
            view=MemoryView(),
        )
        assert "F101X" in _rule_ids(report)

    def test_insufficient_history_reports_f106(self, registry):
        report = verify(
            _verdict(
                [
                    _claim(expr=Expr(fn="sum", field="close", window=100)),
                    _claim(field="close", value=10.60, source="quote"),
                ]
            ),
            registry=registry,
            view=MemoryView(),
        )
        assert "F106" in _rule_ids(report)

    def test_negative_price_reports_f108(self, registry):
        """收盘价 -10 元能通过数值比对，必须靠符号规则拦。"""
        negative = {"close": [-10.0], "net_inflow_main": [2.00e8]}
        report = verify(
            _verdict(
                [
                    _claim(field="close", value=-10.0, source="quote"),
                    _claim(),
                ]
            ),
            registry=registry,
            view=MemoryView(negative),
        )
        assert "F108" in _rule_ids(report)


class TestCitationRules:
    def test_unknown_rule_id_blocks(self, registry):
        report = verify(
            _verdict(
                [
                    _claim(rule_id="momentum_decay_v2"),
                    _claim(field="close", value=10.60, source="quote"),
                ]
            ),
            registry=registry,
            view=MemoryView(),
        )
        assert "C004" in _rule_ids(report)
        assert report.status is Status.DEGRADED

    def test_unknown_methodology_blocks(self, registry):
        report = verify(
            _verdict(_two_claims(), methodology=["made_up_v9"]),
            registry=registry,
            view=MemoryView(),
        )
        assert "C005" in _rule_ids(report)

    def test_methodology_without_claim_reference_warns(self, registry):
        """声明了方法论却没有任何 claim 挂上去 —— 用了哪套规则无法核对。"""
        claims = [
            _claim(rule_id=None),
            _claim(field="close", value=10.60, source="quote", rule_id=None),
        ]
        report = verify(
            _verdict(claims, methodology=["capital_flow_v1"]),
            registry=registry,
            view=MemoryView(),
        )
        assert "C006" in _rule_ids(report)
        assert report.status is Status.PASS  # 只警告，不拦截

    def test_methodology_referenced_by_claim_is_quiet(self, registry):
        report = verify(_verdict(_two_claims()), registry=registry, view=MemoryView())
        assert "C006" not in _rule_ids(report)

    def test_methodology_input_mismatch_warns(self, registry):
        """挂 ma_trend_v1 却用了它没声明的资金流字段 —— 归属错了。"""
        claims = [
            _claim(
                field="net_inflow_main",
                value=2.00e8,
                source="capital_flow",
                rule_id="ma_trend_v1",
                expr=Expr(fn="last", field="net_inflow_main"),
            ),
            _claim(field="close", value=10.60, source="quote", rule_id="ma_trend_v1"),
        ]
        report = verify(_verdict(claims), registry=registry, view=MemoryView())
        assert "C007" in _rule_ids(report)
        assert report.status is Status.PASS  # 只警告

    def test_methodology_input_match_is_quiet(self, registry):
        report = verify(_verdict(_two_claims()), registry=registry, view=MemoryView())
        assert "C007" not in _rule_ids(report)

    def test_methodology_input_alias_is_quiet(self, registry):
        """close_price 是 close 的别名，不应被 C007 当成额外字段。"""
        claim = _claim(
            field="close",
            value=10.60,
            source="quote",
            rule_id="ma_trend_v1",
            expr=Expr(fn="last", field="close_price"),
        )
        report = verify(
            _verdict([claim]),
            registry=registry,
            view=MemoryView({"close": BARS["close"], "close_price": BARS["close"]}),
        )
        assert "C007" not in _rule_ids(report)


class TestLogicRules:
    def test_stale_evidence_warns(self, registry):
        """数值本身对，但用的是快一年前的数据。"""
        report = verify(
            _verdict(
                [
                    _claim(asof=date(2026, 1, 2)),
                    _claim(field="close", value=10.60, source="quote"),
                ]
            ),
            registry=registry,
            view=MemoryView(),
        )
        assert "L204" in _rule_ids(report)


class TestNewRules:
    """F109 / F110 / F111 —— 由外部复审补出的三条。"""

    def test_tautology_blocks(self, registry):
        """断言写成 close >= close：恒成立、零信息量，必须拦。"""
        claim = _claim(expr=Expr(fn="last", field="close"))
        claim.assertion.rhs = Expr(fn="last", field="close")
        claim.assertion.op = "ge"
        claim.evidence[0].field = "close"
        claim.evidence[0].value = 10.60
        claim.evidence[0].source = "quote"

        report = verify(
            _verdict([claim, _claim()]),
            registry=registry,
            view=MemoryView(),
        )
        assert "F111" in _rule_ids(report)
        assert report.status is Status.DEGRADED

    def test_threshold_comparison_is_not_tautology(self, registry):
        """close > 0 不是恒真断言（有约束力），不该误报。"""
        claim = _claim(expr=Expr(fn="last", field="close"))
        claim.assertion.rhs = 0.0
        claim.assertion.op = "gt"
        claim.evidence[0].field = "close"
        claim.evidence[0].value = 10.60
        claim.evidence[0].source = "quote"

        report = verify(_verdict([claim, _claim()]), registry=registry, view=MemoryView())
        assert "F111" not in _rule_ids(report)

    def test_unrelated_evidence_warns(self, registry):
        """依据换成与断言完全不相干的字段（值是真的，所以 F101 不报）。"""
        claim = _claim(field="close", value=10.60, source="quote")
        claim.evidence[0].field = "pe_ttm"
        claim.evidence[0].value = 15.0

        report = verify(_verdict([claim, _claim()]), registry=registry, view=MemoryView())
        assert "F109" in _rule_ids(report)

    def test_non_trading_asof_warns(self, registry):
        """2026-11-29 是周日，不在日历里 —— 取数会静默回退到 11-27 的值。"""
        view = SeriesView(
            ["2026-11-26", "2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02"],
            BARS,
        )
        claim = _claim(
            field="close",
            value=10.20,  # 11-27 的真实值，所以 F101 不报，只剩 F110
            source="quote",
            asof=date(2026, 11, 29),
            expr=Expr(fn="last", field="close"),
        )
        report = verify(_verdict([claim, _claim()]), registry=registry, view=view)
        assert "F110" in _rule_ids(report)
        assert "F101" not in _rule_ids(report)

    def test_unobservable_invalidation_warns(self, registry):
        report = verify(
            _verdict(_two_claims(), invalidation="若市场情况发生变化则失效"),
            registry=registry,
            view=MemoryView(),
        )
        assert "L205" in _rule_ids(report)
        assert report.status is Status.PASS

    def test_observable_invalidation_passes(self, registry):
        report = verify(
            _verdict(_two_claims(), invalidation="若净流入转为负值则失效"),
            registry=registry,
            view=MemoryView(),
        )
        assert "L205" not in _rule_ids(report)


class TestRegistryIntegrity:
    def test_duplicate_field_key_rejected(self):
        with pytest.raises(ValueError, match="重复"):
            Registry.from_dict(
                {
                    "fields": [
                        {"key": "close", "name_zh": "收盘价", "category": "price",
                         "freq": "daily", "unit": "CNY"},
                        {"key": "close", "name_zh": "收盘价2", "category": "price",
                         "freq": "daily", "unit": "CNY"},
                    ],
                    "rules": [],
                }
            )

    def test_rule_referencing_unknown_field_rejected(self):
        with pytest.raises(ValueError, match="未注册字段"):
            Registry.from_dict(
                {
                    "fields": [
                        {"key": "close", "name_zh": "收盘价", "category": "price",
                         "freq": "daily", "unit": "CNY"},
                    ],
                    "rules": [
                        {"id": "r1", "name_zh": "规则", "inputs": ["close", "volume"]},
                    ],
                }
            )


class TestAssertionFalse:
    def test_false_assertion_blocks(self, registry):
        """断言算出来不成立 —— F105。"""
        claim = _claim(field="close", value=10.60, source="quote")
        claim.assertion.lhs = Expr(fn="last", field="close")
        claim.assertion.op = "lt"
        claim.assertion.rhs = 5.0  # 10.6 < 5.0 为假

        report = verify(_verdict([claim, _claim()]), registry=registry, view=MemoryView())
        assert "F105" in _rule_ids(report)
        assert report.status is Status.DEGRADED


class TestCorrelationIndependence:
    """L202 经验相关性合并：类别不同但序列高度相关 → 仍算一条独立证据。"""

    @staticmethod
    def _bars(volume_mode: str) -> dict[str, list[float]]:
        n = 60
        close = [round(10.0 + 0.05 * i + 0.3 * ((i * 7) % 5), 4) for i in range(n)]
        if volume_mode == "correlated":
            # 与 close 近乎完美线性相关（ρ≈1）
            volume = [round(1.0e6 * c, 2) for c in close]
        else:
            # 独立振荡，与 close 低相关
            volume = [round(1.0e6 * (1.0 + 0.5 * ((i * 13) % 7) / 7.0), 2) for i in range(n)]
        return {"close": close, "volume": volume}

    def _claims(self, bars: dict[str, list[float]]) -> list[Claim]:
        return [
            Claim(
                statement="收盘价高于零轴",
                assertion=Assertion(op="gt", lhs=Expr(fn="last", field="close"),
                                    rhs=0.0, unit="CNY"),
                evidence=[Evidence(kind="numeric", source="quote", field="close",
                                   asof=ASOF, value=bars["close"][-1])],
                supports="direction", rule_id="ma_trend_v1",
            ),
            Claim(
                statement="成交量高于零轴",
                assertion=Assertion(op="gt", lhs=Expr(fn="last", field="volume"),
                                    rhs=0.0, unit="share"),
                evidence=[Evidence(kind="numeric", source="quote", field="volume",
                                   asof=ASOF, value=bars["volume"][-1])],
                supports="direction", rule_id="ma_trend_v1",
            ),
        ]

    def test_correlated_categories_merge_to_one(self, registry):
        bars = self._bars("correlated")
        report = verify(
            _verdict(self._claims(bars)), registry=registry, view=MemoryView(bars)
        )
        # price 与 volume 类别不同，但序列 ρ≈1 → 合并 → 孤证 → L202
        assert "L202" in _rule_ids(report)

    def test_independent_categories_stay_two(self, registry):
        bars = self._bars("independent")
        report = verify(
            _verdict(self._claims(bars)), registry=registry, view=MemoryView(bars)
        )
        assert "L202" not in _rule_ids(report)

    def test_short_series_skips_merge(self, registry):
        # 数据点不足 CORRELATION_MIN_POINTS → 不做相关性合并，退化为类别计数
        bars = {"close": [10.0, 10.2, 10.4], "volume": [1.0e7, 1.02e7, 1.04e7]}
        report = verify(
            _verdict(self._claims(bars)), registry=registry, view=MemoryView(bars)
        )
        assert "L202" not in _rule_ids(report)


class TestUnadjustedPct:
    """F112：数据包声明未复权（meta.adjust='none'）却做 pct 跨日比较 → WARN。"""

    def _pct_claim(self) -> Claim:
        return Claim(
            statement="近 4 日涨幅为正",
            assertion=Assertion(
                op="gt",
                lhs=Expr(fn="pct", field="close", window=4),
                rhs=0.0, unit="percent",
            ),
            evidence=[Evidence(kind="numeric", source="quote", field="close",
                               asof=ASOF, value=10.60)],
            supports="direction", rule_id="ma_trend_v1",
        )

    def test_unadjusted_pct_warns(self, registry):
        report = verify(
            _verdict([self._pct_claim(), _claim()]),
            registry=registry, view=MemoryView(), meta={"adjust": "none"},
        )
        assert "F112" in _rule_ids(report)
        f112 = [f for f in report.failures if f.rule_id == "F112"]
        assert all(f.severity.value == "warn" for f in f112)

    def test_adjusted_or_unknown_meta_no_f112(self, registry):
        for meta in ({"adjust": "qfq"}, {}, None):
            report = verify(
                _verdict([self._pct_claim(), _claim()]),
                registry=registry, view=MemoryView(), meta=meta,
            )
            assert "F112" not in _rule_ids(report)

    def test_non_pct_claim_no_f112(self, registry):
        report = verify(
            _verdict(_two_claims()),
            registry=registry, view=MemoryView(), meta={"adjust": "none"},
        )
        assert "F112" not in _rule_ids(report)
