"""断言求值器。

只认 :class:`caliper.schema.Expr` 里的 7 个函数，字段名必须先在 Registry 注册。
**不使用 Python ``eval``**，也不做任何属性访问 —— 这是刻意的。

一个常见错误是给 ``derivation`` 一个字符串然后用 ``eval`` 或 ``simpleeval`` 跑。
那样等于把任意代码执行权交给模型生成的文本，而且报错定位不到具体参数。
结构化 ``Expr`` 能精确报错到 ``field`` / ``window``。
"""

from __future__ import annotations

from datetime import date
from typing import Protocol, Sequence

from .schema import Assertion, Expr, CmpOp

# 浮点比较容差。财报和行情数据的最小单位是分，1e-9 足够宽。
TOL = 1e-9


class EvalError(Exception):
    """求值失败。由闸门捕获并转成 GateFailure，不向调用方抛裸异常。"""


class DataView(Protocol):
    """数据访问协议。

    生产实现包一层 pandas / SQL；测试用内存 dict 实现即可。
    """

    def series(self, field: str, end: date, n: int) -> Sequence[float]:
        """返回截至 ``end``（含）的最近 ``n`` 期值，按时间升序。

        不足 ``n`` 期时返回实际可得的条数（调用方自行判断够不够）。
        """
        ...


def _fetch(expr: Expr, view: DataView, asof: date, n: int) -> list[float]:
    if not expr.field:
        raise EvalError(f"fn={expr.fn!r} 缺少 field")
    values = list(view.series(expr.field, expr.asof or asof, n))
    if not values:
        raise EvalError(f"字段 {expr.field!r} 在 {expr.asof or asof} 及之前没有数据")
    return values


def evaluate(expr: Expr, view: DataView, asof: date) -> float:
    """求值单个 :class:`Expr`。"""
    fn = expr.fn

    if fn == "last":
        return float(_fetch(expr, view, asof, 1)[-1])

    if fn == "sum":
        values = _fetch(expr, view, asof, expr.window or 1)
        if len(values) < (expr.window or 1):
            raise EvalError(
                f"sum({expr.field}, {expr.window}) 需要 {expr.window} 期，实际只有 {len(values)} 期"
            )
        return float(sum(values))

    if fn == "mean":
        window = expr.window or 1
        values = _fetch(expr, view, asof, window)
        if len(values) < window:
            raise EvalError(f"mean 需要 {window} 期，实际只有 {len(values)} 期")
        return float(sum(values) / len(values))

    if fn == "pct":
        window = expr.window or 1
        values = _fetch(expr, view, asof, window + 1)
        if len(values) < window + 1:
            raise EvalError(
                f"pct 是相对 window 期前的变化率，需要 window+1 期数据；"
                f"window={window} 需要 {window + 1} 期，实际只有 {len(values)} 期，"
                f"window 最大只能写 {max(0, len(values) - 1)}"
            )
        base = values[0]
        if base <= 0:
            # 相对负基期算变化率，会把「亏损从 -10 收窄到 -5」表达成 +50% 增长，语义相反。
            # 这是静默错误：不报错、不告警，只是让结论悄悄反转，所以必须拒算。
            raise EvalError(
                f"pct 的基期为 {base:,.6g}，非正值（字段 {expr.field!r}）。"
                f"相对负基期计算变化率会把「亏损收窄」表达成「正增长」，语义相反；"
                f"请改用绝对差，或换一个正基期"
            )
        return float((values[-1] - base) / base)

    if fn == "ratio":
        numerator = _fetch(expr, view, asof, 1)[-1]
        if not expr.denominator:
            raise EvalError("ratio 缺少 denominator")
        denominator_values = list(
            view.series(expr.denominator, expr.asof or asof, 1)
        )
        if not denominator_values:
            raise EvalError(f"字段 {expr.denominator!r} 没有数据")
        denominator = denominator_values[-1]
        if abs(denominator) < TOL:
            raise EvalError(f"ratio 的分母 {expr.denominator!r} 为 0")
        return float(numerator / denominator)

    if fn == "share":
        window = expr.window or 1
        values = _fetch(expr, view, asof, window)
        if len(values) < window:
            raise EvalError(f"share 需要 {window} 期，实际只有 {len(values)} 期")
        total = sum(values)
        if abs(total) < TOL:
            raise EvalError(f"share 的合计为 0（字段 {expr.field!r}）")
        return float(values[-1] / total)

    if fn == "streak":
        window = expr.window or 1
        values = _fetch(expr, view, asof, window)
        tail = values[-1]
        if abs(tail) < TOL:
            return 0.0
        sign = 1.0 if tail > 0 else -1.0
        count = 0
        for value in reversed(values):
            if value * sign <= TOL:
                break
            count += 1
        return float(count)

    raise EvalError(f"未知函数 {fn!r}")


def resolve_rhs(rhs: Expr | float | None, view: DataView, asof: date) -> float:
    if rhs is None:
        raise EvalError("断言缺少右值")
    if isinstance(rhs, Expr):
        return evaluate(rhs, view, asof)
    return float(rhs)


def compare(lhs: float, rhs: float, op: CmpOp, rhs_high: float | None = None) -> bool:
    """带容差的比较。"""
    if op == "gt":
        return lhs > rhs + TOL
    if op == "ge":
        return lhs >= rhs - TOL
    if op == "lt":
        return lhs < rhs - TOL
    if op == "le":
        return lhs <= rhs + TOL
    if op == "eq":
        return abs(lhs - rhs) <= TOL
    if op == "neq":
        return abs(lhs - rhs) > TOL
    if op == "between":
        if rhs_high is None:
            raise EvalError("between 缺少 rhs_high")
        return rhs - TOL <= lhs <= rhs_high + TOL
    raise EvalError(f"未知比较符 {op!r}")


def check_assertion(assertion: Assertion, view: DataView, asof: date) -> tuple[bool, dict]:
    """求值整条断言，返回 ``(是否成立, 计算明细)``。

    明细用于日志和修复提示 —— 光说"不成立"帮不了模型，得告诉它算出来是多少。
    """
    lhs = evaluate(assertion.lhs, view, asof)
    rhs = resolve_rhs(assertion.rhs, view, asof)
    ok = compare(lhs, rhs, assertion.op, assertion.rhs_high)
    return ok, {
        "lhs": lhs,
        "rhs": rhs,
        "rhs_high": assertion.rhs_high,
        "op": assertion.op,
        "unit": assertion.unit,
    }
