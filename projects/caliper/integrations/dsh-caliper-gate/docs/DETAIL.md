# Caliper 结论门禁（DSH）v6

两层硬门禁：

1. `caliper_check` 工具在交付前跑 `caliper verify --provenance`；数据默认由插件按 `symbol + asof` 构建，`data_path` 默认拒绝，避免模型用自洽数据包自证。默认 `answerBinding=section` 时还会跑 `caliper render --provenance`，答复必须原样包含 render 产出的已校验事实块（缺块 → `ANSWER_MISMATCH` + `A002`），含块时收据绑定答复全文；块外正常回答用户问题，不整文替换。失败或 `ANSWER_MISMATCH` 通过 `tools/post-execute` 变成工具错误，模型在同一回合内返修。
2. `agent/turn-stopping` 检查最终答复的收据（session + workspace + answer SHA-256 + turn + TTL）；没有有效收据就 `agent.steer(...)`，同一答复重复失败达 `repeatLimit` 先给一次降级 steer，仍原样重复或达到 `maxAttempts` 才抛错让回合失败。

默认按项目启用（`.caliper/enabled` 或 handoff），全局安装不误伤普通项目；`mode=observe` 可先观察误杀。兼容 v1 `stop_hook.py` / `caliper_handoff.json` / `answer_path`，但 `backend` 默认是 `tool`，`auto` 只在 `toolGate` 关闭时才回退 handoff，工具门禁可用时不会退回弱路径；需要 v1 兼容时显式选 `handoff`。`answerBinding=unbound` 可恢复自由措辞，只记录调用时的 answer，不构成答复绑定；`text` 是它的废弃别名。

v4 额外收紧：最终答复读不到时按 `ANSWER_UNREADABLE` 失败关闭；回合号优先取 `ctx.agents.turnBoundaryOf(session).lastTurn`；工具总超时覆盖 `data build`、`verify`、`render` 三段；`provenance` 默认开启，`verify` 与 `render` 都传 `--provenance`；`backend` 默认 `tool`。render v2 将「已校验事实」与「模型陈述（未经校验）」分区，答复绑定不再把 `statement` 当已校验事实。

v4.1 补三条：`trigger=financial` 命中后对本会话粘性，避免把金融结论改写成自然语言绕过；同一答复连续未通过达到 `repeatLimit` 时抛 `CALIPER_GATE_REPEAT` 立即终止；`caliper render` 探测到不支持 `--provenance` 时去掉该参数重试并记住能力位。

v4.2 把工具阶段补齐：每次调用写 `event=tool-check` 审计；失败按 `session + turn` 逐次计数并在阻断文案里显示真实次数、超过 `maxAttempts` 明确提示重复提交无效；同一回合内相同答复命中可交付收据时直接复用，跳过 `verify`/`render`；工作区比较抽到 `workspace.js` 供门禁与工具共用；`trigger=financial` 同时看用户问题与答复文本，任一命中即对本会话粘性武装。

v4.3 收紧交付契约：`trigger=financial` 只对 A 股线索生效，纯美股/境外指数/盘中结论不会被拉进没有数据源的返修循环；`symbol+asof` 拒绝未来日期和超过 `data.maxAsOfAgeDays`（默认 10 天）的旧基准日；verify 退出码与报告状态、render 退出码与 verify 状态必须一致，旧版 render 遇到 DEGRADED 时失败关闭；`PASS`/允许的 `DEGRADED` 没有收据时 post-execute 按失败关闭。

v4.4 补边界细节：收据只绑定正整数 `turn`，0/负数按未绑定处理；`post-execute` 遇到非对象工具结果失败关闭；相对 handoff 名称和相对审计路径的符号链接不得指向工作区外。

v5 针对实测「答非所问 + 误结论」的结构性修复（插件 0.14.0 / caliper 0.8.0）：

1. **问题域路由**：`trigger=financial` 下先对最后一条用户问题分域（`classifyQuestionDomain`：个股 / 大盘 / 境外 / 未知 / 非金融）。大盘、指数、盘中、境外没有可复算日线数据源：答复含金融数字且无披露 → `L302 DISCLOSURE_REQUIRED`，steer 只要求直接回答 + 披露 + 出处；已披露 → 放行并写 `DOMAIN_OPEN` 审计。答复夹带个股方向结论（代码 + 方向词）仍须收据。个股粘性不再把后续大盘问题拖回返修循环。
2. **`answerBinding=section` 成为默认**：整文替换（render-once）会把模型对用户问题的回答整个换成 render 存根，是「答非所问」的直接来源；section 只要求逐字嵌入已校验事实块，块外自由回答，收据仍绑定全文哈希，过检后改写任何部分都会失配。
3. **重复失败先降级再终止**：`repeatLimit` 到达时先发一次降级 steer（只保留可复算事实与出处，删除方向性判断，推断段以「以下未经校验」开头），降级后仍原样重复才抛 `CALIPER_GATE_REPEAT`。每回合每份答复一次降级机会，`turn/end` 清理。
4. **render 口径披露行**：PASS/DEGRADED 头部固定输出「口径：A 股个股日线，截至基准日；盘中与实时变化不在本校验范围」，防止旧日线结论被读成当前盘中判断；该行不依赖当前日期，保持产物确定性。
5. **词表收紧**：`CN_EQUITY_MARKERS` 移除「两市」——它是大盘词，曾把指数答复误判成个股结论拉进无数据源返修；新增大盘/盘中词表与方向词表用于域路由。

v6 两项优化（插件 0.15.0 / caliper 0.9.0）：**门禁不侵入原始问题** + **最终输出说人话**。

1. **结论触发**：收据门禁只由答复中的个股方向性结论（代码 + 方向词）触发，不再由问题域或会话历史触发。问事实、问背景、问大盘、问外盘都正常回答；无方向的金融数字只要求披露（L302）。会话级粘性删除——它曾让问过一次股票后整个会话的所有答复都被扣押，是「答非所问、浪费对话和 token」的直接来源。
2. **回合级防逃逸**：`gatedTurns` 记录本回合已进入门禁；此后删掉方向词改写不能逃逸，要么拿收据，要么明确降级披露（`DOMAIN_OPEN / downgrade-accepted`）。`turn/end` 清理，新问题重新路由。防逃逸的安全意图保留，侵入性去掉。
3. **render v3**：标题改「校验附注」，summary 置顶作为结论，元信息压成一行，删掉重复的结论区、支撑行与冗长 footer；事实/陈述分区与注入防御不变。块更短更像人话，块外由模型自然语言完整回答。
4. **披露措辞人话化**：「以下数字未经独立复核」+ 出处；披露正则同时接受 复核/核实/独立 等自然表达与旧的「未经 caliper 复算」。提示词明确「门禁不改变回答的结构：先完整回答，再嵌块」。

v6.2 修一条实测污染链（插件 0.16.0，session-b28142da）：问「今日 A 股复盘」，模型 step2 先 `cat .caliper/verdict_intraday_*.json`（上一次 session-be1c79a8 的遗留），step38 把它当先例，主动给无关个股 603738 写 verdict、抓分钟线、嵌校验附注块；块里「方向：看空」触发 `hasStockDirection` → NO_RECEIPT → 5 次 caliper_check 才放行。约 20 步、46 分钟花在用户没问的个股上。

1. **块内方向不触发门禁**：`hasStockDirection` 先 `stripVerifiedBlocks` 去掉校验附注块再判定。块的方向标签是已校验结论的元信息，不是模型新下的判断；只看块外文本消除「门禁自己嵌的块触发门禁」的自触发。块外另有方向结论仍须收据，防逃逸不变。
2. **提示词去先例**：历史遗留 verdict/answer 文件不构成先例或模板，不照着旧 verdict 给当前问题之外的个股写结论。
3. **提示词去门票**：复盘/大盘/指数/盘中/境外/事实查询直接回答并披露，不挑无关个股（“测试标的”）写 verdict 当过门禁的门票。

口径与边界：

- **块剥离是结构匹配**：按 render v3 的标题行（`# 校验附注（…）`/`# 金融结论：已拒绝（REFUSED）`）到 footer 行（`由 caliper render v3 生成…`）整段移除；canonical 块逐字嵌入时必然命中。块被改写导致 footer 不匹配时不剥离，回退旧行为（保守）。
- **安全取舍**：块内方向不再触发收据门禁，意味着「大盘答复里嵌一份个股已校验块」不再被强制要收据。这是有意的——门禁只拦模型自己在块外下的方向判断；已校验块的真伪由工具级 section 绑定（A002）在 caliper_check 时保证，复盘类问题本就不该嵌个股块（由提示词去先例/去门票约束）。
- **先例污染靠提示词 + 工作区卫生**：插件无法阻止模型自行 `cat` 历史文件，只能靠提示词明说「不构成先例」并建议会话结束清理 `.caliper/verdict_*`、`answer_*`。

## v6.4 设计取舍

- **占位符一次过解决鸡生蛋**：section 要求 answer 含 render 块，但块要渲染后才有，模型被迫先本地复刻块格式或预留两次调用（实测 session-62cffd73 turn1 因此 cat 了 tool.js/gate.js/render.py/binding.js/messages.js 并本地复刻 render）。`composeSectionAnswer` 让模型在 answer 里写 `{{caliper_block}}`，工具渲染后替换、收据绑定成品答复、返回 `ANSWER_COMPOSED` + 成品全文，一次调用完成。
- **块由工具生成更安全**：自行嵌块时模型可能塞旧块/伪造块（虽有 `answerContainsSection` 与收据哈希兜底）；占位符路径的块完全由本次 render 生成，模型无法注入。
- **向后兼容**：不带占位符仍走原 `answerContainsSection`/`ANSWER_MISMATCH` 流程；占位符是可选便利，不改变既有契约。多个占位符替换为同一块。
- **去无谓取数靠提示词**：大盘宽度/涨跌家数无可靠免费源时模型曾逐页抓 25+ 页（turn2）。提示词改为抽样注明口径或列数据缺口；门禁不强制取数精度，避免为凑数字浪费回合。

## v6.8 设计取舍

- **预算不能当豁免**：v6.7 把「越预算」实现成 `turn-stopping` 早退，位置在所有检查之前，等于用时间换掉校验。慢回合恰恰是最容易出现未校验结论的回合（模型在长时间取数后急于收口），放开硬约束与门禁目的相反。改为「预算只取消 steer」：硬约束照常判定，不合规就抛 `CALIPER_GATE_BUDGET` 失败关闭——回合终止但不交付未校验结论。
- **失败关闭优于无限返修**：越预算后再 steer 只会把墙钟继续拉长（事故里模型一次 steer 能再跑几十分钟）。终止回合让用户明确看到「没通过」，比继续等待更省时间。
- **已合规答复不受影响**：PASS 收据、已披露的无方向复盘答复在越预算时照常放行，预算只影响需要返修的路径。
- **`TURN_BUDGET` 语义变化**：从「放行并记录」改为「只记录」，后续仍会写 PASS / DOMAIN_OPEN / 失败记录，审计可区分「预算到了」与「答复是否合规」。
- **测试产物不进仓库**：`r101` 假 runner 用 `args[args.indexOf('--out') + 1]` 取输出路径，而 `data build` 用 `-o`，`indexOf` 返回 -1 时落到 `args[0]`，把 verify 报告写成了 cwd 下的 `data` 文件并被提交。修 runner（按子命令分别取 `-o` / `--out`，缺参数直接返回失败码）+ 删文件 + `.gitignore` 去尾斜杠（原先只匹配目录）。
- **回归用例不能写死他人机器路径**：真实插值器回归原先硬编码 `/home/lucas/.local/node24/...`，换机器即 `ERR_MODULE_NOT_FOUND`，README 却写「0 fail」。改为多候选解析（环境变量 → `process.execPath` 推导 → 裸包名），解析不到就 skip，测试数如实标注。

## 口径与实测依据

以下是实现里刻意选择的判定口径，代码中不再以注释承载：

- **6 位数字不等于股票代码**：`NON_FINANCIAL_CODE` 排除「端口 / 错误码 / 订单号 / 编号」等工程语境前缀，避免把 `端口 330601 已开放` 当成个股线索。
- **用户意图只看最后一条用户消息**：会话里早先提过股票不代表当前问题仍是股票；域路由按当前问题分域，粘性只用于个股门禁路径内防措辞逃逸，两者职责分开。
- **大盘/境外早退的理由**：这些域没有 `symbol+asof` 可构建的数据源，逼模型写 verdict 只会产出编造的自洽断言；门禁能力边界之外的诚实性由披露（L302 / D002）承担。
- **返修文案的执行顺序（取数 → 写 verdict → 过闸 → 再输出长文）**：实测 session-1c812d88 先写完整篇长文才想起要收据，67 步、被打回 2 次；把顺序写进 steer 文案能显著减少返修轮数。
- **提示词三段式只对 unbound 生效**：render / section 模式下格式由 canonical 块决定，再给自由格式模板会诱导模型改写块内文字。
- **render-once 的复用标记**：整文替换后模型照发 canonical 即可命中收据，工具对同回合相同答复直接复用并标注，避免重复跑 verify/render。
- **`cordis.patch.yml` 选型**：`trigger: financial` 面向已启用门禁的项目降噪；`answerBinding: section` 在防换答案与保留正常问答之间取平衡，是 v5 默认。
- **D002 仍留在门禁路径内**：境外会话没有 `verified.json`，把 D002 抬到域路由之前会让每份外围报告都被要求披露（deliverable 测试明确断言此边界）；L302 只管聊天答复，不管交付物。
- **PASS 的含义边界**：收据只证明断言数字可复算；direction / summary / horizon 未经校验，由 render 标题分区与口径行向读者明示，不顶着「已校验」光环覆盖未校验陈述。
- **summary 不能由 render 代写**：summary 是模型陈述，render 只复述结构化事实；没有 summary 时直说缺什么，不拿元数据假装成结论。v3 把 summary 置顶是为了让附注先说人话，但紧随其后的标注行明确它未经语义校验。
- **chat_note 的由来**：门禁只能签 A 股个股日线 verdict，用户问的却常是盘中快照/大盘/事实查询；把「本回合实际回答」印出来，避免答复位置被 verdict 占据、用户的问题消失（实测 session-be1c79a8 连续五个回合如此）。section 绑定下实际回答在块外，chat_note 主要服务 render/render-once。
- **结论触发而不是问题触发**：问题里出现股票代码不等于答复给出了投资结论；按问题触发会把事实查询、背景介绍也锁进 verdict 循环。按答复中的方向性结论触发，门禁只拦它真正能校验的东西。
- **防逃逸为什么按回合而不按会话**：逃逸发生在同一回合被打回后的改写里；跨回合是用户的新问题，理应重新路由。会话级粘性把两者混在一起，代价是整个会话被扣押。
- **披露接受自然表达**：「未经独立复核」「未核实」与「未经 caliper 复算」等价；读者不需要知道内部工具名。普通免责声明（仅供参考、不构成投资建议）不算披露——它没有说明数字没被复算。
- **方向词表是启发式**：看多/看空/买卖/目标价/止盈止损等；隐含建议（「可以关注」）不在表内，靠降级披露与交付物闸兜底，不追求穷举。

安装：先在插件目录 `npm install`，再通过 Plugins → Add plugin 选择本目录，或 `dsh plugin --profile <profile> add link:<绝对路径>`。插件导出 DSH 原生 `Config` schema，运行时也复用同一份 schema 做深合并后的校验；`backend=tool` 且 `answerGate=true` 时若关闭 `toolGate`，启动阶段直接报错，避免回合门禁永远拿不到收据。Python 默认用 caliper 仓库的 `.venv`，可用 `CALIPER_PYTHON` / `CALIPER_REPO_ROOT` / `CALIPER_HOOK_SCRIPT` 覆盖。

完整配置、工具参数、状态机和故障排查见 `README.md` 与 `docs/DESIGN.md`；四种启用形态与自检见 `docs/INSTALL.md`。
