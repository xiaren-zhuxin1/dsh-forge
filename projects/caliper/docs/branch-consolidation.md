# 分支收敛（2026-12-04）

## 合并

- `feature/p1-gate-hardening`（4 提交）：P1 门禁堵漏（无视图 / 来源标签 / 未注册字段）。
- `feature/p2-hard-gate`（+6）：WorkBuddy + DSH 运行时硬门禁、stop hook、重试上限、审计规则 1.1。
- `feature/p2.1-answer-binding`（+3）：最终答复渲染与 `answer_path` 绑定，防止“verdict 过闸、回答另写”。
- `main`（3 提交）：真实数据快照（TDX/东财/腾讯）、HMAC 收据、G6 数字溯源。

合并方式：`main` 合入 `feature/p2.1-answer-binding`（无冲突），再把 `main` fast-forward 到该分支。
版本 `0.3.0`；测试 185 passed / 1 skipped（live 测试需本地 TDX 包）。

## DSH 插件只留一套

保留：`integrations/dsh-caliper-gate/`。当前 v4 形态是 `caliper_check` 工具级阻断 + `agent/turn-stopping` 答案收据两层，默认 `answerBinding=render`，`data_path` 默认不信任；答复不可读时失败关闭，回合号优先读 DSH 会话投影，`backend` 默认 `tool`，`answerBinding=unbound` 只记录不绑定。本节开头提到的 `answer_path` 绑定是 v1 / v2 历史形态。

归档后删除：`dsh-plugin` 分支的 `dsh-caliper/`（工具式 `caliper_verify` + Python sidecar）。
理由：当时 DSH 没有强制结构化输出，工具式插件只能靠模型自觉调用；turn-stopping 是回合边界，能不 steer 才关回合。v3 重新引入工具式执行面，并用 `tools/post-execute` 把失败的工具结果改成 `isError`，turn-stopping 仍然作为第二层答案收据门禁。
其 `sidecar.py` / `verdict.schema.json` 已随分支归档保留，后续若要“工具 + 硬门禁”双通道可取回。

## 删除的分支

`feature/p1-gate-hardening`、`feature/p2-hard-gate`、`feature/p2.1-answer-binding`、`dsh-plugin`。
归档：`_archive/caliper-branches-2026-12-04.bundle`；标签：`pre-merge-main` / `pre-merge-p2.1`。
