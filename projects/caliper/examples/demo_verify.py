"""端到端示意：不调用任何 API，用 mock 数据跑完整的四道闸。

    python examples/demo_verify.py
"""

from __future__ import annotations

import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from caliper.pipeline import verify  # noqa: E402
from caliper.registry import Registry  # noqa: E402
from caliper.schema import Assertion, Claim, Evidence, Expr, Verdict  # noqa: E402

ASOF = date(2026, 12, 2)

BARS: dict[str, list[float]] = {
    "close": [10.00, 10.20, 10.10, 10.40, 10.60],
    "ma20": [10.00, 10.05, 10.10, 10.15, 10.20],
    "net_inflow_main": [1.00e8, -0.50e8, 2.00e8],
    "revenue": [8.00e9, 9.20e9, 1.05e10],
}

DOC_ID = "ann_20261201"
DOC_TEXT = "公司于2026年12月1日发布公告，拟以自有资金回购不超过2亿元，回购价格不超过15元/股。"
QUOTE = "拟以自有资金回购不超过2亿元"


class MemoryView:
    def series(self, field: str, end: date, n: int) -> list[float]:
        values = BARS.get(field)
        return [] if values is None else values[-n:]


def build_verdict() -> Verdict:
    start = DOC_TEXT.index(QUOTE)
    return Verdict(
        symbol="sh603738",
        asof=ASOF,
        direction="bullish",
        confidence=0.65,
        horizon="5个交易日",
        claims=[
            # ① 断言为假：实际 streak = 1，不是 3
            Claim(
                statement="主力资金连续三日净流入",
                assertion=Assertion(
                    op="ge",
                    lhs=Expr(fn="streak", field="net_inflow_main", window=3),
                    rhs=3,
                    unit="CNY",
                ),
                evidence=[
                    Evidence(
                        kind="numeric",
                        source="capital_flow",
                        field="net_inflow_main",
                        asof=ASOF,
                        value=2.00e8,
                    )
                ],
                supports="direction",
                rule_id="capital_flow_v1",
            ),
            # ② 编造数值：实际最后一日是 2.00e8
            Claim(
                statement="当日主力净流入 1.2 亿元",
                assertion=Assertion(
                    op="gt",
                    lhs=Expr(fn="last", field="net_inflow_main"),
                    rhs=1.0e8,
                    unit="CNY",
                ),
                evidence=[
                    Evidence(
                        kind="numeric",
                        source="capital_flow",
                        field="net_inflow_main",
                        asof=ASOF,
                        value=1.20e8,
                    )
                ],
                supports="confidence",
                rule_id=None,
            ),
            # ③ 口径错配：用季频累计财报支撑 5 日判断
            Claim(
                statement="营收持续增长，基本面支撑股价",
                assertion=Assertion(
                    op="gt",
                    lhs=Expr(fn="last", field="revenue"),
                    rhs=0.0,
                    unit="CNY",
                ),
                evidence=[
                    Evidence(
                        kind="numeric",
                        source="financials",
                        field="revenue",
                        asof=date(2026, 9, 30),
                        value=1.05e10,
                    )
                ],
                supports="direction",
                rule_id="earnings_growth_v1",
            ),
            # ④ 唯一一条站得住的 claim：引用定位正确，断言也成立
            Claim(
                statement="收盘价站上 10 元",
                assertion=Assertion(
                    op="gt",
                    lhs=Expr(fn="last", field="close"),
                    rhs=10.0,
                    unit="CNY",
                ),
                evidence=[
                    Evidence(
                        kind="text",
                        doc_id=DOC_ID,
                        span=[start, start + len(QUOTE)],
                        quote=QUOTE,
                    )
                ],
                supports="context",
                rule_id=None,
            ),
        ],
        invalidation="若明日主力资金净流出超过 2 亿元，本判断失效",
        data_gaps=[],
        methodology=["capital_flow_v1", "earnings_growth_v1"],
    )


def main() -> None:
    registry = Registry.load_builtin("cn_equity")
    verdict = build_verdict()

    print("Caliper · 四道闸示意")
    print(f"  基准日 {verdict.asof} · horizon={verdict.horizon} · direction={verdict.direction}")
    print(f"  Registry：{len(registry.fields)} 个字段 / {len(registry.rules)} 套方法论")
    print(f"  输入：{len(verdict.claims)} 条 claim，1 份文档\n")

    report = verify(
        verdict,
        registry=registry,
        view=MemoryView(),
        docs={DOC_ID: DOC_TEXT},
    )
    print(report.summary())

    print("\n" + "=" * 62)
    shadow = verify(
        verdict,
        registry=registry,
        view=MemoryView(),
        docs={DOC_ID: DOC_TEXT},
        shadow=True,
    )
    print(
        f"shadow 模式（只记录不拦截）：status={shadow.status.value}，"
        f"仍记录 {len(shadow.failures)} 条失败"
    )
    print(f"  规则命中：{sorted({f.rule_id for f in shadow.failures})}")
    print("上线前应先跑这个模式一周，看清误杀分布再逐条开 block。")


if __name__ == "__main__":
    main()
