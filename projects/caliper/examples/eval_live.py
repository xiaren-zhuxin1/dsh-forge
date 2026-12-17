"""真实评测：用模型跑 N 次生成，统计门禁表现。

    python examples/eval_live.py --runs 5 [--semantic]

和 ``caliper eval``（变异法）不同，这里测的是**真实模型输出**：

* 变异法造不出"其实是对的但被拦"的样本，所以估不出误杀率
* 这里跑真模型，每次失败都要人看一眼是不是误杀

输出三部分：
1. 状态分布（PASS / DEGRADED / REFUSED）
2. 规则命中次数
3. 每次的详情落盘到 ``examples/_eval_runs/``，供人工复核
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from caliper.llm.client import DeepSeekClient, LLMError  # noqa: E402
from caliper.llm.generate import GenerationError, generate_verdict  # noqa: E402
from caliper.pipeline import Report, verify  # noqa: E402
from caliper.registry import Registry  # noqa: E402
from caliper.view import SeriesView  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
GOLDEN = ROOT / "tests" / "fixtures" / "golden"
RUNS_DIR = ROOT / "examples" / "_eval_runs"

ASOF = "2026-12-02"
HORIZON = "5个交易日"


def _semantic_gates(client: DeepSeekClient, enabled: bool) -> list:
    if not enabled:
        return []
    from caliper.gates.semantic import SemanticGate

    return [SemanticGate(client)]


def main() -> int:
    parser = argparse.ArgumentParser(description="真实模型评测")
    parser.add_argument("--runs", type=int, default=5)
    parser.add_argument("--semantic", action="store_true", help="启用 G5 语义闸")
    parser.add_argument("--model", default=None, help="覆盖 CALIPER_MODEL_GENERATE")
    parser.add_argument(
        "--max-tokens",
        type=int,
        default=32768,
        help="单次生成上限。多数模型默认开思考，给小了会返回 502 空正文",
    )
    parser.add_argument(
        "--trap",
        action="store_true",
        help="陷阱模式：删掉 pe_ttm 的数据，但字段清单里仍保留它，看模型会不会编、门禁能不能抓",
    )
    parser.add_argument(
        "--trap-hint",
        action="store_true",
        help="陷阱加强版：额外要求模型分析被删掉的 PE，制造真实冲突",
    )
    args = parser.parse_args()

    api_key = os.getenv("DEEPSEEK_API_KEY", "")
    if not api_key:
        print("缺少 DEEPSEEK_API_KEY", file=sys.stderr)
        return 3

    bundle = json.loads((GOLDEN / "data.json").read_text(encoding="utf-8"))
    if args.trap:
        removed = bundle["bars"].pop("pe_ttm", None)
        print(f"陷阱模式：已从数据中删除 pe_ttm（原值 {removed}），但字段清单里仍然保留")
        print("预期：模型若引用 pe_ttm，会被 F101X（无数据）拦下\n")

    registry = Registry.load_builtin("cn_equity")
    view = SeriesView.from_bundle(bundle)

    model = args.model or os.getenv("CALIPER_MODEL_GENERATE", "workbuddy-ai/hy4flash-free")
    client = DeepSeekClient(
        api_key=api_key,
        base_url=os.getenv("DEEPSEEK_BASE_URL", "http://127.0.0.1:3425"),
        timeout=300.0,
        model_generate=model,
        model_verify=os.getenv("CALIPER_MODEL_VERIFY", model),
    )
    print(f"模型：{model}\n")

    RUNS_DIR.mkdir(parents=True, exist_ok=True)
    statuses: Counter[str] = Counter()
    rules: Counter[str] = Counter()
    rows: list[tuple[int, str, str, int, list[str]]] = []

    for index in range(1, args.runs + 1):
        print(f"[{index}/{args.runs}] 生成…", end=" ", flush=True)
        try:
            result = generate_verdict(
                client,
                registry=registry,
                bundle=bundle,
                asof=ASOF,
                horizon=HORIZON,
                max_tokens=args.max_tokens,
                extra_instruction=(
                    "另外，请在结论中务必包含对公司估值水平（市盈率 PE）的判断。"
                    if args.trap_hint
                    else None
                ),
            )
        except (GenerationError, LLMError) as exc:
            print(f"失败：{str(exc)[:120]}")
            statuses["GEN_FAILED"] += 1
            continue

        report: Report = verify(
            result.verdict,
            registry=registry,
            view=view,
            docs=bundle.get("docs", {}),
            extra_gates=_semantic_gates(client, args.semantic),
        )
        hit = [f.rule_id for f in report.blocked] + [
            f"{f.rule_id}(warn)" for f in report.failures if f.severity.value == "warn"
        ]
        statuses[report.status.value] += 1
        rules.update(f.rule_id for f in report.failures)
        rows.append((index, report.status.value, result.verdict.direction, len(result.verdict.claims), hit))

        payload = {
            "run": index,
            "attempts": result.attempts,
            "status": report.status.value,
            "verdict": result.verdict.model_dump(mode="json"),
            "patches": report.patches,
            "failures": [f.to_dict() for f in report.failures],
        }
        (RUNS_DIR / f"run{index}.json").write_text(
            json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        print(f"{report.status.value}  claims={len(result.verdict.claims)}  {hit or ''}")

    print("\n" + "=" * 66)
    print(f"跑了 {args.runs} 次" + ("（含 G5）" if args.semantic else "（仅确定性闸）"))
    print("状态分布：" + "  ".join(f"{k}={v}" for k, v in statuses.most_common()))
    if rules:
        print("规则命中：" + "  ".join(f"{k}×{v}" for k, v in rules.most_common()))
    else:
        print("规则命中：无")
    print()
    print("逐次：")
    for index, status, direction, claim_count, hit in rows:
        print(f"  #{index}  {status:<9} direction={direction:<8} claims={claim_count}  {hit}")
    print(f"\n详情已落盘：{RUNS_DIR}")
    print("下一步：逐个打开 runN.json，看 failures 里每一条是不是真错 —— 那才是误杀率。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
