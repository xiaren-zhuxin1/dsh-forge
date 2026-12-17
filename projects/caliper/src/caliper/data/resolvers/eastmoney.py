"""东财 datacenter：JSON；带 2 次重试。不缓存，快照落地后不再抓。"""
from __future__ import annotations

import json
import time
import urllib.parse
import urllib.request

BASE = "https://datacenter-web.eastmoney.com/api/data/v1/get"


def get(report: str, filt: str, sort: str = "REPORT_DATE", n: int = 20,
        pages: int = 1, timeout: int = 30) -> list[dict]:
    rows: list[dict] = []
    for p in range(1, pages + 1):
        params = {"reportName": report, "columns": "ALL", "filter": filt,
                  "pageNumber": p, "pageSize": n, "sortColumns": sort, "sortTypes": -1,
                  "source": "WEB", "client": "WEB"}
        url = BASE + "?" + urllib.parse.urlencode(params)
        last = None
        for attempt in range(2):
            try:
                req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
                data = json.loads(urllib.request.urlopen(req, timeout=timeout).read().decode())
                break
            except Exception as e:  # 网络抖动重试一次
                last = e
                time.sleep(0.5)
        else:
            raise RuntimeError(f"datacenter 请求失败：{report}（{type(last).__name__}）")
        if not data.get("result"):
            break
        rows += data["result"]["data"]
        if len(data["result"]["data"]) < n:
            break
    return rows
