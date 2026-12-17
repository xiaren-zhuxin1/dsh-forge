"""G9 数据收据闸：开闸前先验"这份数据是谁给的、签的是不是这份"。

门禁的全部复算都建立在数据包之上。数据本身若是伪造/替换/剥离的，后面每一道闸
都在给假数据背书。G9 把信任锚前移到数据本体：

* 无收据 → WARN D800（兼容存量；"未证明"如实标注，不假装可信）。
* 有收据 → 验 HMAC / 版本 / 本体指纹 / 标的，任一失败都是 fatal：
  数据来源崩塌时，整份结论没有可信根基，REFUSED。

密钥：``meta["_data_key"]``（测试注入）→ env CALIPER_DATA_KEY → CALIPER_HMAC_KEY。
有收据却无密钥 → D801 fatal（无法验证等于无法信任，失败关闭）。

复权口径的强制不在本闸：收据证实 adjust=none 且无复权因子时，G2/F113 拒开
跨日 pct 断言。G9 只保证"收据是真的、签的是这份数据"，让 F113 的拒绝有据可依。
"""

from __future__ import annotations

from ..data_receipt import load_data_key, verify_data_receipt
from .base import GateContext, GateResult, RuleId, Severity


class DataReceiptGate:
    name = "G9"

    def check(self, ctx: GateContext) -> GateResult:
        result = GateResult(self.name)
        receipt = ctx.meta.get("data_receipt")
        if not isinstance(receipt, dict) or not receipt:
            result.fail(
                rule_id=RuleId.DATA_RECEIPT_MISSING,
                claim_idx=None,
                field="meta.data_receipt",
                expected="数据生产者签发的数据收据（来源/时点/本体指纹/复权口径）",
                actual="无",
                hint=(
                    "数据包没有数据收据：来源与时点未被独立证明，复权口径只是自述。"
                    "请用 tdx-data-kit receipt sign 或 caliper data build（配密钥）签发"
                ),
                severity=Severity.WARN,
            )
            return result

        result.checked += 1
        key = ctx.meta.get("_data_key") or load_data_key()
        if not key:
            result.fail(
                rule_id=RuleId.DATA_RECEIPT_NO_KEY,
                claim_idx=None,
                field="meta.data_receipt",
                expected="可用的数据收据密钥（CALIPER_DATA_KEY / CALIPER_HMAC_KEY）",
                actual="无密钥",
                hint="有收据却没有密钥可验——无法验证等于无法信任。请配置密钥后重跑",
                severity=Severity.BLOCK,
                fatal=True,
            )
            return result

        for code in verify_data_receipt(receipt, key):
            rule = {
                "D802": RuleId.DATA_RECEIPT_HMAC,
                "D803": RuleId.DATA_RECEIPT_VERSION,
            }.get(code, RuleId.DATA_RECEIPT_HMAC)
            result.fail(
                rule_id=rule,
                claim_idx=None,
                field="meta.data_receipt",
                expected="HMAC 有效且版本受支持",
                actual=code,
                hint="数据收据被改动、密钥不对或版本过旧：数据来源不可信，整份结论拒绝",
                severity=Severity.BLOCK,
                fatal=True,
            )

        # 本体指纹：收据签的必须就是眼前这份数据。
        digest = getattr(ctx.view, "digest", None)
        if callable(digest):
            result.checked += 1
            if receipt.get("bars_sha256") != digest():
                result.fail(
                    rule_id=RuleId.DATA_RECEIPT_DIGEST,
                    claim_idx=None,
                    field="meta.data_receipt.bars_sha256",
                    expected="与当前数据本体指纹一致",
                    actual=str(receipt.get("bars_sha256"))[:16] + "…",
                    hint="收据是真的，但签的不是这份数据——数据被替换过。整份结论拒绝",
                    severity=Severity.BLOCK,
                    fatal=True,
                )

        # 标的绑定：收据的票必须就是结论的票。
        result.checked += 1
        from ..receipt import _same_symbol  # 延迟导入避免环（receipt→pipeline→gates）

        rec_symbol = str(receipt.get("symbol", ""))
        meta_symbol = str(ctx.meta.get("symbol", ""))
        targets = [ctx.verdict.symbol] + ([meta_symbol] if meta_symbol else [])
        if not rec_symbol or any(not _same_symbol(rec_symbol, t) for t in targets):
            result.fail(
                rule_id=RuleId.DATA_RECEIPT_SYMBOL,
                claim_idx=None,
                field="meta.data_receipt.symbol",
                expected=f"与结论/数据包标的一致（{ctx.verdict.symbol}）",
                actual=rec_symbol or "空",
                hint="数据收据签的是另一只票：不能拿别家的数据给这份结论背书",
                severity=Severity.BLOCK,
                fatal=True,
            )
        return result