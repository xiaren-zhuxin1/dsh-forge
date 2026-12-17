"""指针模式端到端：物化、G0 失败、发布/复验往返、渲染用物化副本。

pointer 模式的契约承诺：模型只给坐标（field+asof / doc_id+span），
value/quote 一律 null；事实由验证器物化，编造数字这个动作在契约上不存在。
"""

from __future__ import annotations

import json
from datetime import date
from pathlib import Path

import pytest

from caliper.pipeline import Status, verify
from caliper.registry import Registry
from caliper.render import render_report
from caliper.schema import Assertion, Claim, Evidence, Expr, Verdict

ASOF = date(2026, 12, 2)

BARS: dict[str, list[float]] = {
    "close": [10.00, 10.20, 10.10, 10.40, 10.60],
    "ma20": [10.00, 10.05, 10.10, 10.15, 10.20],
    "net_inflow_main": [1.00e8, -0.50e8, 2.00e8],
}
DATES = ["2026-11-26", "2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02"]

DOC_ID = "ann_20261201"
DOC_TEXT = "公司于2026年12月1日发布公告，拟以自有资金回购不超过2亿元，回购价格不超过15元/股。"
DOC_SPAN = [0, 16]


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


def _ptr_numeric(field: str = "close", source: str = "quote") -> Evidence:
    return Evidence(
        kind="numeric", source=source, field=field, asof=ASOF, value=None
    )


def _ptr_text(span: list[int] | None = None, doc_id: str = DOC_ID) -> Evidence:
    return Evidence(
        kind="text", doc_id=doc_id, span=span if span is not None else list(DOC_SPAN),
        quote=None,
    )


def _price_claim(evidence: list[Evidence] | None = None, op: str = "gt") -> Claim:
    return Claim(
        statement="收盘价站上 20 日均线",
        assertion=Assertion(
            op=op,
            lhs=Expr(fn="last", field="close"),
            rhs=Expr(fn="last", field="ma20"),
            unit="CNY",
        ),
        evidence=evidence if evidence is not None else [_ptr_numeric()],
        supports="direction",
        rule_id="ma_trend_v1",
    )


def _flow_claim() -> Claim:
    return Claim(
        statement="主力资金近 3 日合计净流入",
        assertion=Assertion(
            op="gt",
            lhs=Expr(fn="sum", field="net_inflow_main", window=3),
            rhs=0.0,
            unit="CNY",
        ),
        evidence=[_ptr_numeric("net_inflow_main", "capital_flow")],
        supports="direction",
        rule_id="capital_flow_v1",
    )


def _verdict(claims: list[Claim] | None = None, **overrides) -> Verdict:
    payload = dict(
        schema_version="1.2",
        evidence_mode="pointer",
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


def _bundle() -> dict:
    return {
        "dates": DATES,
        "bars": BARS,
        "docs": {DOC_ID: DOC_TEXT},
        "meta": {"symbol": "sh603738", "asof": ASOF.isoformat(), "source": ["tdx"]},
    }


class TestMaterialize:
    def test_pointer_verdict_passes(self, registry, view):
        report = verify(
            _verdict(), registry=registry, view=view, docs={DOC_ID: DOC_TEXT},
            meta=_bundle()["meta"],
        )
        assert report.status is Status.PASS
        assert report.results[0].gate == "G0"
        assert report.results[0].blocked == []

    def test_original_stays_pointer_materialized_has_facts(self, registry, view):
        report = verify(
            _verdict(), registry=registry, view=view, docs={DOC_ID: DOC_TEXT},
            meta=_bundle()["meta"],
        )
        # 报告正文保留原始指针形态：value/quote 仍是 null
        for claim in report.verdict.claims:
            for ev in claim.evidence:
                assert ev.value is None and ev.quote is None
        # 物化副本带真实事实
        assert report.materialized is not None
        mat = report.materialized
        assert mat.claims[1].evidence[0].value == 10.60

    def test_text_quote_materialized_from_span(self, registry, view):
        claims = [_flow_claim(), _price_claim(evidence=[_ptr_numeric(), _ptr_text()])]
        report = verify(
            _verdict(claims=claims), registry=registry, view=view,
            docs={DOC_ID: DOC_TEXT}, meta=_bundle()["meta"],
        )
        assert report.status is Status.PASS
        quote = report.materialized.claims[1].evidence[1].quote
        assert quote == DOC_TEXT[DOC_SPAN[0]:DOC_SPAN[1]]

    def test_pointer_requires_view(self, registry):
        with pytest.raises(ValueError, match="pointer"):
            verify(_verdict(), registry=registry, view=None)


class TestG0Failures:
    def test_missing_data_blocks(self, registry):
        class EmptyView:
            def series(self, field, end, n):
                return []

        report = verify(
            _verdict(), registry=registry, view=EmptyView(),
            docs={DOC_ID: DOC_TEXT}, meta=_bundle()["meta"],
        )
        assert report.status is not Status.PASS
        g0 = report.results[0]
        assert any(f.rule_id == "F101X" for f in g0.failures)

    def test_missing_doc_blocks(self, registry, view):
        claims = [_flow_claim(), _price_claim(evidence=[_ptr_numeric(), _ptr_text()])]
        report = verify(
            _verdict(claims=claims), registry=registry, view=view,
            docs={}, meta=_bundle()["meta"],
        )
        g0 = report.results[0]
        assert any(f.rule_id == "C002" for f in g0.failures)

    def test_span_out_of_range_blocks(self, registry, view):
        bad = _ptr_text(span=[0, len(DOC_TEXT) + 50])
        claims = [_flow_claim(), _price_claim(evidence=[_ptr_numeric(), bad])]
        report = verify(
            _verdict(claims=claims), registry=registry, view=view,
            docs={DOC_ID: DOC_TEXT}, meta=_bundle()["meta"],
        )
        g0 = report.results[0]
        assert any(f.rule_id == "C003" for f in g0.failures)


class TestPublishRoundtrip:
    def test_publish_and_verify_dir(self, registry, view, tmp_path):
        from caliper.receipt import publish, verify_dir

        key = b"test-key"
        report = verify(
            _verdict(), registry=registry, view=view, docs={DOC_ID: DOC_TEXT},
            meta=_bundle()["meta"],
        )
        assert report.status is Status.PASS
        issues, receipt = publish(report, _bundle(), tmp_path, key)
        assert issues == [] and receipt is not None
        # 发布的 verdict.json 必须保持指针形态（value/quote=null），
        # 否则 verify_dir 的契约复验会拒绝
        on_disk = json.loads((tmp_path / "verdict.json").read_text(encoding="utf-8"))
        assert on_disk["evidence_mode"] == "pointer"
        for claim in on_disk["claims"]:
            for ev in claim["evidence"]:
                assert ev["value"] is None and ev["quote"] is None
        assert verify_dir(tmp_path, key) == []

    def test_tampered_pointer_verdict_detected(self, registry, view, tmp_path):
        from caliper.receipt import publish, verify_dir

        key = b"test-key"
        report = verify(
            _verdict(), registry=registry, view=view, docs={DOC_ID: DOC_TEXT},
            meta=_bundle()["meta"],
        )
        publish(report, _bundle(), tmp_path, key)
        # 往指针 verdict 里手写一个 value —— 契约直接拒绝（禁止手写事实）
        path = tmp_path / "verdict.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        data["claims"][0]["evidence"][0]["value"] = 9.99e8
        path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        with pytest.raises(Exception):
            verify_dir(tmp_path, key)


class TestRenderAndDegrade:
    def test_render_uses_materialized_facts(self, registry, view):
        report = verify(
            _verdict(), registry=registry, view=view, docs={DOC_ID: DOC_TEXT},
            meta=_bundle()["meta"],
        )
        text = render_report(report)
        # 事实区展示物化后的数值，而不是 null
        assert "10.6" in text
        assert "## 结论（由已验证契约编译）" in text

    def test_false_assertion_degrades_and_syncs_materialized(self, registry, view):
        # 指针模式无法"编造数值"，但断言本身可以与数据矛盾（close < ma20 为假）
        claims = [_flow_claim(), _price_claim(op="lt")]
        report = verify(
            _verdict(claims=claims), registry=registry, view=view,
            docs={DOC_ID: DOC_TEXT}, meta=_bundle()["meta"],
        )
        assert report.status is Status.DEGRADED
        assert report.verdict.direction == "no_call"
        # 物化副本与降级后的正文同步裁剪
        assert report.materialized is not None
        assert len(report.materialized.claims) == len(report.verdict.claims) == 1