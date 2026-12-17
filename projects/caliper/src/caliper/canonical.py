"""规范化 JSON 与哈希：同一份数据必须得到同一个指纹。"""
from __future__ import annotations

import hashlib
import json
from typing import Any


def normalize(obj: Any) -> Any:
    if isinstance(obj, float):
        return round(obj, 6)
    if isinstance(obj, dict):
        return {str(k): normalize(v) for k, v in sorted(obj.items())}
    if isinstance(obj, (list, tuple)):
        return [normalize(x) for x in obj]
    return obj


def dumps(obj: Any) -> str:
    return json.dumps(normalize(obj), ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def sha256_json(obj: Any) -> str:
    return hashlib.sha256(dumps(obj).encode("utf-8")).hexdigest()


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def bundle_digest(bundle: dict) -> str:
    """对数据本体取指纹：dates / bars / docs + meta.symbol。

    meta 里的 symbol 必须进指纹：否则把 data.json 的标的改成另一只票，
    收据仍然验真——同一份数字就被洗成了另一只标的的"原始数据"。
    其余 meta（generated_at 等）不参与，避免每次构建都变指纹。
    """
    meta = bundle.get("meta")
    symbol = str(meta.get("symbol", "")).strip().lower() if isinstance(meta, dict) else ""
    return sha256_json({"symbol": symbol, "dates": bundle.get("dates"),
                        "bars": bundle.get("bars"), "docs": bundle.get("docs", {})})
