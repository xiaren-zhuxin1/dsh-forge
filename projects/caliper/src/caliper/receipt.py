"""发布收据：Verdict + data bundle + 状态 + 规则集版本，HMAC 签名。

合并自 financial-gate。caliper 原来只有审计日志（JSONL），没有“这一版结论是否
被发布过、发布后有没有被改动”的凭证。收据解决三件事：

1. 发布物绑定：verdict / data 的 sha256 写进收据，改一个字节即失效；
2. 状态绑定：PASS / DEGRADED 明确记录，DEGRADED 默认不允许发布；
3. 版本绑定：caliper 版本、rule_set_version、schema_version，升级后旧收据标 stale。
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from . import __version__, audit
from .canonical import bundle_digest, dumps, sha256_json
from .pipeline import DEFAULT_GATES, Report
from .schema import Verdict

KEY_DEFAULT = Path.home() / ".config/caliper/key"
RECEIPT_VERSION = 5
#: 这些字段是模型叙事，G6 只能检查其中的数字，不能证明语义；收据单独记录，
#: 不把它们混进“已验证核心”的哈希。
UNVERIFIED_FIELDS = ("summary", "invalidation", "data_gaps", "chat_note")


def _failure_rows(report: Report) -> list[dict]:
    """把门禁失败写进收据，避免收据只记录一个不可解释的 PASS/DEGRADED。"""
    return [
        {
            "rule_id": failure.rule_id,
            "severity": failure.severity.value,
            "claim_idx": failure.claim_idx,
            "field": failure.field,
        }
        for failure in report.failures
    ]


def _same_symbol(left, right) -> bool:
    """比较两个标的：都带市场时必须同市场；只有一个带市场时只比 6 位码。"""
    def parts(value) -> tuple[str, str] | None:
        raw = str(value or "").strip().lower()
        if raw.endswith((".sh", ".sz", ".bj")):
            raw = raw[-2:] + raw[:-3]
        m = re.fullmatch(r"(sh|sz|bj)?(\d{6})", raw)
        return (m.group(1) or "", m.group(2)) if m else None

    a, b = parts(left), parts(right)
    if not a or not b:
        return False
    return a[1] == b[1] and (not a[0] or not b[0] or a[0] == b[0])


def _count_severity(rows: list[dict], severity: str) -> int:
    return sum(1 for row in rows if row.get("severity") == severity)


def _verified_payload(verdict: Verdict) -> dict:
    return verdict.model_dump(mode="json", exclude=set(UNVERIFIED_FIELDS))


def load_key(path: str | Path | None = None) -> bytes:
    if path:
        return Path(path).read_bytes()
    env = os.environ.get("CALIPER_HMAC_KEY")
    if env:
        return env.encode("utf-8")
    if KEY_DEFAULT.exists():
        return KEY_DEFAULT.read_bytes()
    raise FileNotFoundError("没有 HMAC 密钥：先跑 caliper keygen，或设 CALIPER_HMAC_KEY / --key")


def sign(payload: dict, key: bytes) -> str:
    return hmac.new(key, dumps(payload).encode("utf-8"), hashlib.sha256).hexdigest()


def verify_hmac(receipt: dict, key: bytes) -> bool:
    payload = {k: v for k, v in receipt.items() if k != "hmac"}
    return hmac.compare_digest(str(receipt.get("hmac", "")), sign(payload, key))


def make_receipt(report: Report, bundle: dict, key: bytes) -> dict:
    # 只签 report.verdict。DEGRADED 时它是已经归零/裁剪后的有效结论，而不是
    # 调用方传进来的原始 verdict；否则会出现“收据 DEGRADED、正文仍看多”。
    effective = report.verdict
    failures = _failure_rows(report)
    payload = {
        "receipt_version": RECEIPT_VERSION,
        "verdict_sha256": sha256_json(effective.model_dump(mode="json")),
        "verified_verdict_sha256": sha256_json(_verified_payload(effective)),
        "unverified_fields": list(UNVERIFIED_FIELDS),
        "data_sha256": bundle_digest(bundle),
        #: 数据收据链：把数据收据的指纹一并签入。发布后剥离/替换数据收据
        #: （比如把"证实未复权"的收据删掉以绕过 F113）都会被 verify-receipt 发现。
        "data_receipt_sha256": (
            sha256_json(bundle["meta"]["data_receipt"])
            if isinstance(bundle.get("meta"), dict)
            and isinstance(bundle["meta"].get("data_receipt"), dict)
            else None
        ),
        "symbol": effective.symbol,
        "status": report.status.value,
        "shadow": report.shadow,
        #: 这份收据跑过哪些闸。verify_dir 会要求默认闸一个不少——只跑了 G1 的 PASS
        #: 不能冒充"全闸通过"。
        "gates_run": [result.gate for result in report.results],
        #: 收据正文里真正被所有闸检查过、且无 BLOCK 的 claim 数。
        "verified_claims": len(effective.claims),
        "original_claims": report.original_claim_count,
        #: 发布后的 claim 下标 → 原始 verdict 下标；失败项里的 claim_idx 用的是原始下标。
        "claim_map": list(report.claim_map),
        "direction": effective.direction,
        "confidence": effective.confidence,
        "as_of": effective.asof.isoformat(),
        "schema_version": effective.schema_version,
        "rule_set_version": audit.RULE_SET_VERSION,
        "caliper_version": __version__,
        "failures": failures,
        "warning_count": _count_severity(failures, "warn"),
        "block_count": _count_severity(failures, "block"),
        "issued_at": datetime.now(ZoneInfo("Asia/Shanghai")).isoformat(timespec="seconds"),
    }
    payload["hmac"] = sign(payload, key)
    return payload


def _write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def publish(report: Report, bundle: dict, out_dir: str | Path,
            key: bytes, allow_degraded: bool = False) -> tuple[list[str], dict | None]:
    if report.shadow:
        return ["SHADOW：观察模式报告不能发布，也不能签收据"], None
    if report.status.value == "REFUSED":
        return ["REFUSED：核心崩塌，不允许发布"], None
    if report.status.value == "DEGRADED" and not allow_degraded:
        return ["DEGRADED：默认不允许发布，需显式 --allow-degraded"], None

    missing_gates = [g.name for g in DEFAULT_GATES
                     if g.name not in {result.gate for result in report.results}]
    if missing_gates:
        return [f"未跑全默认闸（缺 {', '.join(missing_gates)}）：不能签发收据"], None

    meta = bundle.get("meta")
    meta_symbol = str(meta.get("symbol", "")).strip() if isinstance(meta, dict) else ""
    if not meta_symbol:
        return ["数据包缺少 meta.symbol：无法把结论绑定到标的，不能发布"], None

    out = Path(out_dir)
    effective = report.verdict
    if not _same_symbol(effective.symbol, meta_symbol):
        return [
            f"结论标的 {effective.symbol} 与数据包标的 {meta_symbol} 不一致："
            f"不能把一只票的数字当成另一只票的结论发布"
        ], None
    verdict_text = json.dumps(effective.model_dump(mode="json"), ensure_ascii=False, indent=1)
    # 下划线开头的 meta 键是运行时注入（如测试用 _data_key），不是数据本体，
    # 也不该把密钥写进发布物。
    pub_meta = {k: v for k, v in (bundle.get("meta") or {}).items()
                if not str(k).startswith("_")}
    data_text = json.dumps({"dates": bundle.get("dates"), "bars": bundle.get("bars"),
                            "docs": bundle.get("docs", {}), "meta": pub_meta},
                           ensure_ascii=False, indent=1)
    receipt = make_receipt(report, bundle, key)
    _write(out / "verdict.json", verdict_text)
    _write(out / "data.json", data_text)
    _write(out / "receipt.json", json.dumps(receipt, ensure_ascii=False, sort_keys=True, indent=1))
    return [], receipt


def verify_dir(directory: str | Path, key: bytes) -> list[dict]:
    d = Path(directory)
    issues: list[dict] = []
    for name in ("verdict.json", "data.json", "receipt.json"):
        if not (d / name).exists():
            return [{"code": "R701", "why": f"缺文件 {name}"}]
    verdict = Verdict.model_validate(json.loads((d / "verdict.json").read_text(encoding="utf-8")))
    data = json.loads((d / "data.json").read_text(encoding="utf-8"))
    receipt = json.loads((d / "receipt.json").read_text(encoding="utf-8"))
    if not verify_hmac(receipt, key):
        return [{"code": "R702", "why": "收据 HMAC 无效（被改动或密钥不对）"}]
    if receipt.get("receipt_version") != RECEIPT_VERSION:
        issues.append({"code": "R704", "why": f"收据版本不支持：{receipt.get('receipt_version')}"})
    if receipt.get("verdict_sha256") != sha256_json(verdict.model_dump(mode="json")):
        issues.append({"code": "R701", "why": "verdict.json 与收据不一致：发布后被改动"})
    if receipt.get("verified_verdict_sha256") != sha256_json(_verified_payload(verdict)):
        issues.append({"code": "R701", "why": "verified_verdict_sha256 与 verdict 的已验证核心不一致"})
    if receipt.get("unverified_fields") != list(UNVERIFIED_FIELDS):
        issues.append({"code": "R701", "why": "收据的 unverified_fields 与当前版本不一致"})
    if receipt.get("data_sha256") != bundle_digest(data):
        issues.append({"code": "R701", "why": "data.json 与收据不一致：发布后被改动"})
    if receipt.get("direction") != verdict.direction or receipt.get("confidence") != verdict.confidence:
        issues.append({"code": "R701", "why": "收据的 direction/confidence 与 verdict 不一致"})
    if receipt.get("as_of") != verdict.asof.isoformat():
        issues.append({"code": "R701", "why": "收据的 as_of 与 verdict 不一致"})
    if receipt.get("symbol") != verdict.symbol:
        issues.append({"code": "R701", "why": "收据的 symbol 与 verdict 不一致"})
    data_meta = data.get("meta") if isinstance(data, dict) else None
    expected_dr = (
        sha256_json(data_meta["data_receipt"])
        if isinstance(data_meta, dict) and isinstance(data_meta.get("data_receipt"), dict)
        else None
    )
    if receipt.get("data_receipt_sha256") != expected_dr:
        issues.append({"code": "R701",
                       "why": "data_receipt_sha256 与 data.json 不一致：数据收据在发布后被剥离/替换"})
    data_symbol = str(data_meta.get("symbol", "")).strip() if isinstance(data_meta, dict) else ""
    if not data_symbol:
        issues.append({"code": "R706", "why": "data.json 缺少 meta.symbol，无法确认标的"})
    elif (receipt.get("symbol") != data_symbol
          and not _same_symbol(receipt.get("symbol"), data_symbol)):
        issues.append({
            "code": "R706",
            "why": f"data.json 的标的 {data_symbol} 与收据 {receipt.get('symbol')} 不一致",
        })
    required_gates = [g.name for g in DEFAULT_GATES]
    gates_run = receipt.get("gates_run")
    if not isinstance(gates_run, list) or any(g not in gates_run for g in required_gates):
        issues.append({"code": "R707", "why": "收据未覆盖全部默认闸，不能证明全闸通过"})
    if receipt.get("verified_claims") != len(verdict.claims):
        issues.append({"code": "R701", "why": "收据 verified_claims 与 verdict claim 数不一致"})
    claim_map = receipt.get("claim_map")
    original = receipt.get("original_claims")
    if (not isinstance(claim_map, list) or len(claim_map) != len(verdict.claims)
            or not isinstance(original, int) or original < len(claim_map)
            or any(not isinstance(i, int) or i < 0 or i >= original for i in claim_map)):
        issues.append({"code": "R701", "why": "收据 claim_map/original_claims 与 verdict 不一致"})
    if receipt.get("shadow") is True:
        issues.append({"code": "R705", "why": "shadow 报告不应有发布收据"})
    if receipt.get("status") not in ("PASS", "DEGRADED"):
        issues.append({"code": "R705", "why": f"收据状态不可发布：{receipt.get('status')}"})
    failures = receipt.get("failures")
    if not isinstance(failures, list):
        issues.append({"code": "R701", "why": "收据缺少 failures 列表"})
    else:
        if receipt.get("warning_count") != _count_severity(failures, "warn"):
            issues.append({"code": "R701", "why": "收据 warning_count 与 failures 不一致"})
        if receipt.get("block_count") != _count_severity(failures, "block"):
            issues.append({"code": "R701", "why": "收据 block_count 与 failures 不一致"})
        if receipt.get("status") == "PASS" and _count_severity(failures, "block"):
            issues.append({"code": "R705", "why": "PASS 收据不能包含 BLOCK 失败"})
        if receipt.get("status") == "DEGRADED" and not _count_severity(failures, "block"):
            issues.append({"code": "R705", "why": "DEGRADED 收据缺少 BLOCK 失败"})
    if receipt.get("caliper_version") != __version__:
        issues.append({"code": "R703", "why": f"caliper 版本变了：收据 {receipt.get('caliper_version')} / 当前 {__version__}"})
    if receipt.get("rule_set_version") != audit.RULE_SET_VERSION:
        issues.append({"code": "R703", "why": f"rule_set_version 变了：收据 {receipt.get('rule_set_version')} / 当前 {audit.RULE_SET_VERSION}"})
    return issues


def keygen(path: str | Path | None = None) -> Path:
    target = Path(path) if path else KEY_DEFAULT
    if target.exists():
        return target
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(os.urandom(32))
    try:
        target.chmod(0o600)
    except OSError:
        pass
    return target
