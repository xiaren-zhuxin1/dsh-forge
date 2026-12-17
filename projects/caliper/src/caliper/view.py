"""数据视图的标准实现。

## 为什么数据必须带日期轴

最初版本的数据包只有值序列（``{"close": [10.0, 10.2, ...]}``），视图实现直接取末尾 n 条、
忽略 ``end`` 参数。这在真实场景下会造成**系统性误杀**：

模型写 ``net_inflow_main @ 2026-11-30 = 1e8``，视图却返回序列最后一条 ``2e8``，
于是判为"编造"——但模型其实是对的。

只要 evidence 带日期（它必须带），视图就必须能按日期切片。否则 G2 的取值校验全是假阳性。

## 包结构

    {
      "dates": ["2026-11-26", "2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02"],
      "bars": {
        "close":           [10.0, 10.2, 10.1, 10.4, 10.6],   # 5 期，对齐全部 dates
        "net_inflow_main": [1e8, -5e7, 2e8]                  # 3 期，与 dates 末尾对齐
      },
      "docs": {"ann_20261201": "..."}
    }

短于 ``dates`` 的字段按**末尾对齐**——它们都是"最近 n 期"。这条约定必须写在数据契约里，
不能让每个调用方各猜一套。
"""

from __future__ import annotations

from datetime import date
from typing import Any, Mapping, Sequence


def _to_date(value: Any) -> date:
    if isinstance(value, date):
        return value
    return date.fromisoformat(str(value))


class SeriesView:
    """按交易日历对齐的 :class:`caliper.expr.DataView` 实现。"""

    def __init__(self, dates: Sequence[Any], bars: Mapping[str, Sequence[float]]) -> None:
        calendar = [_to_date(item) for item in dates]
        if not calendar:
            raise ValueError("dates 不能为空 —— 没有日期轴就无法按 asof 取数")

        # 乱序不会报错，只会让 asof 过滤静默给出错误结果 —— 这类安静的错误最难查
        if any(left >= right for left, right in zip(calendar, calendar[1:])):
            raise ValueError("dates 必须严格递增且无重复，实际顺序有误")

        self._calendar = calendar

        self._series: dict[str, list[tuple[date, float]]] = {}
        for field, values in bars.items():
            if len(values) > len(calendar):
                raise ValueError(
                    f"字段 {field} 有 {len(values)} 个值，超过日期轴长度 {len(calendar)}"
                )
            aligned = list(zip(calendar[-len(values) :], values, strict=True))
            self._series[field] = aligned

    @classmethod
    def from_bundle(cls, bundle: Mapping[str, Any]) -> SeriesView:
        dates = bundle.get("dates")
        bars = bundle.get("bars") or {}
        if dates is None:
            raise ValueError(
                "数据包缺少 dates。没有日期轴，evidence 里的 asof 无法校验，"
                "闸门会把正确引用误判为编造"
            )
        return cls(dates, bars)

    def series(self, field: str, end: date, n: int) -> list[float]:
        rows = self._series.get(field)
        if not rows:
            return []
        return [value for day, value in rows if day <= end][-n:]

    def has_date(self, day: date) -> bool:
        """``day`` 是否在这个日历里（即是否为交易日）。

        不在日历里的日期会被 ``series`` 静默回退到之前最近一期 —— 这个检查用来
        把这种回退暴露出来，否则模型写一个周日也能"取到"周五的数据并通过校验。
        """
        return day in self._calendar

    def digest(self) -> str:
        """数据本体指纹：与 data_receipt.bars_digest(bundle) 同构。

        G9 用它核对数据收据签的是不是眼前这份数据——收据再真，签的不是
        这份数据也等于没有收据。
        """
        from .canonical import sha256_json
        return sha256_json({
            "dates": [d.isoformat() for d in self._calendar],
            "bars": {f: [v for _, v in rows] for f, rows in self._series.items()},
        })

    @property
    def calendar_range(self) -> tuple[date, date]:
        """日历覆盖的起止日期。

        用来区分"覆盖范围内的非交易日"（真 F110）与"早于/晚于覆盖范围"
        （数据窗口问题，不是交易日问题）——短历史字段（季频财报）的
        evidence.asof 常早于日线窗口，不能误报成"非交易日"。
        """
        return self._calendar[0], self._calendar[-1]

    @property
    def fields(self) -> set[str]:
        return set(self._series)


class MappingView:
    """测试用的简化视图：只按末尾 n 条取，不看日期。

    只应在"数据本身没有日期概念"的单元测试里使用。生产代码用 :class:`SeriesView`。
    """

    def __init__(self, bars: Mapping[str, Sequence[float]]) -> None:
        self._bars = dict(bars)

    def series(self, field: str, end: date, n: int) -> list[float]:
        values = self._bars.get(field)
        return [] if values is None else list(values[-n:])
