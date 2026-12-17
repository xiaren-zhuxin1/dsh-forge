"""数据视图测试。

这里守的是一条不变量：**视图必须按 asof 切片**。
忽略日期直接取末尾 n 条，会让所有带日期的引用被误判为编造 —— 这是实际踩过的坑。
"""

from __future__ import annotations

from datetime import date

import pytest

from caliper.view import MappingView, SeriesView

DATES = ["2026-11-26", "2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02"]


class TestSeriesView:
    def test_slices_by_asof(self):
        view = SeriesView(DATES, {"close": [1.0, 2.0, 3.0, 4.0, 5.0]})
        assert view.series("close", date(2026, 11, 30), 1) == [3.0]
        assert view.series("close", date(2026, 11, 27), 2) == [1.0, 2.0]
        assert view.series("close", date(2026, 12, 2), 3) == [3.0, 4.0, 5.0]

    def test_returns_empty_before_first_date(self):
        view = SeriesView(DATES, {"close": [1.0, 2.0, 3.0, 4.0, 5.0]})
        assert view.series("close", date(2026, 1, 1), 1) == []

    def test_unknown_field_returns_empty(self):
        view = SeriesView(DATES, {"close": [1.0]})
        assert view.series("magic", date(2026, 12, 2), 1) == []

    def test_short_series_aligns_to_tail(self):
        """只有 3 个值时应与日期轴末尾对齐，而不是开头。"""
        view = SeriesView(DATES, {"flow": [10.0, 20.0, 30.0]})
        assert view.series("flow", date(2026, 11, 30), 1) == [10.0]
        assert view.series("flow", date(2026, 12, 2), 1) == [30.0]
        # 11-27 早于该字段首个对齐日，应取不到
        assert view.series("flow", date(2026, 11, 27), 1) == []

    def test_overlong_series_is_rejected(self):
        with pytest.raises(ValueError, match="超过日期轴"):
            SeriesView(DATES, {"close": [1.0, 2.0, 3.0, 4.0, 5.0, 6.0]})

    def test_empty_calendar_is_rejected(self):
        with pytest.raises(ValueError, match="dates"):
            SeriesView([], {"close": [1.0]})

    def test_from_bundle_requires_dates(self):
        with pytest.raises(ValueError, match="缺少 dates"):
            SeriesView.from_bundle({"bars": {"close": [1.0]}})

    def test_from_bundle_ok(self):
        view = SeriesView.from_bundle(
            {"dates": DATES, "bars": {"close": [1.0, 2.0, 3.0, 4.0, 5.0]}}
        )
        assert view.series("close", date(2026, 12, 2), 1) == [5.0]

    def test_accepts_date_objects(self):
        view = SeriesView([date(2026, 12, 1), date(2026, 12, 2)], {"close": [1.0, 2.0]})
        assert view.series("close", date(2026, 12, 1), 1) == [1.0]


class TestMappingView:
    def test_ignores_asof_by_design(self):
        """MappingView 只给没有日期概念的单元测试用，行为是刻意的。"""
        view = MappingView({"close": [1.0, 2.0, 3.0]})
        assert view.series("close", date(1999, 1, 1), 2) == [2.0, 3.0]
