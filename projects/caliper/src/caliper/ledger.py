"""判决台账（v0.13.0）：把已发布结论存成可结算、可校准的记录。

Caliper 的门禁只回答"这份结论与给定数据/口径是否自洽"，不回答"这个判断后来
对不对"。台账补上后半段：

* **record**：把一份 PASS 的 verdict 落账（方向/置信度/周期/可执行失效条件）。
* **resolve**：到期后用新数据包结算——方向对错 + 失效谓词是否触发，全部确定性复算。
* **calibrate**：按 rule_id 与置信度分箱统计命中率 / Brier，回答"模型说 0.7 把握
  时，实际是不是七成对"。这是把"置信度"从修辞变成可追责数字的唯一办法。

设计约束：
* 结算只认确定性复算（``check_assertion`` / 收盘价比较），不调模型。
* 同一份 verdict 重复落账幂等（verdict_id 是契约核心的确定性指纹）。
* 未到期 / 缺基准日 / 缺收盘价 → 保持 open，绝不猜一个结果。
* no_call 不参与方向命中率（它本就不下方向赌注），单列计数。

存储用 JSONL（一行一条），无外部依赖、可 diff、可审计。结算时整文件重写。
"""

from __future__ import annotations

import json
from datetime import date, datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from .canonical import sha256_json
from .expr import EvalError, check_assertion
from .registry import Registry, parse_horizon
from .schema import Verdict
from .view import SeriesView

#: neutral 方向的"算对"带宽：|到期收益率| ≤ 2% 视为横盘命中。固定约定，写进文档。
NEUTRAL_BAND = 0.02

#: 置信度校准分箱边界（固定，避免分箱随数据漂移）。
CONFIDENCE_BINS = (0.0, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0)

_TZ = ZoneInfo("Asia/Shanghai")


def _now() -> str:
    return datetime.now(_TZ).isoformat(timespec="seconds")


def _load(path: Path) -> list[dict]:
    if not path.exists():
        return []
    records = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line:
            records.append(json.loads(line))
    return records


def _save(path: Path, records: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "".join(json.dumps(r, ensure_ascii=False, sort_keys=True) + "\n" for r in records),
        encoding="utf-8",
    )


def verdict_id(verdict: Verdict) -> str:
    """契约核心的确定性指纹：同标的/基准日/方向/置信度/周期/claims/失效式 → 同 id。"""
    core = {
        "symbol": verdict.symbol,
        "asof": verdict.asof.isoformat(),
        "direction": verdict.direction,
        "confidence": verdict.confidence,
        "horizon": verdict.horizon,
        "claims": verdict.model_dump(mode="json")["claims"],
        "invalidation_expr": (
            verdict.invalidation_expr.model_dump(mode="json")
            if verdict.invalidation_expr is not None else None
        ),
    }
    return sha256_json(core)


def _direction_rule_ids(verdict: Verdict) -> list[str]:
    return sorted({
        c.rule_id for c in verdict.claims
        if c.supports == "direction" and c.rule_id
    })


def record(
    verdict: Verdict,
    registry: Registry,
    ledger_path: str | Path,
    *,
    published_at: str | None = None,
) -> tuple[str, bool]:
    """把一份 verdict 落账。返回 (verdict_id, 是否新增)。

    幂等：同 id 已存在则不重复写。落账前做两项确定性前置检查：
    * horizon 必须可解析成交易日数（否则到期日无从计算）；
    * invalidation_expr 若存在，其引用字段必须已注册（否则结算无从复算）。
    """
    path = Path(ledger_path)
    horizon_days = parse_horizon(verdict.horizon)  # 不可解析 → 抛错，拒绝落账

    if verdict.invalidation_expr is not None:
        for expr in verdict.invalidation_expr.iter_exprs():
            for field in (expr.field, expr.denominator):
                if field and not registry.has_field(field):
                    raise ValueError(
                        f"invalidation_expr 引用未注册字段 {field!r}：结算时无法复算，拒绝落账"
                    )

    vid = verdict_id(verdict)
    records = _load(path)
    if any(r.get("verdict_id") == vid for r in records):
        return vid, False

    records.append({
        "verdict_id": vid,
        "symbol": verdict.symbol,
        "asof": verdict.asof.isoformat(),
        "horizon": verdict.horizon,
        "horizon_days": horizon_days,
        "direction": verdict.direction,
        "confidence": verdict.confidence,
        "rule_ids": _direction_rule_ids(verdict),
        "claims": verdict.model_dump(mode="json")["claims"],
        "invalidation_expr": (
            verdict.invalidation_expr.model_dump(mode="json")
            if verdict.invalidation_expr is not None else None
        ),
        "published_at": published_at or _now(),
        "status": "open",
        "outcome": None,
        "resolution": None,
    })
    _save(path, records)
    return vid, True


def _same_symbol(a: str, b: str) -> bool:
    from .receipt import _same_symbol as _same
    return _same(a, b)


def resolve(
    ledger_path: str | Path,
    bundle: dict,
    *,
    resolved_at: str | None = None,
) -> list[dict]:
    """用结算数据包结算所有到期的 open 记录，返回本次结算的记录列表。

    到期判定：基准日在结算日历中的下标 + horizon_days 仍在日历范围内。
    方向对错按到期收盘价相对基准日收盘价判定；invalidation_expr 触发优先记 invalidated。
    """
    path = Path(ledger_path)
    records = _load(path)
    view = SeriesView.from_bundle(bundle)
    dates = [date.fromisoformat(str(d)) for d in bundle["dates"]]
    meta_symbol = str((bundle.get("meta") or {}).get("symbol", "")).strip()
    stamp = resolved_at or _now()

    settled: list[dict] = []
    for rec in records:
        if rec.get("status") != "open":
            continue
        if not meta_symbol or not _same_symbol(rec["symbol"], meta_symbol):
            continue
        asof = date.fromisoformat(rec["asof"])
        if asof not in dates:
            continue  # 结算日历里没有基准日，无法定位
        idx = dates.index(asof)
        maturity = idx + int(rec["horizon_days"])
        if maturity >= len(dates):
            continue  # 未到期
        settle_date = dates[maturity]

        close_asof = view.series("close", asof, 1)
        close_settle = view.series("close", settle_date, 1)
        if not close_asof or not close_settle:
            continue  # 缺收盘价，无法结算
        c0, c1 = float(close_asof[-1]), float(close_settle[-1])
        if c0 == 0:
            continue
        return_pct = c1 / c0 - 1.0

        invalidation_triggered: bool | None = None
        if rec.get("invalidation_expr"):
            from .schema import Assertion
            expr = Assertion.model_validate(rec["invalidation_expr"])
            try:
                invalidation_triggered = bool(check_assertion(expr, view, settle_date)[0])
            except EvalError:
                invalidation_triggered = None  # 结算数据不足以判定失效式

        direction = rec["direction"]
        if invalidation_triggered is True:
            outcome = "invalidated"
        elif direction == "no_call":
            outcome = "no_call"
        elif direction == "bullish":
            outcome = "hit" if return_pct > 0 else "miss"
        elif direction == "bearish":
            outcome = "hit" if return_pct < 0 else "miss"
        else:  # neutral
            outcome = "hit" if abs(return_pct) <= NEUTRAL_BAND else "miss"

        rec["status"] = "resolved"
        rec["outcome"] = outcome
        rec["resolution"] = {
            "settle_date": settle_date.isoformat(),
            "close_asof": c0,
            "close_settle": c1,
            "return_pct": return_pct,
            "invalidation_triggered": invalidation_triggered,
            "resolved_at": stamp,
        }
        settled.append(rec)

    if settled:
        _save(path, records)
    return settled


def _bin_label(conf: float) -> str:
    for lo, hi in zip(CONFIDENCE_BINS, CONFIDENCE_BINS[1:]):
        if lo <= conf < hi or (hi == 1.0 and conf == 1.0):
            return f"[{lo:.1f},{hi:.1f})"
    return "[0.0,0.5)"


def calibrate(ledger_path: str | Path) -> dict[str, Any]:
    """统计已结算记录的方向命中率与 Brier（按置信度分箱 / 按 rule_id）。

    计入方向校准的样本：direction ∈ {bullish,bearish,neutral} 且 outcome ∈ {hit,miss,invalidated}。
    y=1 当且仅当 outcome=="hit"；invalidated 记 y=0（判断被失效，等同未命中）。
    no_call 不参与方向校准，单列计数。Brier = mean((confidence - y)^2)，越低越好。
    """
    records = _load(Path(ledger_path))
    resolved = [r for r in records if r.get("status") == "resolved"]
    directional = [
        r for r in resolved
        if r["direction"] in ("bullish", "bearish", "neutral")
        and r["outcome"] in ("hit", "miss", "invalidated")
    ]

    def _stats(rows: list[dict]) -> dict:
        n = len(rows)
        if n == 0:
            return {"n": 0, "hit_rate": None, "brier": None, "mean_confidence": None}
        ys = [1.0 if r["outcome"] == "hit" else 0.0 for r in rows]
        hits = sum(ys)
        brier = sum((r["confidence"] - y) ** 2 for r, y in zip(rows, ys)) / n
        return {
            "n": n,
            "hits": int(hits),
            "hit_rate": hits / n,
            "brier": brier,
            "mean_confidence": sum(r["confidence"] for r in rows) / n,
        }

    by_bin: dict[str, list[dict]] = {}
    for r in directional:
        by_bin.setdefault(_bin_label(r["confidence"]), []).append(r)

    by_rule: dict[str, list[dict]] = {}
    for r in directional:
        for rid in r.get("rule_ids") or []:
            by_rule.setdefault(rid, []).append(r)

    return {
        "total_records": len(records),
        "resolved": len(resolved),
        "open": sum(1 for r in records if r.get("status") == "open"),
        "no_call_resolved": sum(1 for r in resolved if r["outcome"] == "no_call"),
        "invalidated": sum(1 for r in resolved if r["outcome"] == "invalidated"),
        "directional": _stats(directional),
        "by_confidence_bin": {k: _stats(v) for k, v in sorted(by_bin.items())},
        "by_rule_id": {k: _stats(v) for k, v in sorted(by_rule.items())},
        "neutral_band": NEUTRAL_BAND,
    }