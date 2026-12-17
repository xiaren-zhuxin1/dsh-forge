"""数据收据链：签名/验真、G9 开闸前校验、F113 拒开未复权 pct、发布收据绑定。"""

from __future__ import annotations

import json
from datetime import date

import pytest

from caliper.data_receipt import (
    DATA_RECEIPT_VERSION,
    bars_digest,
    make_data_receipt,
    verify_data_receipt,
)
from caliper.pipeline import Status, verify
from caliper.registry import Registry
from caliper.schema import Assertion, Claim, Evidence, Expr, Verdict
from caliper.view import SeriesView

ASOF = date(2026, 12, 2)
KEY = b"test-data-key"
DATES = ["2026-11-26", "2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02"]
BARS = {
    "close": [10.00, 10.20, 10.10, 10.40, 10.60],
    "ma20": [10.00, 10.05, 10.10, 10.15, 10.20],
    "net_inflow_main": [1.00e8, -0.50e8, 2.00e8],
}


@pytest.fixture(scope="module")
def registry() -> Registry:
    return Registry.load_builtin("cn_equity")


def _bundle(with_receipt: bool = True, key: bytes = KEY, adjust: str = "none",
            adj_factor: bool = False) -> dict:
    bundle = {
        "dates": DATES, "bars": {k: list(v) for k, v in BARS.items()}, "docs": {},
        "meta": {"symbol": "sh603738", "asof": ASOF.isoformat(),
                 "source": ["tdx"], "adjust": adjust},
    }
    if with_receipt:
        bundle["meta"]["data_receipt"] = make_data_receipt(
            bundle, key, producer="test", adjust=adjust, adj_factor_available=adj_factor,
        )
        bundle["meta"]["_data_key"] = key
    return bundle


def _claim(field="close", value=10.60, rule_id="ma_trend_v1", expr=None) -> Claim:
    return Claim(
        statement="收盘价高于零轴",
        assertion=Assertion(
            op="gt", lhs=expr or Expr(fn="last", field=field), rhs=0.0,
            unit="share" if field == "volume" else "CNY",
        ),
        evidence=[Evidence(kind="numeric", source="quote", field=field,
                           asof=ASOF, value=value)],
        supports="direction", rule_id=rule_id,
    )


def _verdict(claims=None, **overrides) -> Verdict:
    payload = dict(
        symbol="sh603738", asof=ASOF, direction="bullish", confidence=0.6,
        horizon="5个交易日",
        claims=claims if claims is not None else [
            _claim(), _claim(field="net_inflow_main", value=2.00e8,
                             rule_id="capital_flow_v1",
                             expr=Expr(fn="sum", field="net_inflow_main", window=3)),
        ],
        summary="收盘站上均线且主力净流入，5 日内偏多",
        invalidation="若收盘跌破 10 元则失效", methodology=["ma_trend_v1"],
    )
    payload.update(overrides)
    return Verdict(**payload)


def _run(bundle, verdict=None, **kw):
    return verify(
        verdict if verdict is not None else _verdict(),
        registry=Registry.load_builtin("cn_equity"),
        view=SeriesView.from_bundle(bundle),
        docs=bundle.get("docs", {}), meta=bundle["meta"], **kw,
    )


def _rules(report):
    return {f.rule_id for f in report.failures}


class TestSignVerify:
    def test_roundtrip(self):
        bundle = _bundle(with_receipt=False)
        rec = make_data_receipt(bundle, KEY, producer="test")
        assert rec["receipt_version"] == DATA_RECEIPT_VERSION
        assert verify_data_receipt(rec, KEY, dates=DATES, bars=BARS) == []

    def test_view_digest_matches_bars_digest(self):
        bundle = _bundle(with_receipt=False)
        assert SeriesView.from_bundle(bundle).digest() == bars_digest(DATES, BARS)

    def test_tampered_bars_detected(self):
        bundle = _bundle(with_receipt=False)
        rec = make_data_receipt(bundle, KEY, producer="test")
        changed = {k: list(v) for k, v in BARS.items()}
        changed["close"][-1] = 99.0
        assert "D804" in verify_data_receipt(rec, KEY, dates=DATES, bars=changed)

    def test_tampered_payload_detected(self):
        bundle = _bundle(with_receipt=False)
        rec = make_data_receipt(bundle, KEY, producer="test")
        rec["adjust"] = "qfq"  # 篡改复权声明
        assert "D802" in verify_data_receipt(rec, KEY)

    def test_wrong_key_detected(self):
        bundle = _bundle(with_receipt=False)
        rec = make_data_receipt(bundle, KEY, producer="test")
        assert "D802" in verify_data_receipt(rec, b"other-key")

    def test_wrong_version_detected(self):
        bundle = _bundle(with_receipt=False)
        rec = make_data_receipt(bundle, KEY, producer="test")
        rec["receipt_version"] = "data-receipt/v0"
        assert "D803" in verify_data_receipt(rec, KEY)


class TestG9:
    def test_no_receipt_warns_d800(self):
        report = _run(_bundle(with_receipt=False))
        assert report.status is Status.PASS
        assert "D800" in _rules(report)

    def test_valid_receipt_clean(self):
        report = _run(_bundle())
        assert report.status is Status.PASS
        assert not (_rules(report) & {"D800", "D801", "D802", "D803", "D804", "D805"})

    def test_bad_hmac_refused(self):
        bundle = _bundle()
        bundle["meta"]["data_receipt"]["adjust"] = "qfq"  # 篡改 → hmac 失效
        report = _run(bundle)
        assert report.status is Status.REFUSED
        assert "D802" in _rules(report)

    def test_replaced_data_refused(self):
        bundle = _bundle()
        bundle["bars"]["close"][-1] = 99.0  # 收据签的不是这份数据
        report = _run(bundle)
        assert report.status is Status.REFUSED
        assert "D804" in _rules(report)

    def test_symbol_mismatch_refused(self):
        bundle = _bundle()
        bundle["meta"]["data_receipt"]["symbol"] = "sz000001"
        # 改 symbol 会破坏 hmac，先重签一份别的票的收据再换 bars 指纹…
        # 直接构造：对另一只票的 bundle 签名，但 bars/dates 相同 → 指纹一致、标的不同
        other = {"dates": DATES, "bars": bundle["bars"], "docs": {},
                 "meta": {"symbol": "sz000001", "asof": ASOF.isoformat()}}
        bundle["meta"]["data_receipt"] = make_data_receipt(other, KEY, producer="test")
        report = _run(bundle)
        assert report.status is Status.REFUSED
        assert "D805" in _rules(report)

    def test_no_key_fail_closed(self, monkeypatch):
        monkeypatch.delenv("CALIPER_DATA_KEY", raising=False)
        monkeypatch.delenv("CALIPER_HMAC_KEY", raising=False)
        bundle = _bundle()
        del bundle["meta"]["_data_key"]
        report = _run(bundle)
        assert report.status is Status.REFUSED
        assert "D801" in _rules(report)

    def test_env_key_fallback(self, monkeypatch):
        monkeypatch.setenv("CALIPER_DATA_KEY", KEY.decode())
        bundle = _bundle()
        del bundle["meta"]["_data_key"]
        report = _run(bundle)
        assert report.status is Status.PASS
        assert not (_rules(report) & {"D801", "D802"})

    def test_g9_runs_first(self):
        report = _run(_bundle())
        assert report.results[0].gate == "G9"


class TestF113:
    def _pct_verdict(self):
        pct = _claim(expr=Expr(fn="pct", field="close", window=4))
        pct.assertion.unit = "percent"
        return _verdict(claims=[
            pct,
            _claim(field="net_inflow_main", value=2.00e8, rule_id="capital_flow_v1",
                   expr=Expr(fn="sum", field="net_inflow_main", window=3)),
        ])

    def test_receipt_confirms_unadjusted_blocks_pct(self):
        report = _run(_bundle(), verdict=self._pct_verdict())
        assert "F113" in _rules(report)
        assert "F112" not in _rules(report)  # 确知时不再重复警示
        assert report.status is Status.DEGRADED

    def test_receipt_adjusted_no_block(self):
        report = _run(_bundle(adjust="qfq"), verdict=self._pct_verdict())
        assert not (_rules(report) & {"F112", "F113"})

    def test_receipt_with_adj_factor_no_block(self):
        report = _run(_bundle(adj_factor=True), verdict=self._pct_verdict())
        assert not (_rules(report) & {"F112", "F113"})

    def test_no_receipt_stays_warn(self):
        report = _run(_bundle(with_receipt=False), verdict=self._pct_verdict())
        assert "F112" in _rules(report)
        assert "F113" not in _rules(report)


class TestReceiptChain:
    def test_publish_binds_data_receipt(self, tmp_path):
        from caliper.receipt import publish, verify_dir

        bundle = _bundle()
        report = _run(bundle)
        assert report.status is Status.PASS
        issues, receipt = publish(report, bundle, tmp_path, KEY)
        assert issues == []
        assert receipt["data_receipt_sha256"] is not None
        assert verify_dir(tmp_path, KEY) == []

    def test_stripping_data_receipt_detected(self, tmp_path):
        from caliper.receipt import publish, verify_dir

        bundle = _bundle()
        report = _run(bundle)
        publish(report, bundle, tmp_path, KEY)
        path = tmp_path / "data.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        del data["meta"]["data_receipt"]  # 剥离收据以绕过 F113
        path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        codes = {i["code"] for i in verify_dir(tmp_path, KEY)}
        assert "R701" in codes

    def test_no_receipt_publish_null_hash(self, tmp_path):
        from caliper.receipt import publish, verify_dir

        bundle = _bundle(with_receipt=False)
        report = _run(bundle)
        issues, receipt = publish(report, bundle, tmp_path, KEY)
        assert issues == []
        assert receipt["data_receipt_sha256"] is None
        assert verify_dir(tmp_path, KEY) == []


class TestSignBundle:
    def test_signs_when_key_present(self, monkeypatch):
        from caliper.data.live import sign_bundle

        monkeypatch.setenv("CALIPER_DATA_KEY", KEY.decode())
        bundle = _bundle(with_receipt=False)
        out = sign_bundle(bundle)
        rec = out["meta"]["data_receipt"]
        assert rec["adjust"] == "none" and rec["adj_factor_available"] is False
        assert verify_data_receipt(rec, KEY, dates=DATES, bars=BARS) == []

    def test_no_key_no_receipt(self, monkeypatch):
        from caliper.data.live import sign_bundle

        monkeypatch.delenv("CALIPER_DATA_KEY", raising=False)
        monkeypatch.delenv("CALIPER_HMAC_KEY", raising=False)
        bundle = _bundle(with_receipt=False)
        assert "data_receipt" not in sign_bundle(bundle)["meta"]

# --- 黄金向量：与 tdx-data-kit tests/test_receipt.py 的 GOLDEN_* 完全一致 ---
GOLDEN_KEY = b"caliper-tdx-golden-key"
GOLDEN_DATES = ["2026-12-01", "2026-12-02", "2026-12-03"]
GOLDEN_BARS = {"close": [10.0, 10.5, 10.25], "volume": [1000000, 1200000, 900000]}
GOLDEN_META = {"symbol": "sh603738", "asof": "2026-12-03", "source": ["tdx"]}
GOLDEN_BARS_SHA256 = "77a42e7aabcddce1d287c5d322225fcf645a45385ffc379bf27f004acac83050"
GOLDEN_HMAC = "4b3f5cafc12a4b7fa7c0ffc336c58b509cba84caf324c324e858f7a2d5197ae0"


class TestGoldenVector:
    """跨仓库格式钉子：tdx-data-kit 签的收据 caliper 必须能验，反之亦然。"""

    def test_bars_digest(self):
        assert bars_digest(GOLDEN_DATES, GOLDEN_BARS) == GOLDEN_BARS_SHA256

    def test_hmac(self):
        bundle = {"dates": GOLDEN_DATES, "bars": GOLDEN_BARS, "docs": {},
                  "meta": dict(GOLDEN_META)}
        rec = make_data_receipt(
            bundle, GOLDEN_KEY, producer="golden", producer_version="0.0.0",
            adjust="none", adj_factor_available=False,
            generated_at="2026-12-03T15:00:00+08:00",
        )
        assert rec["hmac"] == GOLDEN_HMAC
