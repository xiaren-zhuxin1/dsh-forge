"""求值器测试。

重点覆盖三类会在实盘里真出问题的情况：
1. 数据不足（新股上市不足 N 期）
2. 基期为 0 或分母为 0
3. 浮点比较的容差边界
"""

from __future__ import annotations

from datetime import date

import pytest

from caliper.expr import EvalError, check_assertion, compare, evaluate
from caliper.schema import Assertion, Expr

ASOF = date(2026, 12, 2)


class MemoryView:
    """测试用的内存视图。真实实现需要按日期切片，这里简化为取末尾 n 条。"""

    def __init__(self, data: dict[str, list[float]]) -> None:
        self._data = data

    def series(self, field: str, end: date, n: int) -> list[float]:
        values = self._data.get(field)
        if values is None:
            return []
        return values[-n:] if n > 0 else []


@pytest.fixture
def view() -> MemoryView:
    return MemoryView(
        {
            "net_inflow_main": [1.0e8, -0.5e8, 2.0e8, 3.0e8, 1.5e8],
            "close": [10.0, 10.5, 11.0, 11.2, 11.5],
            "amount": [5.0e8, 6.0e8, 7.0e8, 8.0e8, 9.0e8],
            "volume": [1.0e6, 2.0e6, 3.0e6, 4.0e6, 5.0e6],
            "zero_series": [0.0, 0.0, 0.0],
        }
    )


class TestBasicFns:
    def test_last(self, view):
        assert evaluate(Expr(fn="last", field="close"), view, ASOF) == pytest.approx(11.5)

    def test_sum(self, view):
        expr = Expr(fn="sum", field="net_inflow_main", window=3)
        assert evaluate(expr, view, ASOF) == pytest.approx(6.5e8)

    def test_mean(self, view):
        expr = Expr(fn="mean", field="close", window=2)
        assert evaluate(expr, view, ASOF) == pytest.approx(11.35)

    def test_pct(self, view):
        # 11.2 -> 11.5，两期前
        expr = Expr(fn="pct", field="close", window=1)
        assert evaluate(expr, view, ASOF) == pytest.approx((11.5 - 11.2) / 11.2)

    def test_ratio(self, view):
        expr = Expr(fn="ratio", field="amount", denominator="volume")
        assert evaluate(expr, view, ASOF) == pytest.approx(9.0e8 / 5.0e6)

    def test_share(self, view):
        expr = Expr(fn="share", field="volume", window=5)
        assert evaluate(expr, view, ASOF) == pytest.approx(5.0 / 15.0)

    def test_streak_positive(self, view):
        # 末三期 2.0, 3.0, 1.5 全为正
        expr = Expr(fn="streak", field="net_inflow_main", window=5)
        assert evaluate(expr, view, ASOF) == 3.0

    def test_streak_stops_at_sign_change(self):
        view = MemoryView({"flow": [1.0, 2.0, -1.0, 3.0, 4.0]})
        assert evaluate(Expr(fn="streak", field="flow", window=5), view, ASOF) == 2.0

    def test_streak_zero_tail(self):
        view = MemoryView({"flow": [1.0, 2.0, 0.0]})
        assert evaluate(Expr(fn="streak", field="flow", window=3), view, ASOF) == 0.0


class TestFailureModes:
    def test_unregistered_field_returns_empty(self, view):
        with pytest.raises(EvalError, match="没有数据"):
            evaluate(Expr(fn="last", field="not_registered"), view, ASOF)

    def test_insufficient_history(self, view):
        expr = Expr(fn="sum", field="close", window=20)
        with pytest.raises(EvalError, match="需要 20 期"):
            evaluate(expr, view, ASOF)

    def test_pct_zero_base(self, view):
        expr = Expr(fn="pct", field="zero_series", window=1)
        with pytest.raises(EvalError, match="基期为 0"):
            evaluate(expr, view, ASOF)

    def test_ratio_zero_denominator(self, view):
        expr = Expr(fn="ratio", field="close", denominator="zero_series")
        with pytest.raises(EvalError, match="分母"):
            evaluate(expr, view, ASOF)

    def test_share_zero_total(self, view):
        expr = Expr(fn="share", field="zero_series", window=2)
        with pytest.raises(EvalError, match="合计为 0"):
            evaluate(expr, view, ASOF)


class TestCompare:
    @pytest.mark.parametrize(
        ("lhs", "rhs", "op", "expected"),
        [
            (1.0, 0.0, "gt", True),
            (0.0, 0.0, "gt", False),
            (0.0, 0.0, "ge", True),
            (-1.0, 0.0, "lt", True),
            (0.0, 0.0, "le", True),
            (1.0, 1.0, "eq", True),
            (1.0, 1.0, "neq", False),
        ],
    )
    def test_operators(self, lhs, rhs, op, expected):
        assert compare(lhs, rhs, op) is expected

    def test_tolerance_absorbs_float_noise(self):
        # 0.1 + 0.2 与 0.3 在二进制下不相等，容差必须吸收
        assert compare(0.1 + 0.2, 0.3, "eq") is True

    def test_between(self):
        assert compare(5.0, 1.0, "between", 10.0) is True
        assert compare(11.0, 1.0, "between", 10.0) is False


class TestCheckAssertion:
    def test_true_assertion(self, view):
        assertion = Assertion(
            op="gt",
            lhs=Expr(fn="sum", field="net_inflow_main", window=3),
            rhs=0.0,
            unit="CNY",
        )
        ok, detail = check_assertion(assertion, view, ASOF)
        assert ok is True
        assert detail["lhs"] == pytest.approx(6.5e8)
        assert detail["op"] == "gt"

    def test_false_assertion(self, view):
        assertion = Assertion(
            op="lt",
            lhs=Expr(fn="sum", field="net_inflow_main", window=3),
            rhs=0.0,
            unit="CNY",
        )
        ok, detail = check_assertion(assertion, view, ASOF)
        assert ok is False
        assert detail["lhs"] == pytest.approx(6.5e8)

    def test_rhs_can_be_expression(self, view):
        assertion = Assertion(
            op="gt",
            lhs=Expr(fn="last", field="close"),
            rhs=Expr(fn="mean", field="close", window=5),
            unit="CNY",
        )
        ok, detail = check_assertion(assertion, view, ASOF)
        assert ok is True
        assert detail["rhs"] == pytest.approx(10.84)


class TestPctNegativeBase:
    """负基期不能算变化率：会把「亏损收窄」表达成「正增长」。"""

    def test_negative_base_rejected(self):
        import pytest

        from caliper.expr import EvalError, evaluate

        class View:
            def series(self, field, end, n):
                return [-10.0, -5.0]

        with pytest.raises(EvalError, match="非正值"):
            evaluate(Expr(fn="pct", field="close", window=1), View(), date(2026, 12, 2))

    def test_zero_base_rejected(self):
        import pytest

        from caliper.expr import EvalError, evaluate

        class View:
            def series(self, field, end, n):
                return [0.0, 5.0]

        with pytest.raises(EvalError, match="非正值"):
            evaluate(Expr(fn="pct", field="close", window=1), View(), date(2026, 12, 2))

    def test_positive_base_still_works(self):
        from caliper.expr import evaluate

        class View:
            def series(self, field, end, n):
                return [10.0, 11.0]

        assert evaluate(Expr(fn="pct", field="close", window=1), View(), date(2026, 12, 2)) == pytest.approx(0.1)
