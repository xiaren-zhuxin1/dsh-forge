# 安装与启用

插件只使用 DSH 公开扩展点，安装本身就是“加一个 Cordis 插件 + 给项目放一个标记”。下面四种形态按强度递增，先选一种落地。

## 形态速查

| 目标 | 配置 |
| --- | --- |
| 先看误杀，不阻断 | `mode: observe`、`activation: always` |
| 单项目强制 | `mode: enforce`、`activation: project`，项目根放 `.caliper/enabled` |
| 兼容 v1 Stop-hook | `backend: handoff`，保留 `caliper_handoff.json` 与 `stop_hook.py` |
| 只做工具预检，不要回合兜底 | `components.answerGate: false`、`components.toolGate: true` |

`backend: tool` 是默认值，也是最强的路径：模型必须拿到 `caliper_check` 签发的收据才能结束回合。`backend: auto` 只在 `components.toolGate=false` 时回退 handoff，工具门禁可用时不会退回弱路径。

## 安装步骤

1. 插件目录安装依赖：

```powershell
cd <caliper>/integrations/dsh-caliper-gate
npm install
```

2. 以链接方式加入 DSH profile，不要复制目录（复制后插件按自身位置推导仓库根会失效）：

```text
dsh plugin --profile <profile> add link:<caliper 绝对路径>/integrations/dsh-caliper-gate
```

3. 指定 Python。桌面应用未必继承终端 PATH，按 `python` 配置 → `CALIPER_PYTHON` → `<repo>/.venv` → `python3` 的顺序解析。仓库根推导失效时同时设：

```powershell
[Environment]::SetEnvironmentVariable("CALIPER_PYTHON", "C:\work\caliper\.venv\Scripts\python.exe", "User")
[Environment]::SetEnvironmentVariable("CALIPER_REPO_ROOT", "C:\work\caliper", "User")
```

4. 确认装载：

```text
dsh --profile <profile> --dump-config
dsh --profile <profile> --dump-config-schema
```

配置树里应出现 `caliper-gate`，schema 应指向插件导出的原生 `Config`，而不是 `unknownConfig`。

## 启用与停用

- 项目级：在项目根放 `.caliper/enabled`。判定用 agent 的 cwd，软链接会解析到真实路径。
- 全局级：`activation: always`，适合先观察一段时间。
- 停用：删除标记只影响尚未激活的会话；已激活的会话保持粘性，避免中途删标记绕过门禁。需要立即停用请把 `mode` 设为 `off` 或卸载插件。
- 只停一半：`components.toolGate=false` 会关掉工具与工具后置阻断，此时必须同时把 `backend` 改为 `handoff/auto`，否则启动直接报不兼容。

## 启用前的自检

1. 用 `examples/sample_verdict.json` 跑一次 `caliper verify`，确认 Python 侧本身可用。
2. 在 `mode: observe` 下跑一轮真实对话，看 `.caliper/dsh-audit.jsonl` 里 `turn-stopping` 记录是否符合预期。
3. 切到 `mode: enforce`，故意写错 evidence 数值，确认工具结果变红、模型收到失败项并重试。
4. 用 `answerBinding: section`（默认）或 `render` 时确认 caliper 版本包含 render v3 与口径披露行（caliper ≥ 0.9.0）；旧版会丢掉 `--provenance` 并失去 G6 溯源，且 verify 判 DEGRADED 时会失败关闭，建议升级。
5. 问一个大盘/指数问题（如「今天大盘怎么样」），确认带数字的答复被要求披露（L302）而不是被索要个股 verdict；补上「未经独立复核」与出处后应放行。再问一个个股事实问题（如「603738 是做什么的」），确认同样只要求披露、不锁进 verdict 循环。

## 审计

默认写 `<workspace>/.caliper/dsh-audit.jsonl`，可用 `auditLog` 改为相对工作区或绝对路径。两类事件：

- `turn-stopping`：回合关闭时的门禁判定，含状态、答案哈希、重试次数；不可校验域放行为 `DOMAIN_OPEN`，降级 steer 带 `downgrade: true`。
- `tool-check`：每次 `caliper_check` 调用，含状态、答案哈希、收据、失败规则 id、耗时、数据来源、是否复用收据。

审计写入失败静默，不影响门禁结论；排查“模型到底试过什么”时以它为准，不要从会话文本反推。
