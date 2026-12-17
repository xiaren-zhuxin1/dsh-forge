"""腾讯行情快照：GBK；只用数字字段。"""
from __future__ import annotations

import urllib.request

from .tdx import prefix


def quotes(codes: list[str], timeout: int = 20) -> dict[str, dict]:
    syms = ",".join(prefix(c) + c for c in codes)
    req = urllib.request.Request(f"https://qt.gtimg.cn/q={syms}",
                                 headers={"User-Agent": "Mozilla/5.0"})
    body = urllib.request.urlopen(req, timeout=timeout).read().decode("gbk", "ignore")
    out = {}
    for line in body.splitlines():
        f = line.split("~")
        if len(f) < 50:
            continue
        try:
            price = float(f[3])
            out[f[2]] = {"price": price, "chg": float(f[32]), "amt": float(f[37]) / 1e4,
                         "turn": float(f[38]), "pe": float(f[39]), "pb": float(f[46]),
                         "mcap": float(f[45]), "buy1_amt": float(f[10]) * 100 * price / 1e8,
                         "sell1_amt": float(f[20]) * 100 * price / 1e8}
        except (ValueError, IndexError):
            continue
    return out
