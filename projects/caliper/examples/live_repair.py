"""验证定向修复：喂一份「孤证大结论」，看能否修复。

    export DEEPSEEK_API_KEY=...
    export DEEPSEEK_BASE_URL=http://127.0.0.1:3425
    python examples/live_repair.py

手工构造一份结构合法、数字正确、但只有一条依据就下方向的结论 —— 会稳定触发 L202。
然后跑 repair，观察它是否靠**新增独立证据**修好，而不是靠改已有 claim 的 source 作弊。
"""

from __future__ import annotations

import json
import os
import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from caliper.llm.client import DeepSeekClient  # noqa: E402
from caliper.llm.repair import repair  # noqa: E402
from caliper.pipeline import Status, verify  # noqa: E402
from caliper.registry import Registry  # noqa: E402
from caliper.schema import Assertion, Claim, Evidence, Expr, Verdict  # noqa: E402
from caliper.view import SeriesView  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
GOLDEN = ROOT / "tests" / "fixtures" / "golden"

ASOF = "2026-12-02"
HORIZON = "5个交易日"


def build_thin_verdict() -> Verdict:
    """只有一条方向的依据 —— 典型的"孤证大结论"。"""
    return Verdict(
        symbol="sh603738",
        asof=date(2026, 12, 2),
        direction="bullish",
        confidence=0.6,
        horizon=HORIZON,
        claims=[
            Claim(
                statement="主力资金近三期合计净流入为正",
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
                        asof=date(2026, 12, 2),
                        value=2.0e8,
                    )
                ],
                supports="direction",
                rule_id="capital_flow_v1",
            )
        ],
        invalidation="若主力资金转为净流出超过 2 亿元，本判断失效",
        data_gaps=[],
        methodology=["capital_flow_v1"],
    )


def main() -> int:
    api_key = os.getenv("DEEPSEEK_API_KEY", "")
    if not api_key:
        print("缺少 DEEPSEEK_API_KEY", file=sys.stderr)
        return 3

    bundle = json.loads((GOLDEN / "data.json").read_text(encoding="utf-8"))
    registry = Registry.load_builtin("cn_equity")
    client = DeepSeekClient(
        api_key=api_key,
        base_url=os.getenv("DEEPSEEK_BASE_URL", "http://127.0.0.1:3425"),
        timeout=300.0,
        model_generate=os.getenv("CALIPER_MODEL_GENERATE", "workbuddy-ai/hy4flash-free"),
    )

    verdict = build_thin_verdict()
    view = SeriesView.from_bundle(bundle)

    report = verify(verdict, registry=registry, view=view, docs=bundle.get("docs", {}))
    print("【修复前】")
    print(report.summary())

    if report.status is Status.PASS:
        print("没有触发失败，无需修复")
        return 0

    print("\n修复中…")
    outcome = repair(
        client,
        verdict=verdict,
        report=report,
        registry=registry,
        bundle=bundle,
        asof=ASOF,
        horizon=HORIZON,
    )

    for item in outcome.history:
        print(
            f"  第 {item.round} 轮：重写 claim{item.rewritten or '—'} "
            f"命中 {item.rules} → {item.status}"
        )
        if item.error:
            print(f"    错误：{item.error}")
    if outcome.rejected:
        print(f"  修复被拒：{outcome.rejected}")

    print("\n【修复后】")
    print(outcome.report.summary())
    if outcome.verdict is not verdict:
        print(f"\n结论：{len(verdict.claims)} 条 claim → {len(outcome.verdict.claims)} 条")
        for index, claim in enumerate(outcome.verdict.claims):
            print(f"  [{index}] {claim.statement}")

    return 0 if outcome.report.status is Status.PASS else 1


if __name__ == "__main__":
    sys.exit(main())
