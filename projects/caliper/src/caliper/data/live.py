"""把真实行情/财报/估值冻结成 caliper 的 data bundle。

输出与 ``caliper.view.SeriesView`` 完全兼容：``{"dates": [...], "bars": {...}, "docs": {}}``。
字段名与单位严格对齐 ``src/caliper/data/cn_equity.yaml``：

* 价格/市值：元；成交量：股；百分比：小数（29% → 0.29）
* 财务为**年内累计**，按公告日 ``NOTICE_DATE`` 做 point-in-time 填充，避免未来函数
* PE 分位剔除负 PE；字段缺口写进 ``meta.data_gaps``

这个模块是 financial-gate 合并进来的核心资产：caliper 原来只有输入数据包，
没有从 TDX / 东财 / 腾讯拉真实数据的能力。
"""
from __future__ import annotations

from bisect import bisect_right
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np

from .resolvers import eastmoney, tdx, tencent

_DEFAULT_DAYS = 120


def _rolling_mean(values: np.ndarray, window: int) -> np.ndarray:
    out = np.full(len(values), np.nan)
    for i in range(window - 1, len(values)):
        out[i] = float(np.mean(values[i - window + 1:i + 1]))
    return out


def _ffill(calendar: list[str], mapping: dict[str, float]) -> list[float]:
    out: list[float] = []
    last: float | None = None
    for day in calendar:
        if day in mapping:
            last = mapping[day]
        out.append(float(last) if last is not None else float("nan"))
    return out


def _valuation_rows(code: str, asof: str) -> list[dict]:
    rows = eastmoney.get("RPT_VALUEANALYSIS_DET", f'(SECURITY_CODE="{code}")',
                         sort="TRADE_DATE", n=1000, pages=2)
    return [r for r in rows if r["TRADE_DATE"][:10] <= asof]


def _financial_rows(code: str) -> list[dict]:
    suffix = f'{code}.SH' if code.startswith("6") else f'{code}.SZ'
    rows = eastmoney.get("RPT_F10_FINANCE_MAINFINADATA", f'(SECUCODE="{suffix}")', n=32)
    rows = [r for r in rows if r.get("NOTICE_DATE")]
    rows.sort(key=lambda r: r["NOTICE_DATE"])
    return rows


def _financial_series(code: str, calendar: list[str]) -> tuple[dict[str, list[float]], list[str]]:
    rows = _financial_rows(code)
    gaps: list[str] = []
    if not rows:
        return {}, ["revenue", "net_profit", "gross_margin", "net_margin", "roe", "eps"]

    # 每条报告期算同比：找上年同月同日
    by_period = {r["REPORT_DATE"][:10]: r for r in rows}
    def yoy(row, field):
        key = row["REPORT_DATE"][5:10]
        prev = by_period.get(f"{int(row['REPORT_DATE'][:4]) - 1}-{key}")
        if not prev or prev.get(field) in (None, 0):
            return None
        base = float(prev[field])
        if base <= 0:
            return None
        return float(row[field]) / base - 1

    notices = [r["NOTICE_DATE"][:10] for r in rows]
    fields = {
        "revenue": lambda r: float(r["TOTALOPERATEREVE"] or 0),
        "revenue_yoy": lambda r: yoy(r, "TOTALOPERATEREVE"),
        "net_profit": lambda r: float(r["PARENTNETPROFIT"] or 0),
        "net_profit_yoy": lambda r: yoy(r, "PARENTNETPROFIT"),
        "net_profit_deducted": lambda r: float(r["KCFJCXSYJLR"] or 0),
        "gross_margin": lambda r: float(r["XSMLL"] or 0) / 100,
        "net_margin": lambda r: float(r["XSJLL"] or 0) / 100,
        "roe": lambda r: float(r["ROEJQ"] or 0) / 100,
        "eps": lambda r: float(r["EPSJB"] or 0),
    }
    out: dict[str, list[float]] = {}
    for name, getter in fields.items():
        values: list[float] = []
        missing = False
        for day in calendar:
            idx = bisect_right(notices, day) - 1
            if idx < 0:
                missing = True
                break
            value = getter(rows[idx])
            if value is None:
                missing = True
                break
            values.append(float(value))
        if missing:
            gaps.append(name)
        else:
            out[name] = values
    return out, gaps


def build_bundle(symbol: str, asof: str, days: int = _DEFAULT_DAYS,
                 tdx_zip: Path | None = None, with_quotes: bool = False) -> dict:
    as_int = int(asof.replace("-", ""))
    zp = Path(tdx_zip) if tdx_zip else tdx.default_zip()
    bars = tdx.load_days(zp, [symbol]).get(symbol)
    if bars is None:
        raise ValueError(f"离线包没有 {symbol}")
    bars = bars[bars["date"] <= as_int]
    if len(bars) == 0 or int(bars["date"][-1]) != as_int:
        last = int(bars["date"][-1]) if len(bars) else "empty"
        last_iso = f"{str(last)[:4]}-{str(last)[4:6]}-{str(last)[6:]}" if last != "empty" else "empty"
        # 报错要直接回答模型的问题："为什么基准日只能是 12-04"——
        # 数据链路（TDX 离线日线）最新到 last，盘中/未来日期没有可复算源。
        # 实测 session-be1c79a8：模型花了 31 步自己探链路才得出这个结论，
        # 一句话写进报错可以省掉整段探查。
        raise ValueError(
            f"{symbol} 日线最后一根是 {last_iso}，不是请求的 {asof}。"
            f"本数据链路（TDX 离线日线 + 东财估值）只覆盖已收盘的完整交易日，"
            f"盘中/非交易日没有可复算的数据源——请把 asof 改为 {last_iso}，"
            f"或用 no_call verdict + 盘中快照落盘（outputs/raw/）回答盘中问题"
        )

    dates_all = [str(int(d)) for d in bars["date"]]
    calendar = [f"{d[:4]}-{d[4:6]}-{d[6:]}" for d in dates_all[-days:]]
    n = len(calendar)

    close = bars["c"] / 100.0
    open_ = bars["o"] / 100.0
    high = bars["h"] / 100.0
    low = bars["l"] / 100.0
    volume = bars["v"].astype(float)                  # TDX 日线 v 已是股
    amount = bars["amt"].astype(float)                 # 元
    pre_close = np.concatenate([[close[0]], close[:-1]])
    pct_chg = close / pre_close - 1

    kind = "index" if tdx.is_index(symbol) else "equity"
    # 指数的点位/均线在口径表里是独立字段（unit=point），不能复用个股的
    # close / ma20（unit=CNY）—— F103 会按口径表直接判单位不符。
    px = "index_" if kind == "index" else ""

    out_bars: dict[str, list[float]] = {
        f"{px}close": [float(x) for x in close[-n:]],
        f"{px}open": [float(x) for x in open_[-n:]],
        f"{px}high": [float(x) for x in high[-n:]],
        f"{px}low": [float(x) for x in low[-n:]],
        f"{px}pct_chg": [float(x) for x in pct_chg[-n:]],
    }
    if kind != "index":
        out_bars["pre_close"] = [float(x) for x in pre_close[-n:]]
    out_bars["volume"] = [float(x) for x in volume[-n:]]
    out_bars["amount"] = [float(x) for x in amount[-n:]]
    for window in (5, 10, 20, 60):
        if len(close) >= window:
            ma = _rolling_mean(close, window)
            if not np.isnan(ma[-n:]).any():
                out_bars[f"{px}ma{window}"] = [float(x) for x in ma[-n:]]
    vma5 = _rolling_mean(volume, 5)
    if not np.isnan(vma5[-n:]).any():
        out_bars[f"{px}vol_ma5"] = [float(x) for x in vma5[-n:]]

    gaps: list[str] = []
    if kind == "index":
        gaps.append("vwap")
    else:
        with np.errstate(divide="ignore", invalid="ignore"):
            vwap = np.where(volume > 0, amount / volume, close)
        out_bars["vwap"] = [float(x) for x in vwap[-n:]]
    # 估值：按交易日填充
    if kind == "index":
        # 指数没有市盈率 / 财务 / 股本，这些字段一律记缺口，不去东财空跑。
        gaps += ["pe_ttm", "pb", "total_mv", "circ_mv", "ps_ttm", "pe_percentile_5y",
                 "turnover_rate", "revenue", "revenue_yoy", "net_profit", "net_profit_yoy",
                 "net_profit_deducted", "gross_margin", "net_margin", "roe", "eps"]
    else:
        vals = _valuation_rows(symbol, asof)
        if vals:
            by_date = {r["TRADE_DATE"][:10]: r for r in vals}
            out_bars["pe_ttm"] = _ffill(calendar, {d: float(r["PE_TTM"]) for d, r in by_date.items() if r.get("PE_TTM") is not None})
            out_bars["pb"] = _ffill(calendar, {d: float(r["PB_MRQ"]) for d, r in by_date.items() if r.get("PB_MRQ") is not None})
            out_bars["total_mv"] = _ffill(calendar, {d: float(r["TOTAL_MARKET_CAP"]) for d, r in by_date.items() if r.get("TOTAL_MARKET_CAP") is not None})
            out_bars["circ_mv"] = _ffill(calendar, {d: float(r["NOTLIMITED_MARKETCAP_A"]) for d, r in by_date.items() if r.get("NOTLIMITED_MARKETCAP_A") is not None})
            out_bars["ps_ttm"] = _ffill(calendar, {d: float(r["PS_TTM"]) for d, r in by_date.items() if r.get("PS_TTM") is not None})
            # 换手率：成交量 / 流通股本（最近一期流通股本，近似）
            free = next((float(r["FREE_SHARES_A"]) for r in vals if r.get("FREE_SHARES_A")), None)
            if free:
                out_bars["turnover_rate"] = [v / free for v in out_bars["volume"]]
            # PE 分位：逐日、剔除负 PE、窗口 1215
            asc = sorted(vals, key=lambda r: r["TRADE_DATE"])
            pe_hist = [(r["TRADE_DATE"][:10], float(r["PE_TTM"])) for r in asc if r.get("PE_TTM") and r["PE_TTM"] > 0]
            pct_series: list[float] = []
            for day in calendar:
                hist = [p for d, p in pe_hist if d <= day][-1215:]
                cur = next((p for d, p in reversed(pe_hist) if d <= day), None)
                pct_series.append((sum(1 for p in hist if p < cur) / len(hist)) if hist and cur else float("nan"))
            if not any(np.isnan(pct_series)):
                out_bars["pe_percentile_5y"] = pct_series
            else:
                gaps.append("pe_percentile_5y")
        else:
            gaps += ["pe_ttm", "pb", "total_mv", "pe_percentile_5y"]

        fin, fin_gaps = _financial_series(symbol, calendar)
        out_bars.update(fin)
        gaps += fin_gaps

    # 已知缺口：现有免费源拿不到历史资金流/北向/现金流/负债率
    gaps += [g for g in ("net_inflow_main", "net_inflow_super", "northbound_net",
                         "operating_cash_flow", "debt_ratio", "dv_ratio") if g not in out_bars]

    quote = None
    if with_quotes:
        try:
            quote = tencent.quotes([symbol]).get(symbol)
        except Exception:
            gaps.append("tencent_quote")
        if quote is None and "tencent_quote" not in gaps:
            gaps.append("tencent_quote")

    doc: dict = {"symbol": symbol, "asof": asof, "days": n,
                 "kind": kind,
                 "source": ["tdx"] + ([] if kind == "index" else ["eastmoney"]) + (["tencent"] if quote else []),
                 "generated_at": datetime.now(ZoneInfo("Asia/Shanghai")).isoformat(timespec="seconds"),
                 # tdx 离线包是不复权价。显式声明，让 G2/F112 能对跨除权日的
                 # pct 断言给出确定性警示（没有复权因子，定位不了除权日）。
                 "adjust": "none",
                 "data_gaps": sorted(set(gaps))}
    if quote:
        doc["quote"] = quote
    bundle = {"dates": calendar, "bars": out_bars, "docs": {}, "meta": doc}
    return sign_bundle(bundle)


def sign_bundle(bundle: dict) -> dict:
    """数据收据链：有密钥就对本体签名（来源/时点/指纹/复权口径）。

    tdx 离线包是不复权价且无复权因子——如实声明，让 G2/F113 能凭签名拒绝
    跨除权日的 pct 断言。没有密钥时不签（G9 会 WARN D800，不假装可信）。
    """
    from ..data_receipt import load_data_key, make_data_receipt
    key = load_data_key()
    if key:
        from .. import __version__
        bundle["meta"]["data_receipt"] = make_data_receipt(
            bundle, key, producer="caliper.data.live", producer_version=__version__,
            adjust="none", adj_factor_available=False,
        )
    return bundle


def save(bundle: dict, path: str | Path) -> Path:
    import json
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(bundle, ensure_ascii=False, indent=1), encoding="utf-8")
    return p
