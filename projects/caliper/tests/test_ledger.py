"""判决台账：落账幂等、到期结算、失效优先、校准统计。"""

from __future__ import annotations

import json
from datetime import date, timedelta

import pytest

from caliper import ledger
from caliper.registry import Registry
from caliper.schema import Assertion, Claim, Evidence, Expr, Verdict

DATE0 = date(2026, 12, 1)
DATES = [(DATE0 + timedelta(days=i)).isoformat() for i in range(10)]
CLOSE = [10.0, 10.1, 10.2, 10.5, 10.4, 10.3, 10.6, 10.7, 10.8, 10.9]


@pytest.fixture(scope="module")
def registry() -> Registry:
    return Registry.load_builtin("cn_equity")


def _bundle(close=None, symbol="sh603738") -> dict:
    return {
        "dates": DATES,
        "bars": {"close": close if close is not None else CLOSE},
        "docs": {},
        "meta": {"symbol": symbol, "asof": DATES[0]},
    }


def _verdict(direction="bullish", confidence=0.7, horizon="3个交易日",
             invalidation_expr=None, rule_id="ma_trend_v1", asof=DATE0) -> Verdict:
    claim = Claim(
        statement="收盘价高于零轴",
        assertion=Assertion(op="gt", lhs=Expr(fn="last", field="close"), rhs=0.0, unit="CNY"),
        evidence=[Evidence(kind="numeric", source="quote", field="close",
                           asof=asof, value=CLOSE[0])],
        supports="direction", rule_id=rule_id,
    )
    return Verdict(
        symbol="sh603738", asof=asof, direction=direction, confidence=confidence,
        horizon=horizon, claims=[claim], invalidation="若收盘跌破基准价则失效",
        invalidation_expr=invalidation_expr, methodology=[rule_id],
    )


class TestRecord:
    def test_record_and_idempotent(self, registry, tmp_path):
        path = tmp_path / "ledger.jsonl"
        v = _verdict()
        vid, created = ledger.record(v, registry, path)
        assert created is True
        vid2, created2 = ledger.record(v, registry, path)
        assert vid2 == vid and created2 is False
        assert len(ledger._load(path)) == 1

    def test_verdict_id_deterministic(self):
        assert ledger.verdict_id(_verdict()) == ledger.verdict_id(_verdict())
        assert ledger.verdict_id(_verdict(confidence=0.6)) != ledger.verdict_id(_verdict())

    def test_unparseable_horizon_refused(self, registry, tmp_path):
        v = _verdict(horizon="看不懂")
        with pytest.raises(ValueError):
            ledger.record(v, registry, tmp_path / "l.jsonl")

    def test_unregistered_invalidation_field_refused(self, registry, tmp_path):
        expr = Assertion(op="lt", lhs=Expr(fn="last", field="not_a_field"), rhs=5.0, unit="CNY")
        v = _verdict(invalidation_expr=expr)
        with pytest.raises(ValueError, match="未注册字段"):
            ledger.record(v, registry, tmp_path / "l.jsonl")

    def test_registered_invalidation_accepted(self, registry, tmp_path):
        expr = Assertion(op="lt", lhs=Expr(fn="last", field="close"), rhs=9.0, unit="CNY")
        v = _verdict(invalidation_expr=expr)
        vid, created = ledger.record(v, registry, tmp_path / "l.jsonl")
        assert created is True


class TestResolve:
    def test_bullish_hit(self, registry, tmp_path):
        path = tmp_path / "l.jsonl"
        ledger.record(_verdict(direction="bullish"), registry, path)
        settled = ledger.resolve(path, _bundle())  # close[3]=10.5 > close[0]=10.0
        assert len(settled) == 1
        assert settled[0]["outcome"] == "hit"
        assert settled[0]["resolution"]["settle_date"] == DATES[3]
        assert settled[0]["status"] == "resolved"

    def test_bullish_miss(self, registry, tmp_path):
        path = tmp_path / "l.jsonl"
        ledger.record(_verdict(direction="bullish"), registry, path)
        falling = [10.0, 9.9, 9.8, 9.5, 9.4, 9.3, 9.2, 9.1, 9.0, 8.9]
        settled = ledger.resolve(path, _bundle(close=falling))
        assert settled[0]["outcome"] == "miss"

    def test_bearish_hit(self, registry, tmp_path):
        path = tmp_path / "l.jsonl"
        ledger.record(_verdict(direction="bearish"), registry, path)
        falling = [10.0, 9.9, 9.8, 9.5, 9.4, 9.3, 9.2, 9.1, 9.0, 8.9]
        settled = ledger.resolve(path, _bundle(close=falling))
        assert settled[0]["outcome"] == "hit"

    def test_not_matured_stays_open(self, registry, tmp_path):
        path = tmp_path / "l.jsonl"
        ledger.record(_verdict(horizon="20个交易日"), registry, path)
        settled = ledger.resolve(path, _bundle())  # 只有 10 天，不足 20
        assert settled == []
        assert ledger._load(path)[0]["status"] == "open"

    def test_invalidation_precedence(self, registry, tmp_path):
        path = tmp_path / "l.jsonl"
        # 方向看多且实际上涨（本应 hit），但失效式 close<11 在到期日成立 → invalidated
        expr = Assertion(op="lt", lhs=Expr(fn="last", field="close"), rhs=11.0, unit="CNY")
        ledger.record(_verdict(direction="bullish", invalidation_expr=expr), registry, path)
        settled = ledger.resolve(path, _bundle())  # close[3]=10.5 < 11 → 触发
        assert settled[0]["outcome"] == "invalidated"
        assert settled[0]["resolution"]["invalidation_triggered"] is True

    def test_no_call_outcome(self, registry, tmp_path):
        path = tmp_path / "l.jsonl"
        ledger.record(_verdict(direction="no_call", confidence=0.0), registry, path)
        settled = ledger.resolve(path, _bundle())
        assert settled[0]["outcome"] == "no_call"

    def test_neutral_band(self, registry, tmp_path):
        path = tmp_path / "l.jsonl"
        ledger.record(_verdict(direction="neutral"), registry, path)
        flat = [10.0, 10.0, 10.0, 10.1, 10.0, 10.0, 10.0, 10.0, 10.0, 10.0]  # +1% < 2%
        assert ledger.resolve(path, _bundle(close=flat))[0]["outcome"] == "hit"

    def test_symbol_mismatch_skipped(self, registry, tmp_path):
        path = tmp_path / "l.jsonl"
        ledger.record(_verdict(), registry, path)
        assert ledger.resolve(path, _bundle(symbol="sz000001")) == []

    def test_resolve_idempotent(self, registry, tmp_path):
        path = tmp_path / "l.jsonl"
        ledger.record(_verdict(), registry, path)
        ledger.resolve(path, _bundle())
        assert ledger.resolve(path, _bundle()) == []  # 已 resolved，不再结算


class TestCalibrate:
    def _seed(self, registry, path):
        # 三条看多（不同置信度 → 不同 id）：0.9 命中、0.8 未中、0.6 命中
        up = CLOSE
        down = [10.0, 9.9, 9.8, 9.5, 9.4, 9.3, 9.2, 9.1, 9.0, 8.9]
        ledger.record(_verdict(direction="bullish", confidence=0.9), registry, path)
        ledger.resolve(path, _bundle(close=up))
        ledger.record(_verdict(direction="bullish", confidence=0.8), registry, path)
        ledger.resolve(path, _bundle(close=down))
        ledger.record(_verdict(direction="bullish", confidence=0.6), registry, path)
        ledger.resolve(path, _bundle(close=up))

    def test_brier_and_hit_rate(self, registry, tmp_path):
        path = tmp_path / "l.jsonl"
        self._seed(registry, path)
        stats = ledger.calibrate(path)
        d = stats["directional"]
        # 样本：0.9 hit(y=1)、0.8 miss(y=0)、0.6 hit(y=1) → 命中率 2/3
        assert d["n"] == 3
        assert d["hits"] == 2
        assert abs(d["hit_rate"] - 2 / 3) < 1e-9
        # Brier = ((0.9-1)^2 + (0.8-0)^2 + (0.6-1)^2)/3
        expected = (0.01 + 0.64 + 0.16) / 3
        assert abs(d["brier"] - expected) < 1e-9

    def test_no_call_excluded(self, registry, tmp_path):
        path = tmp_path / "l.jsonl"
        ledger.record(_verdict(direction="no_call", confidence=0.0), registry, path)
        ledger.resolve(path, _bundle())
        stats = ledger.calibrate(path)
        assert stats["directional"]["n"] == 0
        assert stats["no_call_resolved"] == 1

    def test_by_rule_and_bin(self, registry, tmp_path):
        path = tmp_path / "l.jsonl"
        self._seed(registry, path)
        stats = ledger.calibrate(path)
        assert "ma_trend_v1" in stats["by_rule_id"]
        assert stats["by_rule_id"]["ma_trend_v1"]["n"] == 3
        assert any(s["n"] for s in stats["by_confidence_bin"].values())

    def test_empty_ledger(self, tmp_path):
        stats = ledger.calibrate(tmp_path / "none.jsonl")
        assert stats["total_records"] == 0
        assert stats["directional"]["n"] == 0