"""指数与个股是两套口径。

指数点位用 point，个股价格用 CNY；拿 ma20（CNY）撑指数结论会被 F103 判单位不符。
这些测试守住三件事：字段存在且单位对、代号判定不漏、建包真的产出 index_* 字段。
"""

from __future__ import annotations

from pathlib import Path

import pytest

from caliper.data.resolvers.tdx import bare, is_index, prefix
from caliper.registry import Registry

HSJDAY = Path(r"C:\Users\fore\tdx-data\hsjday.zip")


@pytest.fixture(scope="module")
def registry() -> Registry:
    return Registry.load_builtin("cn_equity")


def test_index_fields_registered_with_point_unit(registry):
    for key in ("index_close", "index_open", "index_high", "index_low",
                "index_ma5", "index_ma10", "index_ma20", "index_ma60"):
        spec = registry.field(key)
        assert spec.unit == "point", key
        assert spec.category == "index", key
    assert registry.field("index_vol_ma5").unit == "share"


def test_index_methodology_inputs_are_point_fields(registry):
    rule = registry.rule("index_trend_v1")
    assert rule.inputs == ["index_close", "index_ma20", "index_ma60"]
    for key in rule.inputs:
        assert registry.field(key).unit == "point"


def test_is_index_distinguishes_code_segments():
    # SH 000xxx 是指数；SZ 00/30 是个股、399xxx 是指数
    assert is_index("000300")       # 沪深 300，SH
    assert is_index("sh000001")     # 显式前缀的上证指数
    assert not is_index("sz000001")  # 同码不同所：SZ 000001 是平安银行
    assert not is_index("600000")
    assert not is_index("000858")
    assert not is_index("300750")
    # 前缀解析
    assert prefix("000300") == "sh"
    assert prefix("000858") == "sz"
    assert prefix("sh000001") == "sh"
    assert prefix("sz399001") == "sz"
    assert bare("sh000001") == "000001"
    assert bare("000300") == "000300"


def test_index_bundle_has_no_equity_fields():
    if not HSJDAY.exists():
        pytest.skip(f"离线包不在：{HSJDAY}")
    from caliper.data.live import build_bundle

    bundle = build_bundle("000300", "2026-12-04", 30, tdx_zip=HSJDAY)
    bars = bundle["bars"]
    assert "index_close" in bars
    assert "index_ma20" in bars
    # 个股口径不该出现在指数包里
    assert "ma20" not in bars
    assert "pe_ttm" not in bars
    assert bundle["meta"]["kind"] == "index"