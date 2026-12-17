import os
from pathlib import Path

import numpy as np
import pytest

from caliper.data.live import _ffill, _rolling_mean, build_bundle

TDX = Path.home() / "Analysis/tdx_offline/data/hsjday.zip"


def test_ffill_holds_last_value():
    assert _ffill(["d1", "d2", "d3"], {"d1": 1.0, "d3": 3.0}) == [1.0, 1.0, 3.0]


def test_rolling_mean():
    out = _rolling_mean(np.array([1.0, 2.0, 3.0, 4.0]), 2)
    assert np.isnan(out[0])
    assert list(out[1:]) == [1.5, 2.5, 3.5]


@pytest.mark.skipif(not os.environ.get("CALIPER_LIVE") or not TDX.exists(),
                    reason="需要 CALIPER_LIVE=1 且本地 TDX 包")
def test_build_bundle_live():
    b = build_bundle("603738", "2026-12-03", days=30)
    assert b["dates"][-1] == "2026-12-03"
    assert b["bars"]["close"][-1] > 0
    assert "ma20" in b["bars"] and "pe_ttm" in b["bars"]
