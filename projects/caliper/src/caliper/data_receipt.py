"""数据收据（v0.15.0）：数据生产者对 bundle 本体的签名凭证。

caliper 的发布收据证明"这份结论过了闸"；数据收据证明"这份数据是谁、在什么时点、
以什么口径给出的"。两者串成收据链：

    数据生产者（tdx-data-kit / caliper.data.live）签数据收据
    → G9 开闸前先验数据收据（来源/时点/本体指纹/复权口径）
    → 发布收据把数据收据的指纹一并签入（剥离/替换都会被 verify-receipt 发现）

格式 ``data-receipt/v1``（与 tdx-data-kit 的 tdx_data/receipt.py 逐字节同规范，
两仓库用同一组黄金向量测试钉死，防止漂移）：

* 规范化 JSON：canonical.dumps（float  round 6 位、键排序、紧凑分隔符）
* bars_sha256 = sha256_json({"dates": [...], "bars": {...}})
* hmac = HMAC-SHA256(key, dumps(payload 去掉 hmac))

复权口径是收据的一等字段：``adjust``（none/qfq/hfq）与 ``adj_factor_available``。
没有复权因子时，跨日 pct 断言不可信——G2/F113 会凭**已验证的收据**拒开这类断言
（无收据时只有 F112 警示，因为"未声明"不等于"已证实未复权"）。
"""

from __future__ import annotations

import hashlib
import hmac
import os
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

from .canonical import dumps, sha256_json

DATA_RECEIPT_VERSION = "data-receipt/v1"

_TZ = ZoneInfo("Asia/Shanghai")


def bars_digest(dates: list, bars: dict) -> str:
    """数据本体指纹：日期轴 + 全部字段序列。与 SeriesView.digest() 同构。"""
    return sha256_json({"dates": list(dates), "bars": dict(bars)})


def sign(payload: dict, key: bytes) -> str:
    return hmac.new(key, dumps(payload).encode("utf-8"), hashlib.sha256).hexdigest()


def verify_hmac(receipt: dict, key: bytes) -> bool:
    payload = {k: v for k, v in receipt.items() if k != "hmac"}
    return hmac.compare_digest(str(receipt.get("hmac", "")), sign(payload, key))


def load_data_key() -> bytes | None:
    """数据收据密钥：专用 env 优先，回落到发布收据密钥。没有则返回 None。"""
    env = os.environ.get("CALIPER_DATA_KEY") or os.environ.get("CALIPER_HMAC_KEY")
    return env.encode("utf-8") if env else None


def make_data_receipt(
    bundle: dict,
    key: bytes,
    *,
    producer: str,
    producer_version: str = "",
    adjust: str = "none",
    adj_factor_available: bool = False,
    generated_at: str | None = None,
) -> dict[str, Any]:
    """对 bundle 本体签数据收据。adjust/adj_factor 由生产者如实声明。"""
    meta = bundle.get("meta") or {}
    payload = {
        "receipt_version": DATA_RECEIPT_VERSION,
        "producer": producer,
        "producer_version": producer_version,
        "symbol": str(meta.get("symbol", "")).strip(),
        "asof": str(meta.get("asof", "")),
        "generated_at": generated_at or datetime.now(_TZ).isoformat(timespec="seconds"),
        "source": list(meta.get("source") or []),
        "adjust": adjust,
        "adj_factor_available": bool(adj_factor_available),
        "bars_sha256": bars_digest(bundle.get("dates") or [], bundle.get("bars") or {}),
    }
    payload["hmac"] = sign(payload, key)
    return payload


def verify_data_receipt(
    receipt: dict,
    key: bytes,
    *,
    dates: list | None = None,
    bars: dict | None = None,
) -> list[str]:
    """验数据收据，返回问题代码列表（空 = 通过）。

    D802 hmac 无效 / D803 版本不支持 / D804 本体指纹不符。
    给了 dates/bars 才查本体指纹（调用方没有原始数据时只验签名）。
    """
    issues: list[str] = []
    if receipt.get("receipt_version") != DATA_RECEIPT_VERSION:
        issues.append("D803")
    if not verify_hmac(receipt, key):
        issues.append("D802")
    if dates is not None and bars is not None:
        if receipt.get("bars_sha256") != bars_digest(dates, bars):
            issues.append("D804")
    return issues