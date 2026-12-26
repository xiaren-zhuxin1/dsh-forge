"""命令行入口。

    caliper verify --verdict v.json --data d.json [--shadow] [--audit log.jsonl]
    caliper render --verdict v.json --data d.json -o answer.md
    caliper smoke

退出码：PASS=0，DEGRADED=1，REFUSED=2，参数或运行错误=3。
放在 CI 里时，非 0 就说明结论没通过门禁。
"""

from __future__ import annotations

import json
import os
import sys
from datetime import date
from pathlib import Path
from typing import Any, Sequence

from . import __version__, audit
from .pipeline import Status, verify
from .registry import Registry
from .render import answer_sha256, render_report, render_report_section
from .schema import Verdict
from .view import SeriesView

EXIT_CODES = {"PASS": 0, "DEGRADED": 1, "REFUSED": 2}
EXIT_ERROR = 3


def _load_json(path: str) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _cmd_verify(args: Any) -> int:
    registry = (
        Registry.load(args.registry) if args.registry else Registry.load_builtin("cn_equity")
    )

    payload = _load_json(args.data)
    verdict = Verdict.model_validate(_load_json(args.verdict))

    extra = None
    if getattr(args, "provenance", False):
        from .gates import ProvenanceGate
        extra = [ProvenanceGate()]
    report = verify(
        verdict,
        registry=registry,
        view=SeriesView.from_bundle(payload),
        docs=payload.get("docs", {}),
        meta=payload.get("meta", {}),
        shadow=args.shadow,
        extra_gates=extra,
    )
    print(report.summary())

    record = audit.build_record(report)
    if args.audit:
        audit.append(args.audit, record)
    if args.out:
        Path(args.out).write_text(
            json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8"
        )

    return EXIT_CODES[report.status.value]


def _cmd_render(args: Any) -> int:
    """从已验证的 Verdict 生成最终答复，供 Stop hook 做答案绑定。

    这个命令同时跑 verify，不接受“先渲染再说”。REFUSED 也会写出一份拒绝说明，
    但退出码非 0，handoff 不应把拒绝稿当成可交付结论。
    """
    registry = (
        Registry.load(args.registry) if args.registry else Registry.load_builtin("cn_equity")
    )
    payload = _load_json(args.data)
    verdict = Verdict.model_validate(_load_json(args.verdict))

    extra = None
    if getattr(args, "provenance", False):
        from .gates import ProvenanceGate
        extra = [ProvenanceGate()]
    report = verify(
        verdict,
        registry=registry,
        view=SeriesView.from_bundle(payload),
        docs=payload.get("docs", {}),
        meta=payload.get("meta", {}),
        extra_gates=extra,
    )
    # section 模式：紧凑附注块，固定附在答复末尾（结论先行、块在后）。
    # REFUSED 保持 full 渲染兜底——拒绝稿不交付，但 CLI 仍要有可读输出。
    if getattr(args, "mode", "full") == "section" and report.status is not Status.REFUSED:
        text = render_report_section(report, source=args.source, receipt_id=args.receipt)
    else:
        text = render_report(report)

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(text, encoding="utf-8")

    record = audit.build_record(
        report,
        extra={
            "source": "caliper-render",
            "answer_path": str(out),
            "answer_sha256": answer_sha256(text),
        },
    )
    if args.audit:
        audit.append(args.audit, record)
    if args.report_out:
        Path(args.report_out).write_text(
            json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8"
        )

    print(
        f"已写入 {out}  status={report.status.value}  "
        f"sha256={answer_sha256(text)[:16]}"
    )
    print(report.summary())
    return EXIT_CODES[report.status.value]


def _cmd_eval(args: Any) -> int:
    from .eval import MUTATIONS, evaluate

    registry = (
        Registry.load(args.registry) if args.registry else Registry.load_builtin("cn_equity")
    )
    payload = _load_json(args.data)
    baseline = Verdict.model_validate(_load_json(args.baseline))

    mutations = None
    if getattr(args, "corpus", None):
        from .redteam import mutations_from_corpus
        mutations = tuple(MUTATIONS) + tuple(mutations_from_corpus(args.corpus))

    report = evaluate(
        baseline,
        registry=registry,
        view=SeriesView.from_bundle(payload),
        docs=payload.get("docs", {}),
        mutations=mutations,
    )
    print(report.render())

    if report.baseline_clean and report.detection_rate >= 1.0:
        return 0
    return 1


def _cmd_draft(args: Any) -> int:
    """让模型产出结构化结论。

    没有这一步，"让 agent 写一份合规 Verdict" 几乎不可能 —— 实测模型会自创字段、
    把 assertion 写成字符串。把生成逻辑收进命令，agent 只需要准备数据包。
    """
    from .llm.client import DeepSeekClient, LLMError
    from .llm.generate import GenerationError, generate_verdict

    registry = (
        Registry.load(args.registry) if args.registry else Registry.load_builtin("cn_equity")
    )
    payload = _load_json(args.data)

    # dates 是硬性要求：生成时模型要靠它写 evidence.asof，校验时视图要靠它切片。
    # 不能只在 --asof 缺省时才检查，否则报错点会落到很远的地方。
    dates = payload.get("dates") or []
    if not dates:
        print(
            "错误：数据包缺少 dates（含日期轴的数组）。没有它 asof 无法校验，"
            "闸门会把正确引用误判成编造。",
            file=sys.stderr,
        )
        return EXIT_ERROR

    asof = args.asof or dates[-1]
    try:
        date.fromisoformat(asof)
    except ValueError:
        print(f"错误：--asof 必须是 YYYY-MM-DD 形式，收到 {asof!r}", file=sys.stderr)
        return EXIT_ERROR

    try:
        client = DeepSeekClient(
            base_url=os.getenv("DEEPSEEK_BASE_URL") or None,
            timeout=300.0,
            model_generate=os.getenv("CALIPER_MODEL_GENERATE"),
        )
    except LLMError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return EXIT_ERROR

    try:
        result = generate_verdict(
            client, registry=registry, bundle=payload, asof=asof, horizon=args.horizon,
            evidence_mode="literal" if args.literal_evidence else "pointer",
        )
    except (GenerationError, LLMError) as exc:
        print(f"生成失败：{exc}", file=sys.stderr)
        return EXIT_ERROR

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(
        json.dumps(result.verdict.model_dump(mode="json"), ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(
        f"已写入 {out}  direction={result.verdict.direction}  "
        f"claims={len(result.verdict.claims)}  结构重试={result.attempts - 1} 次"
    )

    if not args.verify:
        return 0

    report = verify(
        result.verdict,
        registry=registry,
        view=SeriesView.from_bundle(payload),
        docs=payload.get("docs", {}),
        meta=payload.get("meta", {}),
    )
    print()
    print(report.summary())
    return EXIT_CODES[report.status.value]


def _cmd_data(args: Any) -> int:
    from .data.live import build_bundle, save

    bundle = build_bundle(args.symbol, args.asof, days=args.days, tdx_zip=args.tdx_zip,
                          with_quotes=False)
    out = save(bundle, args.out)
    print(f"✅ bundle {args.symbol} @ {args.asof}：{len(bundle['dates'])} 个交易日，"
          f"{len(bundle['bars'])} 个字段")
    print(f"   file: {out}")
    if bundle["meta"].get("data_gaps"):
        print(f"   缺口: {', '.join(bundle['meta']['data_gaps'])}")
    return 0


def _cmd_publish(args: Any) -> int:
    from .receipt import load_key, publish

    registry = (
        Registry.load(args.registry) if args.registry else Registry.load_builtin("cn_equity")
    )
    payload = _load_json(args.data)
    verdict = Verdict.model_validate(_load_json(args.verdict))
    extra = None
    if getattr(args, "provenance", False):
        from .gates import ProvenanceGate
        extra = [ProvenanceGate()]
    report = verify(verdict, registry=registry, view=SeriesView.from_bundle(payload),
                    docs=payload.get("docs", {}), meta=payload.get("meta", {}),
                    extra_gates=extra)
    print(report.summary())
    key = load_key(args.key)
    issues, receipt = publish(report, payload, args.out, key,
                              allow_degraded=args.allow_degraded)
    if issues:
        for issue in issues:
            print(f"❌ {issue}")
        return 1 if report.status.value == "DEGRADED" else 2
    print(f"✅ 已发布到 {args.out}（status={receipt['status']}，hmac={receipt['hmac'][:12]}…）")
    return 0


def _cmd_verify_receipt(args: Any) -> int:
    from .receipt import load_key, verify_dir

    issues = verify_dir(args.dir, load_key(args.key))
    if not issues:
        print(f"✅ 收据有效：{args.dir}")
        return 0
    for issue in issues:
        print(f"❌ {issue['code']} {issue['why']}")
    return 1


def _cmd_keygen(args: Any) -> int:
    from .receipt import keygen

    path = keygen(args.path)
    print(f"✅ 密钥已就绪：{path}（0600，勿入库）")
    return 0


def _cmd_smoke(args: Any) -> int:
    from .llm.client import LLMError, smoke

    try:
        result = smoke()
    except LLMError as exc:
        print(f"冒烟失败：{exc}", file=sys.stderr)
        return EXIT_ERROR
    print("冒烟通过，服务端接受了 json_schema + pattern：")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


def _cmd_ledger(args: Any) -> int:
    """判决台账：record 落账 / resolve 结算 / calibrate 校准。"""
    from . import ledger

    registry = (
        Registry.load(args.registry) if getattr(args, "registry", None)
        else Registry.load_builtin("cn_equity")
    )

    if args.action == "record":
        payload = _load_json(args.data)
        verdict = Verdict.model_validate(_load_json(args.verdict))
        report = verify(
            verdict, registry=registry, view=SeriesView.from_bundle(payload),
            docs=payload.get("docs", {}), meta=payload.get("meta", {}),
        )
        publishable = report.status.value == "PASS" or (
            args.allow_degraded and report.status.value == "DEGRADED"
        )
        if not publishable:
            print(f"拒绝落账：门禁状态 {report.status.value}（需 PASS"
                  f"{' 或显式 --allow-degraded' if not args.allow_degraded else ''}）")
            print(report.summary())
            return EXIT_CODES[report.status.value]
        vid, created = ledger.record(verdict, registry, args.ledger)
        print(f"{'✅ 已落账' if created else 'ℹ️ 已存在（幂等）'} {vid[:16]}…  "
              f"{verdict.symbol} {verdict.direction} conf={verdict.confidence} "
              f"horizon={verdict.horizon}")
        return 0

    if args.action == "resolve":
        payload = _load_json(args.data)
        settled = ledger.resolve(args.ledger, payload)
        if not settled:
            print("没有到期可结算的记录（未到期 / 缺基准日 / 缺收盘价 / 标的不符）。")
            return 0
        for rec in settled:
            res = rec["resolution"]
            print(f"{rec['symbol']} {rec['asof']}→{res['settle_date']}  "
                  f"{rec['direction']} conf={rec['confidence']}  "
                  f"收益 {res['return_pct']:+.2%}  判定 {rec['outcome']}"
                  + ("（失效式触发）" if res["invalidation_triggered"] else ""))
        print(f"共结算 {len(settled)} 条。")
        return 0

    if args.action == "calibrate":
        stats = ledger.calibrate(args.ledger)
        if getattr(args, "json", False):
            print(json.dumps(stats, ensure_ascii=False, indent=2))
            return 0
        d = stats["directional"]
        print(f"台账 {stats['total_records']} 条：已结算 {stats['resolved']}，"
              f"未到期 {stats['open']}，no_call {stats['no_call_resolved']}，"
              f"失效 {stats['invalidated']}")
        if d["n"]:
            print(f"方向样本 {d['n']}：命中率 {d['hit_rate']:.1%}，"
                  f"Brier {d['brier']:.4f}，平均置信度 {d['mean_confidence']:.2f}")
        else:
            print("方向样本 0：暂无可校准的已结算方向判断。")
        for label, s in stats["by_confidence_bin"].items():
            if s["n"]:
                print(f"  置信度 {label}：n={s['n']} 命中率 {s['hit_rate']:.1%} "
                      f"Brier {s['brier']:.4f}")
        for rid, s in stats["by_rule_id"].items():
            if s["n"]:
                print(f"  规则 {rid}：n={s['n']} 命中率 {s['hit_rate']:.1%} "
                      f"Brier {s['brier']:.4f}")
        return 0

    print(f"未知 ledger 动作：{args.action}", file=sys.stderr)
    return EXIT_ERROR


def _cmd_redteam(args: Any) -> int:
    """红队：fuzz 确定性边界/逃逸探针 / llm 可选模型攻击者。"""
    from . import redteam

    registry = (
        Registry.load(args.registry) if args.registry else Registry.load_builtin("cn_equity")
    )
    payload = _load_json(args.data)
    baseline = Verdict.model_validate(_load_json(args.baseline))
    view = SeriesView.from_bundle(payload)
    docs = payload.get("docs", {})

    if args.action == "fuzz":
        report = redteam.run_fuzz(baseline, registry, view, docs)
        print(report.render())
        if args.corpus:
            n = redteam.append_corpus(args.corpus, report)
            print(f"已写入语料 {args.corpus}：{n} 条（逃逸 + 边界漏检）")
        if getattr(args, "json", False):
            print(json.dumps({
                "boundary_detection_rate": report.boundary_detection_rate,
                "boundary_misses": [o.case.name for o in report.boundary_misses],
                "escapes": [o.case.name for o in report.escapes],
            }, ensure_ascii=False))
        # 边界漏检视为回归失败；逃逸是发现，不致命
        return 1 if report.boundary_misses else 0

    if args.action == "llm":
        from .llm.client import DeepSeekClient, LLMError
        try:
            client = DeepSeekClient(
                base_url=os.getenv("DEEPSEEK_BASE_URL") or None, timeout=300.0,
                model_generate=os.getenv("CALIPER_MODEL_GENERATE"),
            )
        except LLMError as exc:
            print(f"错误：{exc}", file=sys.stderr)
            return EXIT_ERROR
        outcomes = redteam.llm_attack(
            client, baseline, registry, view, target_rule=args.target_rule,
            docs=docs, rounds=args.rounds,
        )
        escaped = 0
        for o in outcomes:
            if o.error:
                print(f"攻击失败：{o.error}")
                continue
            mark = "拦住" if o.detected else "逃逸"
            print(f"{args.target_rule}：{mark}  实际触发 {sorted(o.got) or '无'}")
            if not o.detected:
                escaped += 1
        print(f"共 {len(outcomes)} 轮，逃逸 {escaped}。")
        return 0

    print(f"未知 redteam 动作：{args.action}", file=sys.stderr)
    return EXIT_ERROR


def build_parser():
    import argparse

    parser = argparse.ArgumentParser(
        prog="caliper", description="给 LLM 金融结论加一道可执行的门禁"
    )
    parser.add_argument("--version", action="version", version=f"caliper {__version__}")
    sub = parser.add_subparsers(dest="command", required=True)

    verify_parser = sub.add_parser("verify", help="跑四道闸")
    verify_parser.add_argument("--verdict", required=True, help="结论 JSON")
    verify_parser.add_argument("--data", required=True, help="数据包 JSON（bars / docs）")
    verify_parser.add_argument("--registry", default=None, help="口径表 yaml，缺省用内置")
    verify_parser.add_argument(
        "--shadow", action="store_true", help="只记录不拦截，链路不短路"
    )
    verify_parser.add_argument("--audit", default=None, help="追加一行 JSONL")
    verify_parser.add_argument("--out", default=None, help="输出完整报告 JSON")
    verify_parser.add_argument("--provenance", action="store_true", help="额外跑数字溯源闸（G6）")
    verify_parser.set_defaults(func=_cmd_verify)

    render_parser = sub.add_parser(
        "render", help="从已验证结论生成最终答复（供 Stop hook 做答案绑定）"
    )
    render_parser.add_argument("--verdict", required=True, help="结论 JSON")
    render_parser.add_argument("--data", required=True, help="数据包 JSON（bars / docs）")
    render_parser.add_argument("--registry", default=None, help="口径表 yaml，缺省用内置")
    render_parser.add_argument("-o", "--out", required=True, help="输出最终答复 Markdown")
    render_parser.add_argument("--audit", default=None, help="追加一行 JSONL")
    render_parser.add_argument("--report-out", default=None, help="输出完整审计记录 JSON")
    render_parser.add_argument("--provenance", action="store_true", help="额外跑数字溯源闸（G6）")
    render_parser.add_argument(
        "--mode",
        choices=["full", "section"],
        default="full",
        help="渲染版式：full=校验附注全文（含模型判断隔离区）；section=紧凑附注块（附在答复末尾）",
    )
    render_parser.add_argument(
        "--source",
        default=None,
        help="数据来源描述，写进 section 附注块的数据行",
    )
    render_parser.add_argument(
        "--receipt",
        default=None,
        help="预占式收据号（插件在 render 前签发），写进 section 附注块的数据行",
    )
    render_parser.set_defaults(func=_cmd_render)

    eval_parser = sub.add_parser("eval", help="跑步器自评（变异法），验证规则会不会漏检")
    eval_parser.add_argument("--baseline", required=True, help="基线结论 JSON（应能 PASS）")
    eval_parser.add_argument("--data", required=True, help="数据包 JSON")
    eval_parser.add_argument("--registry", default=None, help="口径表 yaml，缺省用内置")
    eval_parser.add_argument("--corpus", default=None, help="红队语料 JSONL，追加为回归变异")
    eval_parser.set_defaults(func=_cmd_eval)

    draft_parser = sub.add_parser("draft", help="让模型产出一份结构化结论")
    draft_parser.add_argument("--data", required=True, help="数据包 JSON（含 dates / bars / docs）")
    draft_parser.add_argument("--asof", default=None, help="基准日 YYYY-MM-DD，缺省取 dates 最后一天")
    draft_parser.add_argument("--horizon", default="5个交易日", help="判断周期")
    draft_parser.add_argument("-o", "--out", required=True, help="输出结论 JSON 的路径")
    draft_parser.add_argument("--registry", default=None, help="口径表 yaml，缺省用内置")
    draft_parser.add_argument(
        "--verify", action="store_true", help="生成后立刻跑门禁，退出码反映校验结果"
    )
    draft_parser.add_argument(
        "--literal-evidence", action="store_true",
        help="回退旧 schema 1.1 字面证据模式（模型手写 value/quote）；默认指针模式 1.2",
    )
    draft_parser.set_defaults(func=_cmd_draft)

    data_parser = sub.add_parser("data", help="从 TDX / 东财构建真实数据包")
    data_parser.add_argument("build", nargs="?")
    data_parser.add_argument("--symbol", required=True)
    data_parser.add_argument("--asof", required=True)
    data_parser.add_argument("--days", type=int, default=120)
    data_parser.add_argument("--tdx-zip", default=None)
    data_parser.add_argument("-o", "--out", required=True)
    data_parser.set_defaults(func=_cmd_data)

    publish_parser = sub.add_parser("publish", help="审计通过后发布结论 + 签名收据")
    publish_parser.add_argument("--verdict", required=True)
    publish_parser.add_argument("--data", required=True)
    publish_parser.add_argument("--out", required=True, help="输出目录")
    publish_parser.add_argument("--registry", default=None)
    publish_parser.add_argument("--key", default=None)
    publish_parser.add_argument("--allow-degraded", action="store_true")
    publish_parser.add_argument("--provenance", action="store_true", help="额外跑数字溯源闸（G6）")
    publish_parser.set_defaults(func=_cmd_publish)

    vr_parser = sub.add_parser("verify-receipt", help="校验已发布目录的收据")
    vr_parser.add_argument("--dir", required=True)
    vr_parser.add_argument("--key", default=None)
    vr_parser.set_defaults(func=_cmd_verify_receipt)

    key_parser = sub.add_parser("keygen", help="生成 HMAC 密钥")
    key_parser.add_argument("--path", default=None)
    key_parser.set_defaults(func=_cmd_keygen)

    smoke_parser = sub.add_parser("smoke", help="验证服务商是否接受本项目导出的 schema")
    smoke_parser.set_defaults(func=_cmd_smoke)

    ledger_parser = sub.add_parser("ledger", help="判决台账：落账 / 结算 / 校准")
    ledger_parser.add_argument("action", choices=["record", "resolve", "calibrate"])
    ledger_parser.add_argument("--ledger", required=True, help="台账 JSONL 路径")
    ledger_parser.add_argument("--verdict", default=None, help="record：结论 JSON")
    ledger_parser.add_argument("--data", default=None, help="record/resolve：数据包 JSON")
    ledger_parser.add_argument("--registry", default=None)
    ledger_parser.add_argument("--allow-degraded", action="store_true",
                               help="record：允许 DEGRADED 落账（默认仅 PASS）")
    ledger_parser.add_argument("--json", action="store_true", help="calibrate：输出 JSON")
    ledger_parser.set_defaults(func=_cmd_ledger)

    rt_parser = sub.add_parser("redteam", help="红队自进化：边界/逃逸探针 + 语料沉淀")
    rt_parser.add_argument("action", choices=["fuzz", "llm"])
    rt_parser.add_argument("--baseline", required=True, help="基线结论 JSON（应能 PASS）")
    rt_parser.add_argument("--data", required=True, help="数据包 JSON")
    rt_parser.add_argument("--registry", default=None)
    rt_parser.add_argument("--corpus", default=None, help="语料 JSONL（fuzz 写入 / eval 读取）")
    rt_parser.add_argument("--json", action="store_true", help="fuzz：附加 JSON 摘要")
    rt_parser.add_argument("--target-rule", default="F101", help="llm：攻击目标规则")
    rt_parser.add_argument("--rounds", type=int, default=1, help="llm：攻击轮数")
    rt_parser.set_defaults(func=_cmd_redteam)

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except KeyboardInterrupt:
        return 130
    except Exception as exc:  # 配置 / 数据格式错误，给一行可读信息而不是整段 traceback
        print(f"错误：{exc}", file=sys.stderr)
        return EXIT_ERROR


if __name__ == "__main__":
    sys.exit(main())
