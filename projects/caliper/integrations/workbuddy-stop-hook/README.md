# WorkBuddy Stop Hook：真正的结论门禁

这不是 Skill。Skill 只能在提示词里“建议”模型调用 `caliper verify`；模型不调用、或者调用后直接结束回合，Skill 没有任何拦截能力。

这个目录提供的是 WorkBuddy 的 **Stop hook**：模型每次准备结束回合时，WorkBuddy 调用 `stop_hook.py`。脚本重新加载 `caliper_handoff.json` 指向的 `Verdict` 和数据包，跑一遍确定性复算：

- `PASS` 且答案绑定通过 → `permissionDecision: "allow"`
- `REFUSED` / 无法加载 / 找不到 handoff → `permissionDecision: "deny"`，失败项会作为返修指令交回给 agent，agent 被重新唤醒
- `DEGRADED` 默认也不放行；只有显式设置 `CALIPER_ALLOW_DEGRADED=1` 才按“只能输出事实、不得给方向”的警告放行
- handoff 里的 `data_path` / `registry_path` 默认不信任；只有确认数据包或口径表由可信流程预构建，才分别设置 `CALIPER_ALLOW_DATA_PATH=1` / `CALIPER_ALLOW_CUSTOM_REGISTRY=1`
- handoff 配了 `answer_path` 时，answer 文件必须等于本次 `verify` 的 render 产物，最终消息也必须与该文件一致；否则返回 `ANSWER_MISMATCH` 并阻断
- 门禁项目默认要求 `answer_path`；缺失时返回 `ANSWER_MISSING`。临时迁移可用 `CALIPER_ALLOW_UNBOUND_ANSWER=1` 放行

## 文件

| 文件 | 作用 |
| --- | --- |
| `stop_hook.py` | WorkBuddy 调用的入口，读 stdin JSON，输出 hook JSON |
| `settings.example.json` | 合并到 WorkBuddy `settings.json` 的 hooks 片段 |
| `caliper_handoff.example.json` | 项目根目录的 handoff 示例 |

判定核心在 `src/caliper/integrations/stop_gate.py`，有独立单元测试 `tests/test_stop_gate.py`。

## 安装

### 1. 确认 Python 和仓库路径

本机 Python：

```text
C:\Users\fore\AppData\Local\Programs\Python\Python314\python.exe
```

仓库：

```text
C:\Users\fore\WorkBuddy\2026-12-03-21-29-18\caliper
```

`stop_hook.py` 会自己把仓库的 `src` 加进 `sys.path`，所以不必先 `pip install`。如果仓库搬了位置，改 `settings.json` 里的脚本路径即可。

### 2. 合并 hooks 配置

把 `settings.example.json` 里的 `hooks` 合并进：

```text
C:\Users\fore\.workbuddy\settings.json
```

不要覆盖文件里已有的字段。合并后至少长这样：

```json
{
  "hooks": {
    "Stop": [
      {
        "matcher": "*",
        "hooks": [
          {
            "type": "command",
            "command": "\"C:\\Users\\fore\\AppData\\Local\\Programs\\Python\\Python314\\python.exe\" \"C:\\Users\\fore\\WorkBuddy\\2026-12-03-21-29-18\\caliper\\integrations\\workbuddy-stop-hook\\stop_hook.py\"",
            "timeout": 120
          }
        ]
      }
    ]
  }
}
```

### 3. 给需要门禁的项目显式开启

在项目根目录建一个标记文件：

```text
.caliper/enabled
```

内容随便，存在即可。**没有这个文件的项目会被直接放行**（`DISABLED`），所以全局装 hook 不会把普通项目全部卡死；只有金融结论项目需要建这个文件。

### 4. 写 handoff

在项目根目录（或 `.caliper/handoff.json`）放：

```json
{
  "verdict_path": ".caliper/verdict.json",
  "data_path": ".caliper/data.json",
  "registry": "cn_equity",
  "answer_path": ".caliper/final_answer.md"
}
```

字段：

- `data_path`：默认拒绝。数据包和 verdict 都在模型可写的工作区里，模型可以一起伪造；确认数据包由 `caliper data build` 等可信流程预构建后，才设置 `CALIPER_ALLOW_DATA_PATH=1` 启用
- `registry_path`：默认拒绝。自定义口径表会改变门禁规则；确认口径表由可信流程维护后，才设置 `CALIPER_ALLOW_CUSTOM_REGISTRY=1` 启用
- `answer_path`：`caliper render` 生成的最终答复文件。**默认必填**；设置后，Stop hook 会要求该文件等于本次 `verify` 的 `render_report(report)` 产物，并且 `last_assistant_message` 与该文件规范化后完全一致。缺失、手写文件或聊天另说一套都会阻断
- 不写 `data_path`：会用 `view=None` 进入 `verify`，触发 `F106` 致命失败，结果是 `REFUSED` —— 这是故意的，不允许“没有数据也算通过”
- 路径必须位于当前工作目录内；hook 不会去读工作目录外的文件

模型每轮交付前应先把最新结论写成这两个文件，再生成最终答复：

```powershell
$env:PYTHONPATH="$PWD\src"
python -m caliper.cli render --verdict .caliper\verdict.json --data .caliper\data.json -o .caliper\final_answer.md
python -m caliper.cli verify --verdict .caliper\verdict.json --data .caliper\data.json --out .caliper\report.json
```

`render` 自己会先跑一遍 `verify`，不会渲染未校验的结论。最终答复应直接使用 `final_answer.md` 的全文。
但**即使它不跑，Stop hook 也会再跑一遍**。这就是 Skill 和 hook 的区别。

`render v2` 的输出分为「已校验事实」和「模型陈述（未经校验）」两区；`answer_path` 绑定的是整份产物，
所以模型改写任何一区都会触发 `ANSWER_MISMATCH`。Stop hook 自己的 `verify` 现在默认也跑 G6；
`render --provenance` 与它使用同一道闸，Opt-out 是 `CALIPER_DISABLE_PROVENANCE=1`。

## 手工验证 hook

在任意测试目录（先建 `.caliper/enabled`）执行：

```powershell
$payload = @{
  cwd = "C:\path\to\project"
  session_id = "manual"
  stop_hook_active = $false
  last_assistant_message = "看多"
} | ConvertTo-Json -Compress

$payload | & "C:\Users\fore\AppData\Local\Programs\Python\Python314\python.exe" `
  "C:\Users\fore\WorkBuddy\2026-12-03-21-29-18\caliper\integrations\workbuddy-stop-hook\stop_hook.py"
```

没有 handoff 时应看到：

```json
{"hookSpecificOutput":{"hookEventName":"Stop","permissionDecision":"deny","permissionDecisionReason":"Caliper 门禁：未找到 caliper_handoff.json。..."}}
```

有合法 handoff 时，先跑 `caliper render`，把 `final_answer.md` 全文作为 `last_assistant_message`，并在 handoff 写
`answer_path`，才会得到 `"allow"`；如果只写 PASS handoff、不配 answer_path，会得到 `ANSWER_MISSING`。

## 状态与审计

| 路径 | 内容 |
| --- | --- |
| `.caliper/stop_state.json` | 同一 session 的尝试次数、上次提交指纹、上次状态 |
| `.caliper/audit.jsonl` | 每次 Stop 的完整报告：status、gate_status、claims、patches、failures、verdict、session_id、answer_binding、answer_sha256、answer_match |

`stop_hook_active` 为 `true` 表示这是上一次阻断后的重试，hook 不会把尝试次数清零；同一份结论原样重交会被识别为 `SAME`，直接阻断。

尝试次数默认上限 3，可用 `CALIPER_MAX_ATTEMPTS` 调整。达到上限后返回 `STUCK` 并继续 `deny` —— **不会自动放行**。要恢复，修结论、删掉 `.caliper/stop_state.json`，或临时移除 `.caliper/enabled` 后由人工处理。

## 必须知道的边界

1. **答案绑定默认开启，不建议关。** 正常路径下 answer 文件必须等于本次 render 产物，最终消息也必须与该文件一致，否则 `ANSWER_MISSING` / `ANSWER_MISMATCH` 阻断。只有迁移旧项目时才用 `CALIPER_ALLOW_UNBOUND_ANSWER=1`；关掉后它只校验 handoff 里的 `Verdict`，模型仍可能“handoff PASS、聊天另说一套”。它不判断渲染文本本身的投资逻辑，只保证文本与已校验结论是同一份。
2. **它不替代 `caliper verify` 的 CLI。** hook 是最后一道；模型仍应在生成过程中调用 `verify` 获取失败项，否则会浪费重试次数。
3. **`DEGRADED` 默认不放行**，因为降级意味着已有 claim 未通过校验。只有业务上明确接受“保留事实、方向归零”的交付，才设置 `CALIPER_ALLOW_DEGRADED=1`。
4. **数据包/口径表默认不信任**。`data_path` 和 `registry_path` 都在模型可写的工作区里，默认拒绝；确认来源可信后才分别设置 `CALIPER_ALLOW_DATA_PATH=1` / `CALIPER_ALLOW_CUSTOM_REGISTRY=1`。这不是密码学证明，只是把“默认可伪造”改成“显式信任”。
5. **hook 自身异常时脚本会输出 `deny`**，但“Python 没装/路径写错”这种平台级错误，WorkBuddy 可能只记 warning。装完务必按上面的手工验证跑一次。
6. **全局 hook + 没有 `.caliper/enabled` 的项目** 会放行，这是为了避免误伤；如果希望所有项目都强制门禁，设置 `CALIPER_REQUIRE=1`。
