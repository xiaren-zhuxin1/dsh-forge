# 验证：四道关，缺一道就不算做完

自动检查只能证明"结构自洽、注册形状对、行为符合已有断言"。插件有没有真的在 DSH 里跑起来、模型能不能调到你注册的工具、页面上有没有出现你的元素——这些必须在真实会话里看。

| 关 | 证明什么 | 怎么取证 | 证明不了什么 |
| --- | --- | --- | --- |
| 1 结构 | manifest / patch / 语法 / locale / 图标 / files / registry / 索引一致 | `node scripts/validate.mjs --strict` | 插件能不能装、能不能激活 |
| 2 自动 | `apply` 能跑完、注册形状对、已有行为断言通过 | `node scripts/smoke.mjs` + `node scripts/test.mjs` | DSH 运行期是否接受这个 schema、新行为是否真的正确 |
| 3 激活 | bundle 装进 profile，行 `enabled`，`application: applied` | **Plugins** 面板的插件行与安装结果 | 你的代码路径有没有被执行 |
| 4 行为 | 工具真的被调用并返回预期值；页面上真的出现了元素 | 真实调用一次 / 刷新页面看到新内容 | 别的配置会不会回归 |

## 第 1 关：静态校验

```bash
node scripts/validate.mjs              # 全量
node scripts/validate.mjs echo-tool    # 单单元
node scripts/validate.mjs --strict     # warning 也算失败（CI 用这个）
```

检查项：

- `package.json` 合法、`dsh.bundle.patch` 存在且可解析；
- patch 行有 `id`、不重复、`name` 与包名一致；
- 运行时入口存在且语法正确；`client.js` 走 `__ModuleLoader__` 且没有 `import`；
- `locale/en|zh.json` 都有 `meta.title` / `meta.description`；
- `meta.detail` 文件存在且 ≤ 1 MiB；图标字节可识别且 ≤ 256 KiB；
- `files` 覆盖运行时文件（`test/` 与 `CHANGELOG` 不需要打包）；
- **registry 一致性**：登记表 ↔ 目录 ↔ `package.json` 版本 ↔ `CHANGELOG` 首个版本段；
- **索引新鲜度**：README 的 units 区块与 `docs/INDEX.md` 是否与 registry 一致；
- Skill frontmatter、`name` 等于目录名、`description` 长度按语种判定、引用的资源存在。

它**不**检查：patch 能否在目标 profile 里解析、依赖能否解析、schema 是否被运行期接受、插槽是否存在。第 1 关绿了只是入场券。

## 第 2 关：自动检查（冒烟 + 单元测试）

```bash
node scripts/smoke.mjs              # 全部
node scripts/smoke.mjs echo-tool    # 单单元
node scripts/test.mjs               # 全部
node scripts/test.mjs echo-tool     # 单单元
```

**冒烟**用假 ctx 把包真的加载一遍：

- Host：import 入口 → 校验 `inject` 声明的服务存在 → 调 `apply(ctx, {})` → 检查每个工具是否有 `name` / `description` / `parameters` / `output.schema` / `output.render` / `execute`，`description` 不是 TODO 占位。
- UI：把 `client.js` 当脚本执行，捕获 `window.__ModuleLoader__.load(...)` → `id` 必须等于包名 → 用假 React 跑 `factory(require)` → 必须返回 `{ inject, apply }`、至少注册一个插槽，注册项带 `name` / `id` / 函数组件。

**单元测试**是行为规格：`packages/<slug>/test/*.test.mjs`，只依赖 `node:test`。追加需求时先加断言再改实现——它是"改动没有破坏原有行为"的唯一自动化证据。

这一关抓得到的典型问题：漏声明 `inject`、`description` 还是占位、`output.render` 漏写、客户端 `id` 与包名不一致、`factory` 忘了 return、插槽名拼错、新增参数没测到。

这一关**不**证明：DSH 接受这个 schema、插件真的装上了、页面上真的出现了元素。

## 第 3 关：装进去并确认激活

1. 打开 **Plugins** > **Add plugin**，选中单元目录（例如 `packages/echo-tool`）。
2. 看安装结果的 `application`：只有 `applied` 才算生效；`restart-required` 表示要重启才加载新的 JS 模块代；`overridden` 表示更高优先级的 patch 层赢了。
3. 在插件表里确认这一行：`id` 是 slug、`enabled` 为真、标题是 locale 里那句、图标是自己画的那个。
4. 有 `plugin_manager` 时等价的只读确认是 `list_plugins` / `list_bundles`；`install_bundle` 的 `target` 传绝对路径。
5. Skill 的"激活"是 `node scripts/install-skill.mjs <slug>` 后**开新会话**可见。

## 第 4 关：行为取证

### Host 工具插件

1. 开**新会话**，工具列表里应出现注册的工具名。
2. 真的调用一次，输入可验算：`text: "hello forge"`、`uppercase: true` → 返回 `HELLO FORGE`、`length: 11`、`sha256` 与 `printf '%s' 'HELLO FORGE' | shasum -a 256` 一致。
3. 触发一次失败路径（缺必填参数），确认模型看到的是可修正的错误。

### Web UI 插件

1. 开新会话或刷新页面，目标插槽位置出现你的元素。
2. **改一行文案再刷新**，看到新文案才算"加载了你的代码"；同一 slot id 不能当更新证据。
3. 窄窗口、深浅色主题各看一眼。

### Skill

1. 装完开**新会话**，技能列表里出现该 Skill，`description` 是你写的那段。
2. 用一次真实任务跑通，验证步骤可执行。

## 回滚

- 停用：**Plugins** 里关掉该行（或 `set_plugin` `enabled: false`），比卸载快，配置保留。
- 卸载：移除该 bundle（或 `remove_bundle`），被它插入的行一起消失。
- Skill：删 `$DSH_HOME/skills/<slug>`（软链只删链接）。
- 代码：`git revert` + 发一个 patch 版本；不移动旧 tag。
- 回滚后开新会话确认，不要只看旧会话。

## 交付前清单

- [ ] `node scripts/validate.mjs --strict` 通过（0 error / 0 warn）
- [ ] `node scripts/smoke.mjs` 通过（0 处）
- [ ] `node scripts/test.mjs` 通过（新行为有断言）
- [ ] `node scripts/sync-index.mjs` 之后索引无变化
- [ ] 安装结果 `application: applied`，插件行 `enabled`
- [ ] 标题、描述、详情、图标在 `en` 与 `zh` 下都是对的文案
- [ ] Host：工具被真实调用一次，返回值可验算
- [ ] UI：刷新后看到新元素，且改文案能反映到页面
- [ ] Skill：新会话可见，真实任务跑通一次
- [ ] `CHANGELOG.md` 已记一条；需要发版时已 `release --bump`
- [ ] `docs/DETAIL.md` 的「限制」写了这次没做到/没验证的部分