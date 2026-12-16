# 验证：四道关，缺一道就不算做完

校验器只能证明"目录结构自洽"，冒烟只能证明"注册出来的形状对"。插件有没有真的在 DSH 里跑起来、模型能不能调到你注册的工具、页面上有没有出现你的元素——这些必须在真实会话里看。

| 关 | 证明什么 | 怎么取证 | 证明不了什么 |
| --- | --- | --- | --- |
| 1 结构 | manifest / patch / 语法 / locale / 图标 / files 自洽 | `node scripts/validate.mjs` | 插件能不能装、能不能激活 |
| 2 契约 | `apply` 能跑完，注册出来的工具/插槽形状对 | `node scripts/smoke.mjs` | DSH 的运行期是否接受这个 schema |
| 3 激活 | bundle 装进了 profile，行是 `enabled`，`application: applied` | **Plugins** 面板的插件行与安装结果 | 你的代码路径有没有被执行 |
| 4 行为 | 工具真的被调用并返回预期值；页面上真的出现了元素 | 真实调用一次 / 刷新页面看到新内容 | 别的配置会不会回归 |

## 第 1 层：静态校验

```bash
node scripts/validate.mjs              # 全量
node scripts/validate.mjs echo-tool    # 单包
node scripts/validate.mjs --strict     # warning 也算失败（CI 用这个）
```

它检查的东西：`package.json` 合法、`dsh.bundle.patch` 存在且可解析、patch 行有 `id` 且不重复、运行时入口存在且语法正确、`dsh.client` 对应的 `client.js` 走 `__ModuleLoader__`、`locale/en|zh.json` 有 `meta.title` / `meta.description`、`meta.detail` 文件存在且 ≤ 1 MiB、图标字节可识别且 ≤ 256 KiB、`files` 覆盖、Skill frontmatter 与资源引用。

它**不**检查：patch 行能否在目标 profile 里解析、依赖能否在 profile 里解析、工具 schema 是否被运行期接受、插槽是否存在。所以第 1 关绿了只是入场券。

## 第 2 关：契约冒烟

```bash
node scripts/smoke.mjs              # 全部包
node scripts/smoke.mjs echo-tool    # 单包
```

它用假 ctx 把包真的加载一遍：

- Host：`import` 运行时入口 → 检查 `inject` 声明的服务在假 ctx 里存在 → 调 `apply(ctx, {})` → 检查每个注册出来的工具是否有 `name` / `description` / `parameters` / `output.schema` / `output.render` / `execute`，`description` 不是 TODO，工具名是 snake_case。
- UI：把 `client.js` 当脚本执行，捕获 `window.__ModuleLoader__.load(...)` → 检查 `id` 等于包名 → 用假 React 跑 `factory(require)` → 检查返回 `{ inject, apply }`、`apply` 至少注册一个插槽、注册项有 `name` / `id` 和函数组件。

这一关能抓住的典型问题：`inject` 忘了声明、`description` 还是占位、`output.render` 漏写、客户端 `id` 与包名不一致、`factory` 忘了 return、插槽名拼错。

这一关**不**证明：DSH 会接受这个 schema、工具语义正确、插槽在真实页面存在。它是把"我的代码写错了"和"环境没起来"分开的那道筛子。

## 第 3 关：装进去并确认激活

1. 打开 **Plugins** > **Add plugin**，选中包目录（例如 `packages/echo-tool`）。
2. 看安装结果里的 `application`：只有 `applied` 才算生效；`restart-required` 表示要重启才加载新的 JS 模块代，`overridden` 表示更高优先级的 patch 层赢了。
3. 在插件表里确认本插件那一行：
   - `id` 是你的 slug；
   - `enabled` 为真；
   - 标题是 `locale` 里写的那句，不是包名兜底；
   - 图标是你画的那个，不是面板默认图。

如果你有 `plugin_manager` 工具，等价的只读确认是 `list_plugins` / `list_bundles`；`install_bundle` 的 `target` 传包的绝对路径。

## 第 4 关：行为取证

### Host 工具插件

1. 开**新会话**，工具列表里应出现你注册的工具名。
2. 真的调用一次，用可验算的输入（例：`text: "hello forge"`、`uppercase: true`）：
   - 返回文本应为 `HELLO FORGE`；
   - `length` 应为 `11`（Unicode 码点，不是字节）；
   - `sha256` 用 `printf '%s' 'HELLO FORGE' | shasum -a 256` 复算一致。
3. 触发一次失败路径（缺必填参数 / 参数类型错），确认模型收到的是"可修正"的错误，而不是一个裸异常。

### Web UI 插件

1. 开新会话或刷新页面，目标插槽位置出现你的元素。
2. **改一行文案再刷新**，看到新文案才算"加载了你的代码"。同一个 slot id 不能当更新证据。
3. 检查元素在窄窗口、浅色/深色主题下没有糊成一团（纯展示组件也要看一眼）。

### Skill

1. `node scripts/install-skill.mjs <slug>`，然后**开新会话**。
2. 技能列表里出现该 Skill，`description` 显示的是你写的那段。
3. 用一次真实任务跑通：给它一个真实输入，看它是否按正文步骤执行、验证步骤是否可执行。

## 回滚

- 停用：**Plugins** 里把该行 `enabled` 关掉（或 `set_plugin` `enabled: false`），比卸载快，配置保留。
- 卸载：**Plugins** 里移除该 bundle（或 `remove_bundle`）。被它插入的行会一起消失。
- Skill：删掉 `$DSH_HOME/skills/<slug>`（软链的话删链接本身，不要删仓库）。
- 回滚后开新会话确认，不要只看旧会话。

## 交付前清单

- [ ] `node scripts/validate.mjs --strict` 通过（0 error / 0 warn）
- [ ] `node scripts/smoke.mjs` 通过（0 处）
- [ ] 安装结果 `application: applied`，插件行 `enabled`
- [ ] 标题、描述、详情、图标在 `en` 与 `zh` 下都是对的文案
- [ ] Host：工具被真实调用一次，返回值可验算
- [ ] UI：刷新后看到新元素，且改文案能反映到页面
- [ ] Skill：新会话可见，真实任务跑通一次
- [ ] README 资产表、`CHANGELOG.md` 已更新
- [ ] `docs/DETAIL.md` 的「限制」写了这次没做到/没验证的部分