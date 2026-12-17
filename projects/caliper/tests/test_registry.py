"""注册表测试。

重点不是"能加载"，而是**口径检查真的能拦下错误** —— 这个文件里的
``TestAssertionConsistency`` 是 F2 的实际防线。
"""

from __future__ import annotations

import pytest

from caliper.registry import FieldSpec, Registry, parse_horizon
from caliper.schema import Assertion, Expr


@pytest.fixture(scope="module")
def registry() -> Registry:
    return Registry.load_builtin("cn_equity")


class TestLoading:
    def test_builtin_registry_loads(self, registry):
        assert len(registry.fields) >= 40
        assert len(registry.rules) >= 5

    def test_meta_present(self, registry):
        assert registry.meta["base_currency"] == "CNY"

    def test_alias_resolves(self, registry):
        assert registry.resolve("收盘价") == "close"
        assert registry.resolve("主力净流入") == "net_inflow_main"

    def test_unknown_field_raises(self, registry):
        with pytest.raises(KeyError, match="未在 Registry 注册"):
            registry.field("magic_factor")

    def test_unknown_rule_raises(self, registry):
        with pytest.raises(KeyError, match="未注册"):
            registry.rule("momentum_decay_v2")


class TestFieldSpec:
    def test_quarter_horizon_incompatible_with_daily_call(self, registry):
        issue = registry.field("revenue").check_horizon(5)
        assert issue is not None
        assert "无法支撑" in issue

    def test_daily_field_ok_for_weekly_horizon(self, registry):
        assert registry.field("close").check_horizon(5) is None

    def test_monthly_field_ok_for_one_month_horizon(self):
        """月频（20 交易日）判断"1 个月"（20 交易日）应当通过 —— 单位必须同口径。"""
        spec = FieldSpec(
            key="monthly_revenue",
            name_zh="月度营收",
            category="financial",
            freq="monthly",
            unit="CNY",
        )
        assert spec.check_horizon(20) is None
        # 但月频撑不起 5 个交易日的判断
        assert spec.check_horizon(5) is not None

    def test_unit_mismatch_detected(self, registry):
        issue = registry.field("close").check_unit("percent")
        assert issue is not None
        assert "标准单位是 CNY" in issue

    def test_scale_hint_in_unit_error(self, registry):
        # revenue/pct_chg 的 scale 不是 1，错误信息应提示缩放
        issue = registry.field("pct_chg").check_unit("CNY")
        assert issue is not None
        assert "scale" in issue

    def test_negative_check(self, registry):
        assert registry.field("close").check_sign(-1.0) is not None
        assert registry.field("net_inflow_main").check_sign(-1.0) is None

    def test_cumulative_financials_are_declared(self, registry):
        for key in ("revenue", "net_profit", "operating_cash_flow", "eps"):
            assert registry.field(key).accumulation == "cumulative", key


class TestParseHorizon:
    @pytest.mark.parametrize(
        ("text", "expected"),
        [
            ("5个交易日", 5),
            ("3天", 3),
            ("明日", 1),
            ("一周", 5),
            ("两周", 10),
            ("1个月", 20),
            ("3个月", 60),
            ("中期", 20),
            ("长期", 60),
            ("十二天", 12),
            ("二十天", 20),
            ("二十五天", 25),
        ],
    )
    def test_parses(self, text, expected):
        assert parse_horizon(text) == expected

    @pytest.mark.parametrize("text", ["", "   ", "看情况", "长期看好"])
    def test_rejects_unparseable(self, text):
        with pytest.raises(ValueError):
            parse_horizon(text)

    def test_zero_rejected(self):
        with pytest.raises(ValueError):
            parse_horizon("0天")


class TestAssertionConsistency:
    """F2 防线：口径不自洽的断言必须被识别出来。"""

    def test_clean_assertion_passes(self, registry):
        assertion = Assertion(
            op="gt",
            lhs=Expr(fn="sum", field="net_inflow_main", window=3),
            rhs=0.0,
            unit="CNY",
        )
        assert registry.check_assertion(assertion, horizon_days=3) == []

    def test_quarterly_field_for_daily_call_is_flagged(self, registry):
        assertion = Assertion(
            op="gt",
            lhs=Expr(fn="last", field="revenue"),
            rhs=0.0,
            unit="CNY",
        )
        problems = registry.check_assertion(assertion, horizon_days=5)
        assert any("无法支撑" in p for p in problems)
        assert any(getattr(p, "rule_id", None) == "F102" for p in problems)

    def test_cumulative_pct_is_flagged(self, registry):
        assertion = Assertion(
            op="gt",
            lhs=Expr(fn="pct", field="revenue", window=1),
            rhs=0.0,
            unit="CNY",
        )
        problems = registry.check_assertion(assertion, horizon_days=120)
        assert any("年内累计" in p for p in problems)
        assert any(getattr(p, "rule_id", None) == "F104" for p in problems)

    def test_unregistered_field_is_flagged(self, registry):
        assertion = Assertion(
            op="gt",
            lhs=Expr(fn="last", field="magic_factor"),
            rhs=0.0,
            unit="CNY",
        )
        problems = registry.check_assertion(assertion, horizon_days=5)
        assert any("未注册" in p for p in problems)
        assert any(getattr(p, "rule_id", None) == "F107" for p in problems)

    def test_unit_mismatch_is_flagged(self, registry):
        assertion = Assertion(
            op="gt",
            lhs=Expr(fn="last", field="close"),
            rhs=0.0,
            unit="percent",
        )
        problems = registry.check_assertion(assertion, horizon_days=5)
        assert any("标准单位是 CNY" in p for p in problems)
        assert any(getattr(p, "rule_id", None) == "F103" for p in problems)

    def test_ratio_skips_unit_check(self, registry):
        # ratio 会改变量纲，不该因为单位声明不同而报错
        assertion = Assertion(
            op="gt",
            lhs=Expr(fn="ratio", field="pe_ttm", denominator="pb"),
            rhs=1.0,
            unit="ratio",
        )
        problems = registry.check_assertion(assertion, horizon_days=30)
        assert not any("标准单位" in p for p in problems)
