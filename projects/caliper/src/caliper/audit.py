"""拦截日志。

这是调规则的唯一依据 —— 没有日志，"门禁有效"就是一句无法证伪的话。
每条记录带 ``rule_set_version``，线上拦截率突变时能定位到是哪次规则变更。
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .pipeline import Report

#: 规则集版本。改动任何闸门的判定语义时递增，否则历史日志无法区分。
#: 1.1：P1 收紧 F106/F107/L202；P2 修复改为比较失败项集合而非失败数量。
RULE_SET_VERSION = "1.8"


def build_record(
    report: Report,
    *,
    rule_set_version: str = RULE_SET_VERSION,
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    record: dict[str, Any] = {
        "ts": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "rule_set_version": rule_set_version,
        "status": report.status.value,
        "symbol": report.verdict.symbol,
        "direction": report.verdict.direction,
        "confidence": report.verdict.confidence,
        "horizon_days": report.horizon_days,
        "gates": [
            {
                "gate": result.gate,
                "checked": result.checked,
                "failures": len(result.failures),
            }
            for result in report.results
        ],
        # 审计记录必须能还原“当时到底交了什么”，否则只剩一个 PASS/FAIL 标签。
        "claims": [
            claim.model_dump(mode="json") for claim in report.verdict.claims
        ],
        "assertions": list(report.assertions),
        "patches": list(report.patches),
        "claim_map": list(report.claim_map),
        "verdict": report.verdict.model_dump(mode="json"),
        "failures": [failure.to_dict() for failure in report.failures],
    }
    if extra:
        record.update(extra)
    return record


def append(path: str | Path, record: dict[str, Any]) -> None:
    """追加一行 JSONL。"""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(record, ensure_ascii=False) + "\n")
