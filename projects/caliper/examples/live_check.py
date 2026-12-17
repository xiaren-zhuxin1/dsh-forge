"""真实端到端：模型生成结论 → 四道闸。

    export DEEPSEEK_API_KEY=...
    export DEEPSEEK_BASE_URL=http://127.0.0.1:3425
    export CALIPER_MODEL_GENERATE=workbuddy-ai/hy4flash-free
    python examples/live_check.py

走的是正式链路：``json_schema_strict(Verdict)`` 导出 schema、``llm/generate.py``
带结构重试、``pipeline.verify`` 过四道闸。
"""

from __future__ import annotations

import json
import os
import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from caliper.llm.client import DeepSeekClient, LLMError  # noqa: E402
from caliper.llm.generate import GenerationError, generate_verdict  # noqa: E402
from caliper.llm.repair import repair  # noqa: E402
from caliper.pipeline import Status, verify  # noqa: E402
from caliper.registry import Registry  # noqa: E402
from caliper.view import SeriesView  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
GOLDEN = ROOT / "tests" / "fixtures" / "golden"

ASOF = "2026-12-02"
HORIZON = "5个交易日"


def _semantic_gates(client: DeepSeekClient) -> list:
    """CALIPER_SEMANTIC=1 时启用 G5（方向一致性 + 反证），会多两次模型调用。"""
    if os.getenv("CALIPER_SEMANTIC") != "1":
        return []
    from caliper.gates.semantic import SemanticGate

    return [SemanticGate(client)]


def main() -> int:
    api_key = os.getenv("DEEPSEEK_API_KEY", "")
    if not api_key:
        print("缺少 DEEPSEEK_API_KEY", file=sys.stderr)
        return 3

    payload = json.loads((GOLDEN / "data.json").read_text(encoding="utf-8"))
    registry = Registry.load_builtin("cn_equity")
    client = DeepSeekClient(
        api_key=api_key,
        base_url=os.getenv("DEEPSEEK_BASE_URL", "http://127.0.0.1:3425"),
        timeout=300.0,
        model_generate=os.getenv("CALIPER_MODEL_GENERATE", "workbuddy-ai/hy4flash-free"),
        model_verify=os.getenv("CALIPER_MODEL_VERIFY", "workbuddy-ai/hy4flash-free"),
    )

    print("生成中…（该模型默认开思考，单次约 5–15 秒）")
    try:
        result = generate_verdict(
            client,
            registry=registry,
            bundle=payload,
            asof=ASOF,
            horizon=HORIZON,
        )
    except GenerationError as exc:
        print(f"生成失败：{exc}", file=sys.stderr)
        for index, error in enumerate(exc.errors, 1):
            print(f"  第 {index} 次：{error[:400]}", file=sys.stderr)
        return 2
    except LLMError as exc:
        print(f"调用失败：{exc}", file=sys.stderr)
        return 3

    verdict = result.verdict
    print(f"尝试 {result.attempts} 次" + ("（结构重试过）" if result.repaired else ""))
    if result.usage:
        detail = result.usage.get("completion_tokens_details") or {}
        print(
            f"tokens: prompt={result.usage.get('prompt_tokens')} "
            f"completion={result.usage.get('completion_tokens')} "
            f"(reasoning={detail.get('reasoning_tokens', 0)})"
        )

    print(
        f"\n模型结论：direction={verdict.direction} "
        f"confidence={verdict.confidence} horizon={verdict.horizon} "
        f"claims={len(verdict.claims)}"
    )
    for index, claim in enumerate(verdict.claims):
        print(f"  [{index}] {claim.statement}")

    report = verify(
        verdict,
        registry=registry,
        view=SeriesView.from_bundle(payload),
        docs=payload.get("docs", {}),
        extra_gates=_semantic_gates(client),
    )
    print("\n" + "=" * 62)
    print(report.summary())
    print("闸门执行：" + "  ".join(f"{r.gate}({r.checked})" for r in report.results))
    print("=" * 62)

    if report.status is Status.PASS:
        return 0

    print("\n尝试定向修复…")
    outcome = repair(
        client,
        verdict=verdict,
        report=report,
        registry=registry,
        bundle=payload,
        asof=ASOF,
        horizon=HORIZON,
    )
    for item in outcome.history:
        print(
            f"  第 {item.round} 轮：重写 claim{item.rewritten or '—'} "
            f"命中 {item.rules} → {item.status}"
        )
    if outcome.rejected:
        print(f"  修复被拒：{outcome.rejected}")
    print()
    print(outcome.report.summary())

    return 0 if outcome.report.status is Status.PASS else 1


if __name__ == "__main__":
    sys.exit(main())
