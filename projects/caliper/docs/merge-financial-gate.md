# 合并记录：financial-gate → caliper（2026-12-04）

## 为什么合并

`financial-gate` 与 `caliper` 是同一件事的两个半成品：

| 能力 | caliper（合并前） | financial-gate（合并前） |
|---|---|---|
| 结论编译成可求值断言 | ✅ Expr/Assertion/Verdict | ❌ 只有文字结论 + claim |
| F1–F4 闸门 | ✅ structure/numeric/citation/logic/semantic | 部分（A/B/C/D + 数字覆盖） |
| LLM 定向修复 | ✅ repair.py | ❌ |
| 评测集（拦截率） | ✅ eval.py | 部分（单测） |
| **真实行情/财报/估值** | ❌ 只有输入 bundle | ✅ TDX + 东财 + 腾讯 |
| **发布收据 / HMAC** | ❌ 只有 JSONL 日志 | ✅ receipt/publish/verify |
| 规则登记簿 | ✅ registry + RuleSpec | ✅ rules YAML |
| DSH 接入 | ❌（有 workbuddy skill） | 设计（未实现） |

继续并行 = 两套规则库、两套口径、两份维护。合并方向：**caliper 为主，吸收 financial-gate 的数据与发布层。**

## 搬过来的东西

1. **`caliper/data/live.py` + `data/resolvers/`**
   - TDX 日线、东财财报/估值、腾讯快照。
   - 输出与 `SeriesView` 兼容的 bundle：`dates / bars / docs`。
   - 单位对齐 `cn_equity.yaml`：价格元、成交量股、百分比小数。
   - 财务按 `NOTICE_DATE` 做 point-in-time 填充，避免未来函数。
   - CLI：`caliper data build --symbol 603738 --asof 2026-12-03 -o bundle.json`。
   - 已知缺口写入 `meta.data_gaps`：`net_inflow_* / northbound_net / operating_cash_flow / debt_ratio / dv_ratio`。

2. **`caliper/receipt.py` + `canonical.py`**
   - 收据绑定 `verdict_sha256 / data_sha256 / status / rule_set_version / caliper_version`。
   - HMAC-SHA256；密钥 `~/.config/caliper/key` 或 `CALIPER_HMAC_KEY`。
   - CLI：`caliper publish`、`caliper verify-receipt`、`caliper keygen`。
   - REFUSED 不发布；DEGRADED 默认不发布，需 `--allow-degraded`。

3. **`caliper/gates/provenance.py`（G6 / P101）**
   - `claim.statement` 里的每个数字，必须能在 numeric evidence、text quote、或断言求值结果里找到。
   - 默认不挂进四道闸，避免对历史 verdict 误杀；`--provenance` 或 `extra_gates=[ProvenanceGate()]` 启用。
   - 样例：statement 加“毛利率 35%”而 evidence 没有 → P101 拦下。

4. **测试**：`tests/test_live.py`、`tests/test_receipt.py`、`tests/test_provenance.py`。

## 没搬的东西（刻意）

| financial-gate 的 | 为什么不用 |
|---|---|
| claim 台账 A/B/C/D + rule_refs | caliper 的 Verdict/Claim/Evidence/Assertion 已经是更强形态：A/B → numeric evidence + assertion；D → text evidence（span+quote）；C（假设）→ caliper 没有假设字段，用 `no_call` / `data_gaps` 表达 |
| 规则 YAML 的 `preconditions: metric/op/value` | caliper 用 `Assertion` 表达前置条件，且 NumericGate 会复算；RuleSpec 只登记方法论 |
| `publish_audited` DSH 工具 | 只保留设计，见 `docs/dsh-plugin.md`；插件未实现 |

## 验证

```bash
caliper data build --symbol 603738 --asof 2026-12-03 -o /tmp/b.json
caliper verify --verdict /tmp/v.json --data /tmp/b.json --provenance   # PASS
caliper keygen --path /tmp/k
caliper publish --verdict /tmp/v.json --data /tmp/b.json --out /tmp/pub --key /tmp/k
caliper verify-receipt --dir /tmp/pub --key /tmp/k                     # ✅
```

真实链路已跑通：`603738 @ 2026-12-03` 的 bundle → caliper 四道闸 + G6 → PASS。
改 `verdict.json` 一个字符 → `verify-receipt` 返回 R701。

## 仓库处置

- `financial-gate` 已完整归档：`~/agent-tools/_archive/financial-gate-2026-12-04.bundle` + `.tar.gz`（含未提交的 M3 骨架）。
- **GitHub 仓库删除被权限挡住**：当前 PAT 对 `DELETE /repos/...` 与 `PATCH archived` 均返回 403（缺 Administration/delete_repo 权限）。需人工在仓库 Settings → Delete 删除，或提供带 `delete_repo` 的 token 后由 agent 执行。
- 后续只在 `caliper` 迭代；`quant-system` 里的 `system/claim_audit.py` 是工作区自用闸门，暂保留，待 caliper CLI 稳定后替换。
