# ROADMAP

按依赖顺序排列。**不要跳阶段**——M3 依赖 M0 的契约，M4 依赖 M1/M2 的规则产出。

---

## M0 · 契约 ✅ 已完成（2026-12-03）

目标：`Claim` / `Verdict` 能被 DeepSeek `json_schema` 接受，也能被 pydantic 通过。

- [x] `schema.py`：`Expr` / `Assertion` / `Evidence` / `Claim` / `Verdict`
- [x] `json_schema_strict()`：导出符合 DeepSeek 约束的子集
      （全字段 required、`additionalProperties: false`、无 `minLength`/`maxItems`、
      `format: date` 转 `pattern`、`$ref` 全部展开）
- [x] `registry.py`：`FieldSpec` / `RuleSpec` / `Registry` / `parse_horizon`
- [x] `data/cn_equity.yaml`：50 个 A 股字段 + 6 套方法论
- [x] `expr.py`：7 个白名单函数求值器（**无 eval**）
- [x] `cli.py`：`verify` / `smoke`，退出码 PASS=0 / DEGRADED=1 / REFUSED=2
- [x] `llm/client.py`：Responses API 封装，检查 `status` 与 `incomplete_details`（**骨架，未实测**）
- [ ] 冒烟：用真实 API 跑一次，确认返回可 `json.loads` + `model_validate`

**验收**：76 个测试通过；导出的 schema 5728 字节，结构性约束全部满足。
**未完成**：真实 API 冒烟（需要 key），`$defs` 展开与 `format` 处理已按最保守方式实现，但未经服务端实际验证。

---

## M1 · 确定性闸 ✅ 已完成（2026-12-03）

目标：不依赖任何 LLM 判定，已能拦下 F1 / F3。

- [x] `gates/base.py`：`Gate` 协议、`GateResult`、`GateFailure`、规则 ID 常量、severity、fatal
- [x] G1 `structure.py`：`S001` / `S002` / `S005`
- [x] G2a `numeric.py`：`F101` 取值比对（含 `F101X` 无数据）
- [x] G2b `numeric.py`：`F102` / `F103` / `F104` / `F107`（口径元数据）
- [x] G2c `numeric.py`：`F105` 断言求值、`F106` 求值异常
- [x] G3 `citation.py`：`C002` / `C003` / `C004` / `C005`，含 span 相似度自愈
- [x] G4b `logic.py`：`L202` 独立证据数
- [x] G4d `logic.py`：`L204` 时效窗口
- [x] G4e `logic.py`：`L205` 失效条件可操作性
- [x] `pipeline.py`：线性串联 + 短路 + PASS/DEGRADED/REFUSED 状态机 + shadow
- [x] `audit.py`：JSONL 落盘，含 `rule_set_version`

**验收**：98 个测试通过；F1/F2/F3 样本全部被拦；正确样本 0 误杀。
**M2 的口径闸（F102–F104）已并入 G2 一并实现**，不再单列。

**遗留**：`C003` 自愈目前只给正确坐标（WARN），尚未把修正后的 span 回写进 claim —— 那一步需要与修复阶段一起做。

---

## M2 · 口径闸 ✅ 已并入 M1

目标：能拦下 F2。这是与通用 guardrails 的分水岭。

口径检查做在 `Registry.check_assertion` 里，由 G2 统一调用，因此不再单列为一道闸。
完成情况见 M1 的 G2b 一行。

- [x] `F102` 频率对齐（日频 vs 季频）
- [x] `F103` 单位一致（万元 / 亿元 —— 最高频错误）
- [x] `F104` 复权与累计口径
- [x] `F107` 字段未注册
- [x] 字段元数据：`freq` / `unit` / `accumulation` / `adjust` / `scale` / `can_be_negative`
- [ ] Registry 填一份真实可用的 A 股字段表（≥30 个字段）
- [ ] 口径冲突的报错信息要能直接指导修复（"字段 scale=1e8，请统一单位"）

**验收**：构造 20 条口径错配样本，拦截率 ≥ 90%。

---

## M3 · 语义闸 + 修复（部分完成）

- [x] `llm/client.py`：chat/completions + Responses 两套协议，检查 `status` / `finish_reason` / 空正文
- [x] `llm/prompts.py`：完整 JSON 样例 + 字段口径清单 + 方法论清单 + 重试模板
- [x] `llm/generate.py`：带结构重试的 Verdict 生成（实测 schema 是软约束，重试必不可少）
- [x] `view.py`：`SeriesView` 按 asof 切片（修掉了会系统性误杀的 bug）
- [x] 真实端到端验证：生成 → 四道闸 → PASS
- [x] `llm/repair.py`：定向修复 + **越权修改检测**（未标记 claim 做核心指纹比对，防止绕开门禁）
- [x] 实测修复路径：`DEGRADED(L202) → 第 1 轮 PASS`，靠新增不同类别/日期的依据而非篡改 source 标签
- [x] `llm/semantic.py` + `gates/semantic.py`（G5）：`L201` 方向一致性三分类、`L203` 反证检索
- [x] 实测 `L201` 抓出「净流入 2 亿却下看空」——每个数字都对、每个算式都成立，只有语义闸能拦
- [x] `pipeline.verify(..., extra_gates=)`：需要外部依赖的闸按需注入，不进默认链
- [x] 修复的**不可更差保证**：候选不能出现上一轮没有的 BLOCK 失败项，也不能从 DEGRADED 退到 REFUSED
- [x] `C003` 自愈改为**自动修正坐标**（`normalize_spans`），不再只是给个提示
- [x] `examples/eval_live.py`：真实评测（正常数据 6 次全 PASS / 陷阱数据 4 次模型未上钩）
- [ ] `L201` 批次化：目前每条方向 claim 一条 judgement，claim 多时应控制单次 token

**实测结论见 [`docs/provider-notes.md`](docs/provider-notes.md)。**

---

## M4 · 评测（合成集已完成）

目标：让门禁的有效性可量化、可回归。**没有这步，前面全是自说自话。**

- [x] `eval.py`：变异法构造标注集（13 个变异，覆盖 S001/F101/F101X/F102/F105/C003/C004/C005/L202/L204）
- [x] `caliper eval` 子命令，退出码可直接接 CI
- [x] `tests/fixtures/golden/`：基线结论 + 数据包
- [x] 检测率 100%（13/13），基线 0 误杀
- [ ] 真实集：用模型实际生成的幻觉样本（需 API，测的是模型犯错分布而非门禁能力）
- [x] 真实集初版：`examples/eval_live.py`，10 次运行零误杀
- [ ] 扩大真实集：多份数据 × 多个模型 × 不同 horizon，才谈得上统计意义
- [ ] 精确率 / 误杀率的更大样本统计（合成集只证明了召回）

**为什么合成集测不出精确率**：变异法造的样本里"错"是我们自己施加的，不存在"其实是对的但被拦"的情况。
精确率必须靠真实模型输出 + 人工复核才能估。这一点不能含糊。

**为什么 eval 内部用 shadow 跑**：运行时闸门会短路，评测时必须关掉 ——
否则 G2 失败后 G3/G4 永远没机会跑，会被误判为"无效规则"。

---

## M5 · 工程化（部分完成）

- [x] CLI（`verify` / `smoke` / `render`），退出码可直接接 CI
- [x] `--shadow` 开关
- [x] `--audit` / `--out` 落盘
- [x] `render` 从已验证 Report 生成最终答复，支持 `answer_path` 逐字绑定
- [x] `pyproject.toml` 的 entry point 已可解析
- [ ] `eval` 子命令（依赖 M4 的标注集）
- [ ] 文档：如何新增一条规则
- [ ] 打包发布（PyPI，可选；`caliper` 疑似被占，撞名改用 `caliper-guard`）
- [ ] License 确认

### 硬门禁集成（代码已就位，配置待用户安装）

- [x] `integrations/workbuddy-stop-hook/`：WorkBuddy `Stop` hook，`deny` 后唤醒 agent
- [x] `integrations/dsh-caliper-gate/`：DSH `agent/turn-stopping` 插件，`agent.steer()` 返修
- [x] `caliper_handoff.json` / `.caliper/enabled` / 状态文件 / 审计日志的统一协议
- [x] `caliper render` + `answer_path`：最终答复与已验证结论逐字绑定，堵住“handoff PASS、聊天另说一套”
- [ ] 在真实 WorkBuddy / DSH 里完成 Stop/steer 端到端验收（当前只有代码与手工 hook 验证）
- [x] hook 单元测试：`tests/test_stop_gate.py`（PASS / REFUSED / DEGRADED / 缺 handoff / 重复提交 / turn 计数 / answer 绑定）
- [ ] 把 hooks 配置写进用户 `C:\Users\fore\.workbuddy\settings.json`（需要用户确认）
- [ ] 在 DSH 里实际安装并跑一次新会话验证（需要用户操作 Plugins）
- [x] 最终答复与 verified verdict 的绑定（`answer_path` 默认必填；缺失 `ANSWER_MISSING`，文件/消息不一致 `ANSWER_MISMATCH`）
- [x] 把 `answer_path` 变成门禁项目的默认要求，`CALIPER_ALLOW_UNBOUND_ANSWER=1` 仅作迁移逃生门

---

## M6 · 实盘数据 + 发布收据（✅ 2026-12-04，合并 financial-gate）

- [x] `data build`：TDX + 东财 live bundle（单位对齐 cn_equity.yaml，point-in-time）
- [x] `receipt.py`：HMAC 收据 + `publish` / `verify-receipt` / `keygen`
- [x] `gates/provenance.py`：G6 数字溯源（P101），`--provenance` 启用
- [x] 测试：test_live / test_receipt / test_provenance
- [ ] DSH 插件（设计见 docs/dsh-plugin.md）
- [ ] 历史资金流/北向/现金流/负债率数据源

## 已知待办（跨阶段）

- [ ] `[待实测]` DeepSeek `json_schema` 是否接受 `anyOf` / `type: ["string","null"]`；若不支持，改用 `null` + 单类型
- [ ] `[待实测]` `json_schema` 模式下 `max_output_tokens` 的具体截断行为
- [ ] `[待复核]` 成本估算所依据的 rate card，上线前以官方为准
- [ ] `[待定]` 项目名与 License
