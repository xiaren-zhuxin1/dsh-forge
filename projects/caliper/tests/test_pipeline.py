"""编排测试：状态机、短路、shadow 模式、引用自愈。"""

from __future__ import annotations

from datetime import date

import pytest

from caliper.pipeline import Status, verify
from caliper.registry import Registry
from caliper.schema import Assertion, Claim, Evidence, Expr, Verdict

ASOF = date(2026, 12, 2)

BARS: dict[str, list[float]] = {
    "close": [10.00, 10.20, 10.10, 10.40, 10.60],
    "ma20": [10.00, 10.05, 10.10, 10.15, 10.20],
    "net_inflow_main": [1.00e8, -0.50e8, 2.00e8],
}

DOC_ID = "ann_20261201"
DOC_TEXT = "公司于2026年12月1日发布公告，拟以自有资金回购不超过2亿元，回购价格不超过15元/股。"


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


def _flow_claim(value: float = 2.00e8) -> Claim:
    return Claim(
        statement="主力资金近 3 日合计净流入",
        assertion=Assertion(
            op="gt",
            lhs=Expr(fn="sum", field="net_inflow_main", window=3),
            rhs=0.0,
            unit="CNY",
        ),
        evidence=[
            Evidence(
                kind="numeric",
                source="capital_flow",
                field="net_inflow_main",
                asof=ASOF,
                value=value,
            )
        ],
        supports="direction",
        rule_id="capital_flow_v1",
    )


def _price_claim(value: float = 10.60) -> Claim:
    return Claim(
        statement="收盘价站上 20 日均线",
        assertion=Assertion(
            op="gt",
            lhs=Expr(fn="last", field="close"),
            rhs=Expr(fn="last", field="ma20"),
            unit="CNY",
        ),
        evidence=[
            Evidence(
                kind="numeric",
                source="quote",
                field="close",
                asof=ASOF,
                value=value,
            )
        ],
        supports="direction",
        rule_id="ma_trend_v1",
    )


def _verdict(claims: list[Claim] | None = None, **overrides) -> Verdict:
    payload = dict(
        symbol="sh603738",
        asof=ASOF,
        direction="bullish",
        confidence=0.6,
        horizon="5个交易日",
        claims=claims if claims is not None else [_flow_claim(), _price_claim()],
        summary="主力资金净流入转正、收盘站上均线，5 个交易日内看多",
        invalidation="若明日主力资金净流出超过 2 亿元，本判断失效",
        methodology=["capital_flow_v1"],
    )
    payload.update(overrides)
    return Verdict(**payload)


class TestPass:
    def test_clean_verdict_passes(self, registry, view):
        report = verify(_verdict(), registry=registry, view=view)
        assert report.status is Status.PASS
        assert report.blocked == []
        assert len(report.results) == 7

    def test_all_gates_ran(self, registry, view):
        report = verify(_verdict(), registry=registry, view=view)
        assert [r.gate for r in report.results] == ["G9", "G1", "G2", "G3", "G4", "G7", "G8"]


class TestDegrade:
    def test_fabricated_value_degrades(self, registry, view):
        report = verify(
            _verdict(claims=[_flow_claim(value=9.99e8), _price_claim()]),
            registry=registry,
            view=view,
        )
        assert report.status is Status.DEGRADED
        assert report.verdict.direction == "no_call"
        assert report.verdict.confidence == 0.0
        assert report.verdict.summary == ""      # 降级产物不能保留看多叙事
        # 通过的那条 claim 应保留
        assert len(report.verdict.claims) == 1

    def test_degraded_report_names_the_rule(self, registry, view):
        report = verify(
            _verdict(claims=[_flow_claim(value=9.99e8), _price_claim()]),
            registry=registry,
            view=view,
        )
        assert "F101" in {f.rule_id for f in report.blocked}

    def test_keeps_running_gates_after_block(self, registry, view):
        """G2 拦下后仍要跑完 G3/G4/G7/G8：否则幸存 claim 没被引用/逻辑闸检查。"""
        report = verify(
            _verdict(claims=[_flow_claim(value=9.99e8), _price_claim()]),
            registry=registry,
            view=view,
        )
        assert [r.gate for r in report.results] == ["G9", "G1", "G2", "G3", "G4", "G7", "G8"]


class TestRefuse:
    def test_all_claims_failed_refuses(self, registry, view):
        report = verify(
            _verdict(claims=[_flow_claim(value=9.99e8)]),
            registry=registry,
            view=view,
        )
        assert report.status is Status.REFUSED

    def test_global_failure_refuses(self, registry, view):
        # horizon 解析不出来 → G1 报 S002，claim_idx 为 None → 全局失败
        report = verify(_verdict(horizon="看情况"), registry=registry, view=view)
        assert report.status is Status.REFUSED
        assert "S002" in {f.rule_id for f in report.blocked}


class TestShadow:
    def test_shadow_does_not_block(self, registry, view):
        report = verify(
            _verdict(claims=[_flow_claim(value=9.99e8), _price_claim()]),
            registry=registry,
            view=view,
            shadow=True,
        )
        assert report.status is Status.PASS
        assert report.blocked == []
        # 但仍然留下了记录
        assert "F101" in {f.rule_id for f in report.failures}

    def test_shadow_runs_all_gates(self, registry, view):
        report = verify(
            _verdict(claims=[_flow_claim(value=9.99e8)]),
            registry=registry,
            view=view,
            shadow=True,
        )
        assert len(report.results) == 7


class TestCitation:
    def _text_claim(self, span: list[int], quote: str) -> Claim:
        return Claim(
            statement="公司公告拟回购不超过 2 亿元",
            assertion=Assertion(
                op="gt",
                lhs=Expr(fn="last", field="close"),
                rhs=0.0,
                unit="CNY",
            ),
            evidence=[Evidence(kind="text", doc_id=DOC_ID, span=span, quote=quote)],
            supports="confidence",
            rule_id=None,
        )

    def test_exact_span_passes(self, registry, view):
        quote = "拟以自有资金回购不超过2亿元"
        start = DOC_TEXT.index(quote)
        claim = self._text_claim([start, start + len(quote)], quote)
        report = verify(
            _verdict(claims=[_flow_claim(), _price_claim(), claim]),
            registry=registry,
            view=view,
            docs={DOC_ID: DOC_TEXT},
        )
        assert report.status is Status.PASS

    def test_off_span_is_self_healed(self, registry, view):
        """坐标错了但内容确实在文档里 —— 自动修正到正确位置，不报错。"""
        quote = "拟以自有资金回购不超过2亿元"
        start = DOC_TEXT.index(quote)
        claim = self._text_claim([start + 2, start + 2 + len(quote)], quote)
        report = verify(
            _verdict(claims=[_flow_claim(), _price_claim(), claim]),
            registry=registry,
            view=view,
            docs={DOC_ID: DOC_TEXT},
        )
        assert report.status is Status.PASS
        # 不再是"给个警告让人去改"，而是直接修好
        assert report.patches, "应当记录了坐标自愈"
        assert [f for f in report.failures if f.rule_id == "C003"] == []
        fixed = report.verdict.claims[2].evidence[0]
        assert fixed.span is not None
        assert DOC_TEXT[fixed.span[0] : fixed.span[1]] == quote

    def test_normalize_can_be_disabled(self, registry, view):
        """关掉 normalize 时回到旧行为：修正建议以 WARN 形式给出。"""
        quote = "拟以自有资金回购不超过2亿元"
        start = DOC_TEXT.index(quote)
        claim = self._text_claim([start + 2, start + 2 + len(quote)], quote)
        report = verify(
            _verdict(claims=[_flow_claim(), _price_claim(), claim]),
            registry=registry,
            view=view,
            docs={DOC_ID: DOC_TEXT},
            normalize=False,
        )
        assert report.patches == []
        warns = [f for f in report.failures if f.rule_id == "C003"]
        assert warns and all(f.severity.value == "warn" for f in warns)

    def test_fabricated_quote_blocks(self, registry, view):
        fake = "公司拟以自有资金回购不超过五十亿元并注销全部股份"
        claim = self._text_claim([0, len(fake)], fake)
        report = verify(
            _verdict(claims=[_flow_claim(), _price_claim(), claim]),
            registry=registry,
            view=view,
            docs={DOC_ID: DOC_TEXT},
        )
        assert report.status is Status.DEGRADED
        assert "C003" in {f.rule_id for f in report.blocked}

    def test_missing_doc_blocks(self, registry, view):
        claim = self._text_claim([0, 4], "公司公告")
        report = verify(
            _verdict(claims=[_flow_claim(), _price_claim(), claim]),
            registry=registry,
            view=view,
            docs={},
        )
        assert "C002" in {f.rule_id for f in report.blocked}

    def test_unknown_methodology_blocks(self, registry, view):
        report = verify(
            _verdict(methodology=["momentum_decay_v2"]),
            registry=registry,
            view=view,
        )
        assert "C005" in {f.rule_id for f in report.blocked}


class TestIndependence:
    def test_single_source_same_day_blocks(self, registry, view):
        """两条 claim 但同类别同日 —— 独立性是假的。"""
        twin = _flow_claim()
        report = verify(
            _verdict(claims=[_flow_claim(), twin]),
            registry=registry,
            view=view,
        )
        assert report.status is Status.DEGRADED
        assert "L202" in {f.rule_id for f in report.blocked}

    def test_different_source_label_is_not_independence(self, registry, view):
        """同一字段同一天，只把 source 标签改成另一个名字，仍然算一条。"""
        twin = _flow_claim()
        twin.evidence[0].source = "another_source"
        report = verify(
            _verdict(claims=[_flow_claim(), twin]),
            registry=registry,
            view=view,
        )
        assert report.status is Status.DEGRADED
        assert "L202" in {f.rule_id for f in report.blocked}


class TestHardening:
    def test_no_view_is_refused(self, registry):
        """没有数据视图必须 REFUSED，不能降级成 WARN 后静默 PASS。"""
        report = verify(_verdict(), registry=registry, view=None)
        assert report.status is Status.REFUSED
        assert any(
            f.rule_id == "F106" and f.fatal for f in report.blocked
        ), report.summary()

    def test_unregistered_evidence_field_blocks(self, registry, view):
        """数据包里刚好有同名字段，也不能让未注册依据通过。"""
        claim = _flow_claim()
        claim.evidence[0].field = "made_up_field"
        claim.evidence[0].value = 1.23
        claim.evidence[0].source = "made_up_source"
        report = verify(
            _verdict(claims=[claim, _price_claim()]),
            registry=registry,
            view=view,
        )
        assert report.status is not Status.PASS
        assert "F107" in {f.rule_id for f in report.blocked}, report.summary()


class TestEmptyChain:
    def test_empty_gate_chain_is_rejected(self, registry, view):
        """显式传空链不是「宽松模式」，是「没有门禁」——必须报错而不是静默 PASS。"""
        with pytest.raises(ValueError, match="闸门链为空"):
            verify(_verdict(), registry=registry, view=view, gates=[])


class TestNoShortCircuitLeak:
    def test_fabricated_citation_cannot_hide_behind_earlier_block(self, registry, view):
        """claim0 被 G2 拦下时，claim1 的引用仍必须过 G3；否则会漏进「已校验事实」。"""
        ghost = Claim(
            statement="引用一份根本不存在的研报",
            assertion=Assertion(op="gt", lhs=Expr(fn="last", field="close"), rhs=0.0, unit="CNY"),
            evidence=[Evidence(kind="text", doc_id="ghost_report", span=[0, 2], quote="利好")],
            supports="direction",
        )
        report = verify(
            _verdict(claims=[_flow_claim(value=9.99e8), ghost]),
            registry=registry,
            view=view,
            docs={},
        )
        assert report.status is Status.REFUSED
        assert "C002" in {f.rule_id for f in report.blocked}
        # 没通过的 claim 不能出现在已校验事实里（失败项里出现文档名是正常的）
        from caliper.render import render_report
        rendered = render_report(report)
        assert "已校验事实" not in rendered
        assert "引用一份根本不存在的研报" not in rendered


class TestSymbolBinding:
    def test_symbol_mismatch_refuses(self, registry, view):
        report = verify(
            _verdict(symbol="sz000001"),
            registry=registry,
            view=view,
            meta={"symbol": "sh603738"},
        )
        assert report.status is Status.REFUSED
        assert "S007" in {f.rule_id for f in report.blocked}

    def test_symbol_match_with_prefix_passes(self, registry, view):
        report = verify(
            _verdict(symbol="sh603738"),
            registry=registry,
            view=view,
            meta={"symbol": "603738"},
        )
        assert report.status is Status.PASS
