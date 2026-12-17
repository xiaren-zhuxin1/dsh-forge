"""TDX 日线读取：32 字节/条，小端；价格单位分。"""
from __future__ import annotations

import zipfile
from pathlib import Path

import numpy as np

DTYPE = np.dtype([("date", "<u4"), ("o", "<u4"), ("h", "<u4"), ("l", "<u4"),
                  ("c", "<u4"), ("amt", "<f4"), ("v", "<u4"), ("r", "<u4")])


def default_zip() -> Path:
    import os
    env = os.environ.get("FGATE_TDX_ZIP")
    if env:
        return Path(env)
    for p in (Path("tdx_offline/data/hsjday.zip"),
              Path.home() / "Analysis/tdx_offline/data/hsjday.zip",
              Path.home() / "tdx_offline/data/hsjday.zip"):
        if p.exists():
            return p
    raise FileNotFoundError("找不到 hsjday.zip；设 FGATE_TDX_ZIP 或传 --tdx-zip")


def prefix(code: str) -> str:
    """交易所前缀。

    显式带前缀（sh000001 / sz399001）时原样保留 —— 指数码段与个股码段有重叠
    （000001 在 SH 是上证指数、在 SZ 是平安银行），只有调用方给的前缀能区分。
    """
    low = code.lower()
    if low.startswith(("sh", "sz")):
        return low[:2]
    if code.startswith(("6", "9", "000300")):
        return "sh"
    return "sz"


def bare(code: str) -> str:
    """去掉已带的交易所前缀，得到 6 位码。"""
    low = code.lower()
    return low[2:] if low.startswith(("sh", "sz")) else code


def is_index(code: str) -> bool:
    """指数判定：SH 000xxx / SZ 399xxx。

    个股与指数在同一个 zip 里同级同格式，只能靠码段区分：
    SH 60/68 是个股、000xxx 是指数；SZ 00/30 是个股、399xxx 是指数。
    """
    sym = prefix(code) + bare(code)
    if sym.startswith("sh"):
        return sym[2:].startswith("000")
    return sym[2:].startswith("399")


def load_days(zip_path: Path, codes: list[str]) -> dict[str, np.ndarray]:
    """按调用方给的 code 原样作键返回，避免前缀被剥掉后 ``.get(symbol)`` 落空。"""
    want = {prefix(c) + bare(c): c for c in codes}
    out: dict[str, np.ndarray] = {}
    with zipfile.ZipFile(zip_path) as z:
        for name in z.namelist():
            base = name.replace("\\", "/").split("/")[-1]
            if not base.endswith(".day"):
                continue
            sym = base[:-4].lower()
            code = want.get(sym)
            if code is None:
                continue
            b = z.read(name)
            out[code] = np.frombuffer(b, dtype=DTYPE)
    return out


def load_tail_all(zip_path: Path, tail: int = 30) -> dict[str, np.ndarray]:
    """只读每只 A 股最后 tail 根，用于横截面波动分位。"""
    out: dict[str, np.ndarray] = {}
    with zipfile.ZipFile(zip_path) as z:
        for name in z.namelist():
            base = name.replace("\\", "/").split("/")[-1]
            if not base.endswith(".day"):
                continue
            sym = base[:-4]
            if sym[:2] == "sh" and sym[2:4] not in ("60", "68"):
                continue
            if sym[:2] == "sz" and sym[2:4] not in ("00", "30"):
                continue
            if sym[:2] not in ("sh", "sz"):
                continue
            b = z.read(name)
            total = len(b) // 32
            if total < 25:
                continue
            n = min(total, tail)
            out[sym] = np.frombuffer(b[total * 32 - n * 32:], dtype=DTYPE)
    return out
