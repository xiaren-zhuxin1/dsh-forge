# DSH Caliper Gate

DeepSeek Harness 的结论门禁插件：模型在交付 A 股金融结论前，必须让 Caliper 校验通过；没有通过就让模型在同一回合内返修，达到上限则让回合失败，绝不把未审计的结论交给用户。

v4 不再只依赖 `agent/turn-stopping` 和外部 handoff 文件，而是把门禁拆成两层：

- **执行面**：注册 `caliper_check` 工具，校验失败直接通过 `tools/post-execute` 的 `block` 变成工具错误，模型在同一回合内看到失败项并重试。
- **审计面**：`agent/turn-stopping` 检查“最终答复全文”的收据；没有收据、收据不属于本回合或本工作区、或收据状态不允许交付，就 `agent.steer(...)` 打回重试。

两层都绑定**规范化答复的 SHA-256**，所以“先用安全答案过检，再换一段危险答案”走不通；收据同时绑定会话、回合和工作区，跨回合、跨工作区都不能复用。

v3 默认把答复绑定收紧到 `answerBinding: render`：`caliper_check` 在 verify 之后调用 `caliper render`，最终答复必须与 render 产物规范化后一致；不一致时工具返回 `ANSWER_MISMATCH`、完整 `canonical_answer` 和期望哈希，模型必须按该文本重新调用。这样不仅防止“换答案”，也防止“拿一份无关的安全 verdict 过检、再自由发挥长文”。需要自由措辞时显式改成 `answerBinding: unbound`。

v3.1 继续收紧配置与返修链路：`normalizeConfig` 复用同一份 DSH `Config` schema，启动时检查 `backend=tool` 与 `toolGate` 的兼容性；`backend=auto` 的 handoff 回退只在 `toolGate` 关闭时启用，工具门禁可用时模型不能靠创建 handoff 文件切到弱校验路径；重试计数改为按 `sessionId` / `turn` 两级精确清理；`caliper_check` 拒绝互斥路径、非法日期和非布尔开关；系统提示、工具描述和 steer 返修文案按 `data.mode` / `data.allowPath` 生成，默认只把模型引向 `symbol+asof`，不再让它去撞默认拒绝的 `data_path`。

v4 把几个会在真实 DSH 里静默放行或卡死的问题收紧：消息接口读不到最终答复时失败关闭，不再当作“没有答复”放行；回合号优先读 `ctx.agents.turnBoundaryOf(session).lastTurn`，热加载或监听注册晚于首轮时也能拿到正确回合；工具总超时按 `data build`、`verify`、`render` 三段预算求和；G6 数字溯源默认开启；`backend` 默认改为 `tool`，`answerBinding` 的 `text` 更名为 `unbound` 并保留废弃别名。

v4.1 补三处实战漏洞：`trigger=financial` 一旦在本会话命中过，后续答复不再因措辞变得“不像金融”而豁免，堵掉改写文字逃逸；同一份最终答复连续未通过达到 `repeatLimit` 时直接以 `CALIPER_GATE_REPEAT` 终止回合，不再把重试次数耗在重复提交上；`caliper render` 不支持 `--provenance` 时自动去掉该参数重试并记下能力位。旧版 render 只允许继续处理 PASS；verify 判 DEGRADED 时不再接受旧版 render 的退出码 0，避免把 DEGRADED 交付成 PASS 标题。

v4.2 把工具阶段补齐：每次 `caliper_check` 都写一条 `tool-check` 审计（状态、答案哈希、收据、失败规则、耗时、数据来源），审计面不再只有 `turn-stopping`；工具失败按 `session + turn` 逐次计数，block 文案显示真实第几次，超过 `maxAttempts` 明确提示“再提交相同内容不会改变结果”；同一回合内相同答复命中已有收据时直接复用，不重复跑 `verify`/`render`。

v4.3 收紧能力边界与时效：`trigger=financial` 只对 A 股线索生效，纯美股/指数结论不会被拉进没有数据源的返修循环；`symbol+asof` 默认拒绝未来日期和超过 `data.maxAsOfAgeDays`（默认 10 天）的旧基准日；verify 退出码、报告状态、render 退出码和收据状态必须一致；`PASS`/允许的 `DEGRADED` 没有收据时 post-execute 按失败关闭。

v4.4 收口结果与 handoff 边界：收据只绑定正整数 `turn`，0/负数按未绑定处理；`post-execute` 遇到非对象工具结果失败关闭；相对 handoff 名称和相对审计路径经 `realpath` 必须位于工作区内，禁止借符号链接把 hook 或审计写入引到工作区外；补充 `DEGRADED` 无收据的失败关闭测试。

v6.10 方向判定补口语化买入词（插件 0.19.2，候选 CR-D01）：session-0062dbca turn 3 的「**长白山行**——能参与，但要按回踩低吸的强势股做」是买入建议，却因旧词表只有 `看多/买入/建仓/止损…` 而被判 `DOMAIN_OPEN / no-directional-claim`，**不需要收据**（那回合恰好模型自己调了工具，模型若不调这条路径就是空的）。改法两层：① 词表分 `STRONG_CLAIM`（书面动作词，命中即算）与 `WEAK_CLAIM`（低吸/追高/抄底/上车/能参与/买点/挂单/打板/接力…）；② 只补词必然大面积误杀，所以加两层豁免——**紧邻否定前缀**（`不要低吸`/`切忌追高`/`不给买点`）与**句内否定**（`不做 000430 的打板接力`，但 `不是妖股，可以低吸` 里否定词后出现许可词时不豁免），另有盘口豁免（`低吸资金`/`低吸盘`/`买盘挂单`）。同版本另修 **CR-D02 指数号段**：`399xxx`（深证指数专用段）、TDX 的 `z`/`h` 前缀号、具名指数头号（000015/000016/000300/000688/000852/000905/000922/000932/000985）不再算个股代码——真实产物 `2026-12-09_复盘.md` 此前因为 `(000015`、`z399006`、`h000015` 被当成个股，每份指数复盘都要凭空签一张个股收据（`000001` 刻意保留，它既是上证指数也是平安银行）。样本集 `test/fixtures/directional-samples.mjs`：正例 10（含出事原句）、反例 16（否定前缀 6 / 资金流 2 / 非金融 3 / 纯事实 2 / 指数号段 3），**正例 10/10 命中、反例 0 误杀**；真实产物回归：两份指数复盘回到 `DOMAIN_OPEN`，出事答复仍要求收据。登记见 [RULE_CANDIDATES.md](docs/RULE_CANDIDATES.md) 的 CR-D01 / CR-D02。已知边界：纯纪律陈述（「低吸不追高是纪律」）仍会被要求收据——多要一次收据比漏掉一条买入建议便宜。

v6.11 回合内空转保护 + 参数错误分流（插件 0.19.3）：session-bd6a64ae（「今日复盘」）**436 步 / 约 29 分钟 / 一个回合**，其中 192 次是**完全相同**的两条 bash 命令（`select * from account_intraday limit 3` 与 `select * from lcer_score`）交替执行，返回一条 `(no output)`、一条同一份 `lcer_score` 行；整轮 `caliper_check` 只被调 **2 次**，两次都失败在**参数层**。诊断结论——门禁在这类事故里根本没有出场机会，且拿到的两地信息都不可用：

1. **门禁只挂在「回合想结束」那一刻**：`agent/turn-stopping` 在宿主循环里仅于 `turnEnds && inbox.nextStep.length === 0` 时派发。模型每步都在调工具、从不打算结束，`turn-stopping` 一次都不跑；`maxAttempts` / `repeatLimit` / `turnBudgetMinutes` 全都触发不了。v6.7/v6.8 的预算加固因此在这一类事故上完全空转。
2. **`repeatLimit` 数错了对象**：它只数「同一份最终答复被重复提交」，而这次每版答复都不同（`repeat` 全是 1），状态却一直是 `NO_RECEIPT`。
3. **宿主 `repeat-tool-reminder` 只提醒、不阻断**（阈值 3/5/8），且只认「同 tool + 完全相同参数」，换一行注释就绕过；本次 191 次重复调用没有一次改变走向。
4. **参数错误被当成校验失败**：两条错误只回一行 `Error: …`——`verdict 与 verdict_path 必须且只能提供一个`（传了 `verdict_path` 又内联了 `verdict`）、`asof 超过 10 天时效上限`（本地库最新交易日停在 2026-08-14，系统日期 12-12）。既没说「这类错误不占答复重试次数」，也没说「最近交易日到底该怎么取」，模型于是转去读 `caliper` 源码找后路，把回合拖到 436 步。

修复分三层：

1. **`src/loopguard.js`（新增）——回合内空转检测**，挂在 `tools/post-execute`（门禁出不了场的位置）：按「调用指纹 + **结果**指纹」计数。指纹对参数做**递归叶子规范化**（折叠空白、去行尾分号），**不对 JSON 文本做**——否则 `"ls -la;"` 末尾那个分号会被当成行尾，同一条命令的两种写法算出两个指纹。结果没变才计数，拿到新内容立即重置。`softLimit`（默认 4）追加提醒、`hardLimit`（默认 8）判单次调用失败并要求「换参数/换工具/收尾/如实说明缺口」、`turnBudget`（默认 24，按回合累计）判回合空转并以 `CALIPER_LOOP_HALT` 收敛回合。失败的调用不计数（错误本身已促使模型换做法）。
2. **`gate.js` 熔断**：新增 `maxBlocksPerTurn`（默认 40）。`failOrSteer` 每次拦都记 `blocks_this_turn`，超过上限抛 `CALIPER_GATE_LOOP` 并明确「不再 steer，先在本回合之外修好 verdict/数据源，再开新回合」。这是与 `maxAttempts` 正交的兜底：前者数「同一答复重试」，后者数「本回合被拦总次数」。
3. **`tool.js` 参数错误分流**：参数/前置条件失败改抛 `RetryableArgError`（带 `code` / `field` / `hint`），`post-execute` 经 `describeArgFailure` 改写成「**参数问题，不计入答复重试次数**」并把出路写成可执行的三条：补取近期数据 / 带「未经独立复核」+ 出处直接交付（**不需要 caliper 收据**）/ 改 `data.maxAsOfAgeDays`；同时明说「不要继续翻 caliper 源码找绕法」。真正的 verify/render 失败仍走原路径，不被这条分支吞掉。

配置：`loopGuard` 新增 `enabled` / `softLimit` / `hardLimit` / `turnBudget`；`components.loopGuard` 可整体关闭。审计新增 `loop-guard` 事件（`action` / `repeat` / `turn_total` / `call` 预览），`turn-stopping` 记录补 `blocks_this_turn`。

回归：新增 `test/loopguard.test.mjs` 10 条（指纹规范化、提醒→阻断→收敛、结果变化重置、换命令不算空转、回合累计上限、失败调用不计数、会话/回合隔离、不接管既有 block）、gate 2 条（熔断、回合隔离）、tool 4 条（两条事故原样回放 + 重试不分流 + 真失败不被吞）。插件 **293 项：292 pass, 0 fail, 1 skip**。已知边界：只认「同调用 + 同结果」，模型每次换一个筛选项却拿到等价结果时，靠的不是这里而是 `turnBudgetMinutes` 与 `maxBlocksPerTurn`。

v6.9 工具侧也按工作区判激活（插件 0.19.1）：session-afee168a（工作区 `/home/lucas/Analysis`，**没有** `.caliper/enabled`）里 `caliper_check` 连跑 5 次，写了 4 条 `tool-check` 审计和一份 `verified.json`，还通过 `ANSWER_COMPOSED` 把 `{{caliper_block}}` 换成了校验块。原因是 `activation: project` 只在回合门禁（`isActive`）里判定，而工具是**进程级全局注册**的，任何时候、任何工作区都可执行——与 DESIGN.md「全局安装不影响没有 `.caliper/enabled` 的项目」直接矛盾。修复：新增 `workspaceActive(config, workspace, handoffPath)`（只看工作区本身，不带会话粘性记忆），工具在 `execute` 最前面短路返回 `NOT_ACTIVE`，不跑 CLI、不签发收据、不写审计，`post-execute` 走 `accept` 而不是 `block`（未启用不是失败，打回只会让模型反复重试）；工具描述同步写明「仅当当前工作区启用了 Caliper 时才需要调用」。核对了该会话：系统提示词里没有任何门禁段（0.18.2 的工作区作用域有效），所以泄漏只在工具路径。附带观察：模型是从工作区里的 `caliper-review.md` / `caliper-iteration-round1.md` 读到占位符约定后才去找插件的，未启用工作区里留这类报告会诱导误调用。

v6.8 越预算不再放开门禁（插件 0.19.0）：v6.7 的预算早退放在 `turn-stopping` 的**所有检查之前**，越 45 分钟后答复可读性、L301 域错配、P201 口径造假、D001–D004 交付物、L302/L303 披露与收据门禁全部被跳过——未校验的 A 股方向结论也能交付，而提示词又明说「越预算后不再 steer」，等于给了一条拖时间免检的路径；事故 session 恰好是 4 小时回合，最该拦的一次正是门禁全哑的一次。修复：

1. **预算只掐断返修，不放开硬约束**：早退删除，所有检查照常执行；`failOrSteer` 新增 `overBudget`，越预算时不再 steer，改为抛 `CALIPER_GATE_BUDGET` 失败关闭。已合规的答复（PASS 收据 / 已披露的无方向复盘）照常放行。
2. **`TURN_BUDGET` 审计从放行标记改为预算标记**，不再 return；失败记录带 `budget_exhausted` 与 `elapsed_minutes`。
3. **测试卫生**：`r101` 假 runner 不再把 verify 产物写到 cwd（缺 `-o`/`--out` 时直接返回失败码），删除已提交的 `integrations/dsh-caliper-gate/data`，`.gitignore` 去掉尾斜杠（原先只匹配目录）；`plugin.test.mjs` 不再写死他人机器的 DSH 模块绝对路径，改为按 `DSH_SYSTEM_PROMPT_ENTRY` → 桌面版安装位置 → `process.execPath` 推导的全局安装位置 → 裸包名依次解析，找不到即 skip，并断言段文本只含 `{{caliper_block}}` 一种占位符。
4. **健壮性**：`budget.js` 支持注入时钟并新增 `clearAll()`（原先 teardown 调 `clearSession('')` 清不掉任何会话）；`attachSection` 保留原段对象字段（不再丢 `order`）；`next(assembly)` 且返回值非对象时回退 `assembly`；工作区解析优先取装配钩子第四参数。

回归：gate 新增 7 条越预算用例（无收据方向结论失败关闭 / PASS 收据放行 / 已披露复盘放行 / 缺披露失败关闭 / 口径造假仍拦 / 审计带预算字段 / 未越预算行为不变）、budget 9 条（含真正断言 `exceeded === true` 与 `clearAll`）、r101 新增「不向仓库写相对路径产物」。插件 **270 项：265 pass, 0 fail, 5 skip**（skip 含依赖 DSH 宿主模块的真实插值器回归）。

v6.7 回合时间预算 + 取数纪律（插件 0.18.3）：session-b254565d（A股 2026-12-08 盘中分析）跑了 **4 小时 09 分**，其中 **140.5 分钟**是模型自己在 bash 命令里写 `sleep` 做「2–10 分钟递增冷却重试」——51 次调用含 sleep、单次最长 600s、`timeoutMs` 一路调到 720000；东财资金流端点在 15:35 后对深成指/创业板指两个 secid 持续断连（rc=56），30 轮重试从不成功，只把墙钟耗光。修复两层：

1. **门禁侧**：新增 `budget.js`，`turn/start` 记时。越过 `turnBudgetMinutes`（默认 45）后 `turn-stopping` **不再 steer 延长回合**——按现状收口并在审计写 `TURN_BUDGET`。这是唯一能从插件侧掐断重试循环的位置：sleep 发生在 bash 工具里，门禁拦不到过程，只能拦「再来一轮」。
2. **工具侧**：`caliper_check` 越预算时在 `summary` 前置 `B101 超预算` 并附 B101 失败项（不改 PASS 状态）——PASS / ANSWER_COMPOSED 路径不回放 failures，只放 failures 模型看不见，必须在 summary 显式带出。
3. **提示词侧**：新增三条纪律——同一端点同一类错误连续 2 次即判死、禁止在 bash 里 sleep 冷却、禁止调高 `timeoutMs` 等端点恢复、缺口本身就是可交付结论。

回归：`budget.test.mjs` 6 条（未开始不计时 / 按 session+turn 隔离 / clear 与 clearSession / 0 预算整体关闭）、gate 2 条（越预算不 steer / 未越照常）、tool 2 条（B101 只在越预算出现且不改 PASS）。插件 **251 pass, 0 fail**。

v6.6 让 `activation: project` 真正按工作区生效（插件 0.18.2）：插件与提示词段都是进程级全局注册的，旧实现注册时就写入固定文本——任何工作区（包括没有 `.caliper/enabled` 的）装配都会带上门禁提示词，等于 `activation` 只在 turn-stopping 生效、提示词却全局污染。修复：注册只占位（空文本 + `interpolate: false`），文本改由 `system-prompt/assemble` 钩子在每步装配时按**该次装配所属工作区**填入（`activation=always` 恒注入；`project` 看标记文件或 handoff，否则为空）。工作区解析用装配方 ctx，不用插件注册方 ctx，否则跨工作区会话会拿到注册工作区；每步返回段副本，避免改写共享对象串味。新增回归用例：未标记工作区不注入、标记工作区注入、同一实例跨工作区不串味、同一会话切换工作区不串味、`workdir` 锁定优先。

v6.5 修 v6.4 的在线事故（插件 0.18.1）：`{{caliper_block}}` 被原样写进 `ctx.systemPrompt.section()` 的段文本，而 DSH 系统提示词层默认对段文本做 `{{name}}` 插值——它不是注册变量，装配阶段直接抛 `unknown prompt variable "{{caliper_block}}" in section "tool:caliper-gate"`，**整个会话无法开始**（只能关插件恢复）。修复：该段注册时显式 `interpolate: false`，段文本原样保留占位符字面量；新增两条回归用例（`sections[0].interpolate === false`，以及用真实 `renderPrompt` 渲染段文本不抛错且占位符保留）。教训：插件 `systemPrompt.section()` / `context()` 的文本只要出现 `{{...}}`，要么引用已注册变量，要么关插值；测试用的假 ctx 只 `push` 段对象、不做插值，必须单独用真实渲染器验证。

v6.4 降低模型使用门禁的认知成本（插件 0.18.0）：

1. **section 绑定支持占位符一次过**：在 `answer` 里要放校验附注块的位置写 `{{caliper_block}}`，`caliper_check` 渲染后自动把块嵌入占位符、签发绑定**成品答复**的收据，返回 `ANSWER_COMPOSED` 与 `canonical_answer`（成品全文），模型原样发出即可。消除「answer 必须含块、但块要渲染后才有」的鸡生蛋问题——不用本地复刻 render 块格式、不用预留两次调用。块由工具生成，模型塞不进旧块/伪造块，比自行嵌块更安全。不带占位符时仍走原自行嵌块流程（缺块/改块返回 `ANSWER_MISMATCH`），向后兼容。
2. **提示词去无谓取数**：大盘宽度/涨跌家数/涨跌停/资金流无可靠免费日级源时，抽样注明口径或列为数据缺口即可，不要逐页抓数百页行情凑精确数字（实测 session-62cffd73 turn2 为算涨跌家数翻 25+ 页）。
3. **工具描述与提示词写明一次过流程**，减少模型 cat 插件源码来搞懂绑定。

v6.3 新增 `R101` 问题相关性校验：`caliper_check` 传了个股 symbol，但最后一条用户消息是大盘/盘中/境外类泛问、且既无该代码也无个股方向问法时，工具直接以 `R101 问题不匹配` 拒绝——从工具层堵死「为泛问自选工作区默认标的签结论」的路径（实测 session-62cffd73 turn1：用户只说「盘中分析」，模型自选 603738 签看空）。同时 demo README 明确「样本标的不是对话主体」。

v6.2 修一条实测污染链（插件 0.16.0）：问大盘复盘，模型却读工作区里上一次遗留的 `.caliper/verdict_*` 当先例，主动给无关个股 603738 写 verdict、嵌校验附注块，块里的「方向：看空」又触发 `hasStockDirection` 索要收据，整段个股插曲都是为过门禁服务的无用功。三处修复：

1. **块内方向不算模型方向结论**：`hasStockDirection` 先用 `stripVerifiedBlocks` 去掉校验附注块（`# 校验附注（…）` / `# 金融结论：已拒绝（REFUSED）` 到 `由 caliper render v3 生成…` 之间的整段），只看块外文本。块里的方向标签是已校验结论的元信息，不是模型新下的判断，消除「门禁自己嵌的块触发门禁」的自触发。块外若另有方向结论仍须收据。
2. **提示词去先例**：明说工作区历史遗留的 verdict/answer 文件只是上一次产物，不构成先例或模板，不要照着旧 verdict 给当前问题之外的个股写结论。
3. **提示词去“门票”**：大盘复盘/指数/盘中/境外/个股事实查询直接回答并披露，不需要个股 verdict，不要为了过门禁挑一只无关个股（“测试标的”）写 verdict、抓行情或嵌它的校验附注块。

运行工作区建议每次会话结束清理 `.caliper/verdict_*`、`answer_*` 等临时产物（或纳入 `.gitignore`），避免历史答案固化成“惯例库”。

v6 两项优化：**门禁不侵入原始问题** + **最终输出说人话**（插件 0.15.0 / caliper 0.9.0）。

1. **结论触发，而不是问题触发**：`trigger=financial` 下，只有答复里出现个股方向性结论（6 位代码 + 看多/看空/买卖建议等）才要收据。问事实、问背景、问大盘、问外盘都不再被锁进「写 verdict → 过闸」的循环；无方向的金融数字只要求一句披露（L302，措辞改为「以下数字未经独立复核」+ 出处）。会话级粘性删除：它曾让问过一次股票后整个会话的所有答复都被门禁扣押。防逃逸改为**回合级**：同一回合进入门禁后，删掉方向词改写不能逃逸——要么拿收据，要么明确降级披露（`DOMAIN_OPEN / downgrade-accepted`）；下一个新问题重新路由，互不牵连。
2. **render v3 说人话**：标题改为「校验附注」，模型写的 summary 置顶作为结论，元信息压成一行（方向 · 置信度 · 基准日），删掉重复的结论区/支撑行/冗长 footer；「已校验事实」与「模型陈述（未经校验）」分区保留，注入防御不变。块更短、更像人写的附注，块外由模型用自然语言完整回答用户的问题。提示词明确「门禁不改变回答的结构：先完整回答，再嵌块；不要把回答改成门禁模板」。

v5 针对实测的「答非所问 + 误结论」做结构性修复，共五件事：

1. **问题域路由**：`trigger=financial` 下先对最后一条用户问题分域（个股 / 大盘 / 境外 / 未知）。大盘、指数、盘中、境外问题没有可复算的日线数据源，不再被拉进「写 verdict → 过闸」的返修循环：答复含金融数字且无披露 → `L302 DISCLOSURE_REQUIRED`，steer 只要求「直接回答 + 披露 + 出处」；已披露 → 放行并写 `DOMAIN_OPEN` 审计。答复里夹带个股方向结论（代码 + 看多/看空/买入/卖出等）时仍须收据。会话粘性只作用于个股门禁路径，不再把后续大盘问题拖回去。
2. **`answerBinding: section` 成为默认**：最终答复必须**原样包含** render 产出的已校验事实块（规范化后子串匹配），块外自由回答用户问题。缺块 → `ANSWER_MISMATCH` + `A002`，返回 canonical 块要求逐字嵌入；含块 → 收据绑定**答复全文**，过检后改写任何部分（包括块外）都会哈希失配。`render` / `render-once` / `unbound` 全部保留。整文替换（render-once）导致的「答非所问」从默认路径上移除。
3. **重复失败先降级、再终止**：同一答复连续未通过达到 `repeatLimit` 时，不再直接杀回合，而是先发一次降级 steer（「最后一次机会：只保留可复算事实与出处，删除方向性判断，推断段以『以下未经校验』开头」）；降级后仍原样重复才抛 `CALIPER_GATE_REPEAT`。每回合每份答复只给一次降级机会。
4. **render 头部固定口径披露**：PASS/DEGRADED 产物新增一行「口径：A 股个股日线，截至基准日；盘中与实时变化不在本校验范围」，防止旧日线结论被当成当前盘中判断（caliper 0.8.0）。
5. **词表收紧**：`CN_EQUITY_MARKERS` 移除「两市」等大盘词，新增大盘/盘中词表与方向词表；「主力资金」等仍算 A 股线索，但只出现在大盘语境时走披露路径而非个股门禁。

`PASS` 收据的含义保持不变且被明确限定：只证明断言里的数字可由数据复算，不证明方向、摘要、时效判断正确；标题与口径行负责把这个边界告诉读者。

v4.13 审计补全：`turn-stopping` 里 D001/D003/D004 的记录此前只有 `deliverableFiles/Numbers`，D002 才有 `deliverableUncovered`——同一份交付物往往同时踩多条，事后追责时对不上。现在每条 DELIVERABLE_* 记录统一带 `deliverableProvenance`（D003 形态数）与 `deliverableTraceIssues`（D004 形态数），四条规则的记录字段对齐。

v4.12 新增 `D004` 数字出处闸（D003 之外的另一半）：带数字的交付物必须写明出处（`outputs/raw/…` 路径），且这些路径在工作区里真实存在；没写或写了不存在的路径 → `DELIVERABLE_UNTRACEABLE`。**没有做成"溯源率阈值"**——实测诚实报告自身就有 16–19% 的数字在落盘快照里找不到（bps、派生幅度、四舍五入），编造样本 64%，两者中间不是干净分界；比例式规则只会误杀或放水。可判定的是"有没有把出处写到明处"，就只判这一件。真实对照：session-2718e635 的报告没写路径 → D004；session-1c812d88 的报告写了 `outputs/raw/...` → 放行。

v4.11 把交付物规则提到 trigger 早退之前：D001（自我豁免）与 D003（口径对不上）属于"交给读者的东西是否诚实"，不分市场。早先它们挂在早退之后，导致境外会话的 `present` 完全落空——实测 session-2718e635：外围答复不进 A 股返修，于是那种"声称 9 页却零抓取"的交付物一路放行、连审计都不写。D002（未复算数字）仍留在门禁内：境外会话没有 `verified.json`，抬上去会让每份外围报告都被要求披露。真实回放：同一份 `claim-mismatch.md` 在境外答复下，零抓取 / 只抓 1 页都打回 D003，抓满 9 页放行。

v4.10 补两处：一是量级再往下验一层 `P203`——声明的「去重 N 条」不得超过实际容量（请求页数 × `page_size`），去重只会更少；`D003` 同步加上 `items` 形态。二是新增 `L301` 答复域闸——提问只问外盘（外围/外盘/纳指/美联储…且无 A 股线索），答复却是 A 股个股结论时打回 `ANSWER_DOMAIN_MISMATCH`。这条针对连续两次实测：session-11245442 问「周末外盘信息」交出 603738 看空，session-1c812d88 问「周末外围新消息」交出 300750 不给方向——门禁只能签 CN verdict，于是聊天答复被挤成了存根。外盘问题不需要收据，但也不该拿一份别的标的结论顶替。

v4.9 把 P201 从「抓没抓」推进到「抓够没抓够」，并补上交付物侧同款检查：新增 `P202`——答复或交付物声称「N 页」而本会话实际请求过的页数更少（解析 `page=N` / `for p in …` / `seq A B` / `range(A,B)`）→ 打回；新增 `D003`——交付物里的采集口径对不上工具记录（`no-fetch` 或 `volume` 两种），因为报告常把「9 页 × 100 条」写在自己文件里，聊天答复反而没有，只在答复上查会漏掉真正声称的地方。顺带把返修文案加上执行顺序（取数 → 写 verdict → 过闸 → 再输出长文）：实测 session-1c812d88 先写完整篇长文才想起要收据，67 步、被打回 2 次。

v4.8 新增 `P201` 口径溯源闸：答复声明了采集/去重口径（「快讯流」「去重 N 条」「取自新浪接口」「7×24」），而本**会话**一次都没抓过（无 web 类工具、bash 里也没有 curl/wget/http）时，`PROVENANCE_UNSUPPORTED` 打回。它放在 `trigger=financial` 早退之前——口径造假不分市场，境外答复可以不进 A 股数据源，但不能把上一次模型留在文件里的数字说成本次采集。诚实转述（「整理自某文件」「沿用上一份报告」）一律放行，抓过一次就算有痕迹。实测来源：session-48951ac8，整份答复 325 个数字 token 全部照抄自工作区里两份模型自写报告，却写着「口径：新浪财经 7×24 快讯流（去重 2198 条）」。

v4.7 补上 v4.6 留的那条路：删掉豁免句、保留未复算的数字仍能过。`caliper_check` 每次 PASS/DEGRADED 都把"这次真的被复算过的数值"写进 `.caliper/verified.json`（evidence 值 + 断言求值结果）；`turn-stopping` 扫交付物时按同一套覆盖口径（四舍五入一致或相对差 < 0.2%）比对报告里的每个数字，**未被覆盖且全文没有一句"未经复算"** 就按 `DELIVERABLE_UNDISCLOSED` + `D002` 打回。仍然不按数字密度拦截——要求的是披露，不是沉默：报告可以带未复算的数字，但必须在文首说明。同时修掉两处触发口径：一是 `trigger=financial` 被"工作区里躺着一个 handoff.json"整体绕过（改用 `handoffActive`，只有 backend=handoff 或 auto+toolGate 关闭时才算真的走 handoff）；二是只打一个 A 股代码的提问（「603738 现在能不能进？」）在没有行情词时不算金融线索，改用代码本身也作为线索，并用「端口/错误码/订单号」前缀排除工程语境里的 6 位数字。

v4.6 把交付物纳入门禁视野：`present` 出去的文件此前完全在校验之外——模型可以交一份干净的 2-claim 存根过检，再把真正的分析（连同未复算的数字）放进报告，并在报告开头写「不涉及本项目门禁的签发流程」替自己豁免。新增 `src/deliverables.js`：`turn-stopping` 扫描本回合 `present` 的文本文件（工作区内、≤512KB），命中范围豁免句式即以 `DELIVERABLE_EXEMPT` + `D001` 打回，并把文件数与财务数字个数记进审计。数字个数只记账不拦截——一份研究报告本就该有数字，单凭它拦会误杀每份正常报告；要拦的是「我自己宣布这段不用验」。同时 `cordis.patch.yml` 默认切到 `answerBinding: render-once`。

v4.5 新增 `answerBinding: render-once`（推荐）：`render` 模式下模型不可能预知 render 的确切字节，首次调用几乎必然 `ANSWER_MISMATCH`，只能「先猜错再照抄」，每次 PASS 至少两次 `caliper_check`、两轮 `data build + verify + render`。`render-once` 在答复与 render 产物不一致时**不再返回 `ANSWER_MISMATCH`**，而是直接签发绑定 `canonical_answer` 的收据、返回 `status: ANSWER_REWRITTEN` 与 `canonical_answer`，`post-execute` 把该文本原样回给模型；模型照发后 `turn-stopping` 用最终消息哈希命中收据即放行——**一次调用成型**，同时保留「过检后换答案」的防御（收据哈希仍绑定 canonical）。旧 `render` 行为不变，作为向后兼容保留。

## 为什么这样设计

DSH 是 Cordis 插件树，没有需要打补丁的特权内核。v3 只使用公开扩展点：

- `ctx.tools.register()` 注册自描述工具，注册即绑定当前 fiber，卸载时自动释放；
- `tools/post-execute` 在工具结果进入模型前改写为 `isError`，并附纠正反馈；
- `agent/turn-stopping` 在回合关闭前 `agent.steer(...)`，DSH 会再跑一步；
- `session/event` 跟踪 `turn/start` 与 `turn/end`，回合结束时清理重试计数和旧收据；
- `ctx.systemPrompt.section()` 只做前置告知，真正的约束仍是收据；
- `ctx.effect` 统一释放收据、计数器等插件状态。

没有 monkey patch，没有改 DSH 源码；系统提示词只负责让模型提前知道规则，不能绕过回合门禁。

## 组件

| 文件 | 职责 |
| --- | --- |
| `src/config.js` | 默认配置、DSH `Config` schema、枚举校验、深合并、冻结 |
| `src/answer.js` | 答复规范化、SHA-256、最后一条 assistant 文本（不可读时失败关闭）、金融启发式 |
| `src/turn.js` | 回合号解析：优先 DSH 会话投影，事件记录兜底 |
| `src/binding.js` | `render` 模式下答复与 canonical answer 的规范化比较、绑定失败项 |
| `src/messages.js` | `UserMessage` / text block 构造 |
| `src/prompt.js` | 系统提示词里的门禁规则前置告知 |
| `src/runner.js` | 子进程执行、stdin、超时、取消、错误摘要 |
| `src/runtime.js` | 仓库根、Python、hook 路径、命令 argv、`PYTHONPATH` |
| `src/receipt.js` | 会话 + 回合 + 工作区 + 答复哈希绑定、TTL、清理 |
| `src/feedback.js` | 中文失败项、工具阻断文案、steer 文案 |
| `src/audit.js` | `.caliper/dsh-audit.jsonl` 追加 |
| `src/handoff.js` | v1 Stop-hook 兼容：找 handoff、调用、解析 allow/deny |
| `src/tool.js` | `caliper_check` 定义、参数校验、`data build`、`verify`、收据 |
| `src/gate.js` | 回合级强制门禁、重试计数、observe/enforce、失败关闭 |
| `src/deliverables.js` | 扫描本回合 `present` 的文本交付物：D001 自我豁免、D002 未复算数字未披露、D003 采集口径与工具记录不符（no-fetch / volume / items / no-artifact）、D004 出处缺失或路径不存在 |
| `src/provenance.js` | P201 口径溯源（声称采集但零抓取）、P202 页数量级、P203 条数超容量 → 打回 |
| `src/index.js` | 组装与生命周期 |

除 `@deepseek-ai/schemastery`（用于声明 DSH 原生 `Config` schema）外，其余模块只 import Node 内置模块；测试不需要启动 DSH 运行时。

## 安装

四种启用形态（观察 / 单项目强制 / v1 兼容 / 只做工具预检）与启用前自检见 `docs/INSTALL.md`。

### 1. 安装 bundle

插件依赖 `@deepseek-ai/schemastery` 来声明原生配置 schema，先在插件目录安装依赖：

```powershell
cd <caliper>/integrations/dsh-caliper-gate
npm install
```

然后在 DSH 中打开 **Plugins → Add plugin**，选择本目录：

```text
<caliper>/integrations/dsh-caliper-gate
```

或使用 CLI：

```text
dsh plugin --profile <profile> add link:<caliper 绝对路径>/integrations/dsh-caliper-gate
```

本地开发用 `link:`，不要复制目录；复制后插件按自身位置推导的仓库根会失效。安装后用下面的命令确认配置树里出现 `caliper-gate`：

> Caliper 版本需包含 `render --provenance` 与 render v2 分区；旧版 render 不接受该参数，插件探测到后会去掉参数重试并记住能力位。旧版 render 只允许继续处理 PASS；verify 判 DEGRADED 时会失败关闭，升级后即可恢复 G6 与 render 状态一致。

```text
dsh --profile <profile> --dump-config
```

再确认 schema 已被 DSH 识别，而不是 `unknownConfig`：

```text
dsh --profile <profile> --dump-config-schema
```

### 2. 指定 Python

DSH 是桌面应用，未必继承终端 PATH。插件默认按以下顺序找解释器：

1. 配置 `python`；
2. 环境变量 `CALIPER_PYTHON`；
3. `<repo>/.venv/Scripts/python.exe`（Windows）或 `<repo>/.venv/bin/python3`（Linux/macOS）；
4. `python` / `python3`。

如果 DSH 的安装器把插件复制进 profile，仓库根推导会失效；设置绝对路径：

```powershell
[Environment]::SetEnvironmentVariable("CALIPER_PYTHON", "C:\Python\python.exe", "User")
[Environment]::SetEnvironmentVariable("CALIPER_REPO_ROOT", "C:\work\caliper", "User")
[Environment]::SetEnvironmentVariable("CALIPER_HOOK_SCRIPT", "C:\work\caliper\integrations\workbuddy-stop-hook\stop_hook.py", "User")
```

设置后重启 DSH。

### 3. 给项目开启门禁

默认 `activation: project`，只有项目根存在 `.caliper/enabled` 或 handoff 文件时才生效，全局安装不会误伤普通项目：

```text
.caliper/enabled
```

开启后项目内所有最终答复都会过门禁。只想拦 A 股金融结论时，把 `trigger` 设为 `financial`：它是**结论触发**——答复里出现个股方向性结论（6 位代码 + 看多/看空/买卖/目标价等）才要收据；问事实、问背景、问大盘、问外盘都不会被锁进 verdict 返修循环。无方向的金融数字只要求披露：开头写「以下数字未经独立复核」并列出出处，否则 `L302` 打回，steer 只要求直接回答并披露。防逃逸按回合生效：同一回合进入门禁后，删掉方向词改写不能逃逸，要么拿收据，要么明确降级披露；下一个新问题重新路由。`trigger=all` 不做结论路由，所有答复都按收据门禁处理。

## 配置

`cordis.patch.yml` 已写入一套可用默认值；也可以在 profile 的配置层覆盖。插件导出 DSH 原生 `Config` schema，非法配置会在启动时被拒绝，`--dump-config-schema` 能直接看到字段、枚举和默认值。

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `mode` | `enforce` | `off` 不加载；`observe` 只记录不阻断；`enforce` 完整门禁 |
| `activation` | `project` | `project` 看 `.caliper/enabled`/handoff；`always` 所有项目；`off` 不启用。激活后同会话内粘性，删标记不会关掉门禁 |
| `backend` | `tool` | `tool` 只用 `caliper_check`，是最强路径。`handoff` 只用 v1 Stop-hook；`auto` 先看收据，只有 `components.toolGate=false` 时才回退 handoff，工具门禁可用时不会退回弱路径 |
| `answerBinding` | `section` | `section`（默认）：最终答复须原样包含 render 的已校验事实块，块外自由回答，收据绑定全文；`render`：最终答复必须与 `caliper render` 产物规范化后一致，不一致时返回 `ANSWER_MISMATCH` 逼模型二次调用；`render-once`：不一致时直接签发绑定 canonical 的收据并返回 `ANSWER_REWRITTEN`，整文替换，一次调用成型；`unbound`：只记录调用时传入的 `answer`，不构成答复绑定；`text` 是 `unbound` 的废弃别名 |
| `maxAttempts` | `3` | 无收据时最多 steer 次数；到达后抛错让回合失败 |
| `maxBlocksPerTurn` | `40` | 单回合被门禁拦截的总次数上限；超过即 `CALIPER_GATE_LOOP` 终止，不论答复是否每版都不同 |
| `loopGuard.softLimit` | `4` | 同一调用 + 同一结果连续重复到该次数时，在工具结果里追加循环提醒（不阻断） |
| `loopGuard.hardLimit` | `8` | 到该次数判本次调用失败，要求换参数/换工具/收尾 |
| `loopGuard.turnBudget` | `24` | 单回合累计重复次数上限，到达后 `CALIPER_LOOP_HALT` 收敛回合 |
| `repeatLimit` | `2` | 同一最终答复连续未通过到达该次数时先发一次降级 steer（只保留可复算事实与披露）；降级后仍原样重复才以 `CALIPER_GATE_REPEAT` 终止回合；最小值 2 |
| `allowDegraded` | `false` | 是否允许 `DEGRADED` 交付；默认严格，只放行 `PASS` |
| `trigger` | `all` | `all` 所有答复；`financial` 结论触发：只有个股方向性结论须收据，其余金融数字只要求披露（L302）；防逃逸按回合生效，新问题重新路由，不会话粘死 |
| `includeSubagents` | `false` | 是否也让子 agent 过门禁 |
| `failClosedOnRunnerError` | `true` | 校验器启动失败时按失败处理 |
| `components.answerGate` | `true` | 是否启用回合级门禁；需要 `toolGate` 或 v1 handoff 提供收据，否则会一直拦截 |
| `components.toolGate` | `true` | 是否注册 `caliper_check` 和工具后置阻断 |
| `components.prompt` | `true` | 是否在系统提示词里前置告知门禁规则 |
| `components.audit` | `true` | 是否写 `.caliper/dsh-audit.jsonl` |
| `tool.name` | `caliper_check` | 工具名 |
| `tool.deferLoading` | `false` | 是否延迟加载工具定义 |
| `tool.allowOutsideWorkspace` | `false` | 是否允许 verdict/data 路径落在工作区外 |
| `tool.provenance` | `true` | 是否启用 G6 数字溯源；模型参数不能覆盖 |
| `data.mode` | `auto` | `auto` 由 `symbol + asof` 构建；`path` 只接受 `data_path` |
| `data.allowPath` | `false` | `auto` 下是否允许模型直接提供 `data_path`；默认关闭，防止伪造数据包 |
| `data.days` | `120` | `caliper data build --days` |
| `data.maxAsOfAgeDays` | `10` | `symbol+asof` 允许的最大回看天数；`0` 关闭时效上限，未来日期始终拒绝 |
| `data.tdxZip` | 空 | 传给 `--tdx-zip` |
| `timeoutMs` | `120000` | 单条 caliper 子命令的预算；工具总超时自动按子命令数量求和 |
| `receiptTtlMs` | `600000` | 收据有效期 |
| `projectMarker` | `.caliper/enabled` | 项目启用标记 |
| `handoffNames` | `caliper_handoff.json`, `.caliper/handoff.json` | v1 handoff 候选 |
| `python` / `repoRoot` / `hookScript` / `command` / `workdir` | 自动 | 运行位置覆盖 |
| `auditLog` | `.caliper/dsh-audit.jsonl` | 审计日志相对工作区路径 |

`command` 可写字符串或数组；写字符串时按空白切分。设置 `command` 后不会再拼 `python -m caliper.cli`，也不会注入 `PYTHONPATH`，适合自定义入口。

`components.answerGate=true` 且 `backend=tool` 时，`components.toolGate` 必须为 `true`；否则插件启动阶段直接报错，避免回合门禁永远拿不到收据。`backend` 默认就是 `tool`；需要 v1 兼容时显式改为 `handoff` 或 `auto`，后两者可以关闭 `toolGate`。`backend=auto` 的 handoff 回退只在 `components.toolGate=false` 时启用；只要工具门禁还在，模型创建 handoff 文件也不能把回合切到弱校验路径。

## `caliper_check` 工具

模型必须在最终答复前调用它，并把**将发给用户的全文**放进 `answer`。`answerBinding: section`（默认）时，全文必须原样包含 `caliper render` 产出的已校验事实块，块外正常回答用户问题；缺块时返回 `ANSWER_MISMATCH` + `A002` + `canonical_answer`，把该块逐字嵌入后重调即可，收据绑定的是含块的答复全文。`answerBinding: render` 时，全文必须等于 render 产物；模型可以先拿草稿调用，工具会用 `ANSWER_MISMATCH` 返回完整 canonical answer，再按该文本重试。`answerBinding: render-once` 时，草稿与 render 产物不一致会直接返回 `ANSWER_REWRITTEN` + 已签发的收据 + `canonical_answer`，模型把该文本原样发出即可，**无需二次调用**，但最终答复被整文替换为 render 产物。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `answer` | 是 | 最终答复全文 |
| `verdict` | 二选一 | 结构化 Verdict 对象 |
| `verdict_path` | 二选一 | 工作区内 Verdict JSON 路径 |
| `data_path` | 二选一 | 工作区内数据包路径；默认关闭，需 `data.allowPath=true` 或 `data.mode=path` |
| `symbol` + `asof` | 二选一 | 默认路径：由插件跑 `caliper data build`，仅支持 6 位 A 股代码；`asof` 不得晚于今天，默认最多回看 10 天 |
| `registry` | 否 | 目前只支持内置 `cn_equity`；不接受模型传路径 |
| `allow_degraded` | 否 | 只能把配置已允许的 `DEGRADED` 收紧为不放行；不能打开配置关闭的降级 |

返回：

```json
{
  "status": "PASS",
  "receipt_id": "…",
  "answer_sha256": "…",
  "expected_answer_sha256": null,
  "canonical_answer": null,
  "summary": "PASS · 0 个失败项",
  "failures": [],
  "degraded_allowed": false
}
```

- `PASS`：签发收据，工具结果正常。
- `DEGRADED` 且允许：签发收据，结果附降级提示。
- `ANSWER_MISMATCH`：verify 已通过，但答复绑定不满足——`render`/`render-once` 下 `answer` 与产物不一致，`section` 下全文缺少已校验事实块（`A002`）；不签发收据，返回 `canonical_answer` 和 `expected_answer_sha256`，`tools/post-execute` 把它变成失败并把 canonical 文本交给模型重试。
- `REFUSED` / 不允许的 `DEGRADED`：不签发收据；`tools/post-execute` 把结果改成 `isError`，把失败项作为纠正反馈交回模型。
- 命令启动失败、超时、取消：抛出工具错误；回合级门禁仍然没有收据，所以最终答复仍会被拦。

`data.mode=auto` 会调用 `caliper data build`，可能访问行情数据源（TDX/东财）；不需要联网的项目把它设为 `path`，只传已构建好的 `data_path`。默认 `data.allowPath=false`：`auto` 下不接受模型提供的 `data_path`，避免模型伪造一份“能通过校验”的数据包；`data.mode=path` 本身就是显式信任外部数据，等价于打开该开关。

## 重试语义

```text
模型调用 caliper_check
  ├─ PASS / 允许的 DEGRADED 且答复绑定满足（section 含块 / render 等于产物）→ 签发收据（session + workspace + answer hash + turn + TTL）
  ├─ ANSWER_MISMATCH → post-execute block → 返回 canonical_answer → 模型嵌入块或按全文重调
  └─ REFUSED → post-execute block → 工具结果 isError → 模型在同一回合内修 verdict 再调

模型准备结束回合
  ├─ 无个股方向结论 + 已披露（或无金融数字）→ 放行（DOMAIN_OPEN 审计）
  ├─ 无个股方向结论 + 金融数字未披露 → steer 要求直接回答并披露（L302）
  ├─ 本回合已进入门禁后删词改写且未披露 → 仍按收据门禁打回（回合级防逃逸）
  ├─ 有本回合、本工作区有效收据 → 放行
  ├─ 无收据 → steer 返修指令 → 模型再跑一步
  ├─ 有收据但答案哈希不匹配 → steer
  ├─ 收据属于其他回合/其他工作区 → steer
  ├─ 同一答复连续未通过达 repeatLimit → 一次降级 steer（只保留可复算事实与披露）
  ├─ 降级后仍原样重复 → 抛 CALIPER_GATE_REPEAT，回合失败
  └─ 连续 maxAttempts 次仍无收据 → 抛 CaliperGateError，回合失败
```

`observe` 模式只写审计，不 block、不 steer、不抛错，用来先看误杀分布。

`backend=handoff` 时重试计数由 Python 侧 `.caliper/stop_state.json` 维护；插件把 `stop_hook_active` 传下去，`STUCK` 直接让回合失败。

## 项目接入

### 工具模式（推荐）

项目根：

```text
.caliper/enabled
.caliper/verdict.json
.caliper/data.json
```

模型调用：

```text
caliper_check(
  answer="<含已校验事实块的答复全文；首次可用草稿，按 ANSWER_MISMATCH 返回的 canonical_answer 逐字嵌入后重试>",
  verdict_path=".caliper/verdict.json",
  symbol="600519",
  asof="2026-01-05"
)
```

默认 `data.mode=auto` + `data.allowPath=false` 时，数据由插件按 `symbol + asof` 调 `caliper data build`，模型不能自带 `data_path`。如果已经预构建数据包，把 `data.mode` 设为 `path`，再传 `data_path=".caliper/data.json"`；或显式设置 `data.allowPath: true`。`PASS` 后正常结束回合。默认 `answerBinding: section` 下，最终消息必须原样包含 `caliper render` 产出的已校验事实块，块外自由回答；想整文替换用 `render-once`，想完全自由措辞把 `answerBinding` 设为 `unbound`，此时门禁只记录调用工具时的 answer，不构成答复绑定。

### v1 handoff 兼容

保留原来的 `caliper_handoff.json` 或 `.caliper/handoff.json`，把 `backend` 设为 `handoff`。`backend=auto` 只在 `components.toolGate=false` 时才回退 handoff；工具门禁开着时不会走这条弱路径。插件会调用：

```text
python integrations/workbuddy-stop-hook/stop_hook.py
```

stdin 传 `{cwd, session_id, turn, stop_hook_active, last_assistant_message}`，解析 `hookSpecificOutput.permissionDecision` 和 `caliperStatus`。`deny` 时按 Python 返回的原因 steer；`STUCK` 直接抛错。

v1 的 `answer_path` 绑定、`.caliper/stop_state.json` 计数、`CALIPER_MAX_ATTEMPTS` / `CALIPER_ALLOW_DEGRADED` 仍然生效。注意 v3 工具模式默认 `allowDegraded=false`，只放行 `PASS`；v1 Python 侧默认允许 `DEGRADED`。需要降级放行时必须显式把插件配置 `allowDegraded` 设为 `true`；调用参数 `allow_degraded=false` 只能收紧，不能打开配置关闭的降级。

## 验证

1. 在测试项目建 `.caliper/enabled`，准备一份 PASS 的 `verdict.json`。数据默认用 `symbol + asof` 让插件构建；如需预构建 `data.json`，把 `data.mode` 设为 `path`。
2. 新会话里让模型给一个金融结论；观察它是否先调用 `caliper_check`。
3. 故意把 `verdict` 里的 evidence 数值改错，确认工具结果变成失败、模型收到失败项并重试。
4. 用一段草稿答复调用，确认返回 `ANSWER_MISMATCH` 和 `canonical_answer`；按该全文重调应变成 `PASS`。
5. 把 `maxAttempts` 设为 `1`，确认第二次仍无收据时回合失败，而不是无限循环。
6. 检查 `.caliper/dsh-audit.jsonl` 是否有 `turn-stopping` 记录和 `receipt_id`。
7. 用 `dsh --profile <profile> --dump-config` 确认 `caliper-gate` 已挂载。
8. 用 `dsh --profile <profile> --dump-config-schema` 确认插件配置指向真实 schema，而不是 `unknownConfig`。

插件侧用 Node 原生测试覆盖，当前 270 项：

```powershell
cd integrations/dsh-caliper-gate
npm install
npm test
```

测试覆盖配置 schema 与单一来源校验、组件兼容性、答复哈希、答复不可读时失败关闭、回合号投影与事件兜底、render 绑定规范化比较与 ANSWER_MISMATCH、section 分区绑定（含块签发全文收据、缺块 A002、块内改字拒绝、行尾规范化、同回合复用）、结论触发路由（L302 披露打回、DOMAIN_OPEN 放行、个股方向结论仍须收据、个股事实查询只要求披露、回合级防逃逸与降级披露出口、新回合重新路由、盘中/境外/非金融对照）、问题域分类与方向词识别单测、重复失败先降级再终止、render 缺少 `--provenance` 时的能力降级（DEGRADED 失败关闭）、同回合相同答复的收据复用、工具阶段逐次计数与超额提示、工具阶段 `tool-check` 审计落盘与给复用标记、审计路径解析与写入失败静默、收据过期/工作区绑定/正整数回合绑定、PASS/REFUSED/DEGRADED、observe、`maxAttempts` 抛错、同一答复重复提交的降级与 `repeatLimit` 终止、subagent 跳过、handoff allow/deny/STUCK 与相对路径符号链接越界拒绝、审计路径符号链接越界时关闭落盘、`auto` 仅在 `toolGate` 关闭时回退 handoff、无校验器时直接失败、工具参数校验（互斥路径、日期、时效、布尔参数、registry 白名单）、`data_path` 默认拒绝与 `data.mode=path` 放行、`symbol+asof` 构建数据、G6 默认开启且仅配置可关（verify 与 render 两条命令都覆盖）、工具总超时预算、post-execute block、PASS/DEGRADED 无收据失败关闭、非对象结果失败关闭、粘性激活、`turn/end` 计数清理、重试计数按会话精确清理，以及按数据模式与绑定模式生成系统提示词和工具描述。符号链接用例在无权限创建链接的系统上会跳过。Python 侧 `pytest tests` 覆盖四道闸、G6、render v3 分区与口径披露行，全部使用本地夹具，不访问网络。

真实挂载已在隔离的 DSH `0.2.2-rc.5` headless profile 验证：插件可加载、配置树可见、`--dump-config-schema` 指向原生 schema；跑真实模型回合仍需 profile 配置模型凭据。

## 故障排查

- **模型完全没被拦**：先确认插件 installed/applied，再看项目根是否真的是 `.caliper/enabled` 所在目录；`workingDirectory.ensure()` 取的是 agent 的 cwd。
- **回合报 `ANSWER_UNREADABLE`**：插件读不到 `agent.session.deriveMessages()` / `snapshotEvents()`。这是失败关闭，不是放行；升级 DSH 后先核对消息接口是否改名，再把最终答复作为纯文本重新输出并重调工具。
- **工具超时但单条 caliper 命令没超时**：工具总超时是 `timeoutMs * 3 + 1000`；如果 `data build`、`verify`、`render` 都接近上限，仍可能撞总超时，调大 `timeoutMs` 或改用预构建数据。
- **`allowDegraded=true` 且只有 G6 失败时报“退出码与 verify 状态不一致”**：旧版 caliper 的 `render` 不支持 `--provenance`。插件会去掉该参数重试并记住能力位；旧版 render 只允许继续处理 PASS，verify 判 DEGRADED 时会失败关闭，避免把 DEGRADED 交付成 PASS 标题。升级 caliper 后 G6 与 render 状态一致。
- **`caliper_check` 报找不到 Python**：设置 `CALIPER_PYTHON` 或 `python`；Windows 下确认 `.venv\Scripts\python.exe` 存在。
- **`caliper verify` 退出码 3**：通常是用例/输入错误，不是门禁判定；看工具错误里的 stderr。
- **启动报 `backend=tool 与 components.toolGate=false 不兼容`**：工具模式没有注册 `caliper_check`，回合门禁拿不到收据。启用 `components.toolGate`，或改用 `backend=handoff/auto`。
- **回合报 `CALIPER_GATE_NO_VERIFIER`**：`components.toolGate=false` 且没有可用 handoff，门禁没有任何校验器。启用 `toolGate`，或提供 `caliper_handoff.json` 并改用 `backend=handoff`。
- **`data_path` 报默认禁止**：这是数据信任边界。改用 `symbol + asof` 让插件构建，或在配置里显式设置 `data.allowPath: true` / `data.mode: path`。
- **`REFUSED` 但工具结果没变红**：确认 `components.toolGate` 为 `true`，且 `mode` 不是 `observe`。
- **回合结束没被 steer**：确认 `components.answerGate` 为 `true`；`agent/turn-stopping` 只在没有工具调用、没有待处理 steering 时运行。
- **收据一直不命中**：答复在 `caliper_check` 之后又被改写，哈希变了；重新调用工具，不要手改最终文本。
- **一直报 `ANSWER_MISMATCH`**：`section` 下是答复缺少已校验事实块或块被改字——把返回的 `canonical_answer` 逐字嵌入答复再重调；`render` 下是 `answer` 不等于 render 输出，按 canonical 全文重调，或改用 `section` / `render-once` / `unbound`。
- **大盘/指数问题被要求披露（`L302`）**：这是预期行为，不是误杀。无方向结论的金融数字须带「未经独立复核」类披露与出处；按 steer 直接回答并披露即可，不需要编造 verdict。
- **工具变慢**：`render`/`section` 模式会在 verify 后再跑一次 render；需要低延迟时切到 `answerBinding: unbound`。
- **路径被拒**：`verdict_path` / `data_path` 默认必须在工作区内；放 `.caliper/` 下，或显式把 `tool.allowOutsideWorkspace` 设为 `true`。

## 边界与非目标

- 只拦“最终答复”，不拦中间推理；中间步骤可以自由探索。
- `PASS` 收据只证明断言里的数字可由数据复算，不证明方向、摘要、时效判断正确；render 头部的口径行（A 股个股日线，截至基准日）负责把这个边界告诉读者。
- 大盘、指数、盘中、境外以及个股事实查询的数字不在可校验范围：`trigger=financial` 下只要求披露与出处（L302），不签收据、不背书数字；收据门禁只由个股方向性结论触发。`trigger=all` 不做结论路由，所有答复都按收据门禁处理。
- `answerBinding: section` 保证最终文本原样包含已校验事实块且全文哈希绑定；render v2 会把标题、方向、置信度和「已校验事实」与「模型陈述（未经校验）」分区，`statement` 等模型文本不再混入事实区，但语义真值仍未被校验。`answerBinding: render` 保证最终文本与 render 产物规范化后一致；`unbound` 只记录调用时的 answer，不构成答复绑定。
- 门禁保证“回合不会以没有收据的最终答复结束”，不保证“被驳回的尝试对用户不可见”；`agent/turn-stopping` 在 assistant 文本写入 session 之后才运行，投递前拦截只存在于 `tools/post-execute`。
- 不校验非金融文本的语义正确性；`trigger=financial` 只是启发式，不是分类器。用户问题里没有金融词、答复也刻意避开金融词的全新会话仍可能漏拦；用户提过金融问题后本会话即转粘性。
- 不替代 Caliper 的四道闸和 G6；插件只负责把校验结果变成 DSH 的硬约束。
- 不做密钥分发、收据跨机共享、远程审计；收据只在当前进程内存中，TTL 到期即失效。
- 不修改 DSH 源码，不 monkey patch `ctx.tools`；系统提示词只做前置告知，放行与否仍由收据决定。
- `mode=off` 或 `activation=off` 时不注册任何工具和监听器，卸载即完全回滚。
