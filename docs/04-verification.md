# 验证：四道关

自动检查证明不了"用户真的看见"。四关缺一关就不算做完。

| 关 | 证明什么 | 怎么取证 |
| --- | --- | --- |
| 1 结构 | manifest / patch / 语法 / locale / 图标 / files / registry / 索引一致 | `node scripts/validate.mjs --strict` |
| 2 自动 | `apply` 能跑完、注册形状对、已有行为断言通过 | `node scripts/smoke.mjs` + `node scripts/test.mjs` |
| 3 激活 | bundle 装进 profile，行 `enabled`，`application: applied` | **Plugins** 面板 |
| 4 行为 | 工具真被调用并返回预期值；页面真出现元素 | 真实调用一次 / 刷新页面 |

## 1 结构

```bash
node scripts/validate.mjs              # 全量
node scripts/validate.mjs echo-tool    # 单单元
node scripts/validate.mjs --strict     # warning 也失败（CI）
```

查：manifest 合法、patch 可解析且行 id 唯一、入口存在且语法正确、`client.js` 走 `__ModuleLoader__` 且无 `import`、`locale` en+zh 有 title/description、`meta.detail` 存在且 ≤ 1 MiB、图标可识别且 ≤ 256 KiB、`files` 覆盖运行时文件（`test/` 与 CHANGELOG 不必打包）、registry ↔ 目录 ↔ 版本 ↔ changelog 一致、索引未过期、Skill frontmatter 与资源引用。

不查：patch 能否在目标 profile 解析、schema 是否被运行期接受、插槽是否存在。

## 2 自动（冒烟 + 单元测试）

```bash
node scripts/smoke.mjs [slug]     # 假 ctx 真跑 apply / client.js factory
node scripts/test.mjs  [slug]     # test/*.test.mjs（node:test）
```

冒烟查注册形状：Host 的 `inject` 是否有对应服务、工具是否有 `name`/`description`/`parameters`/`output.schema`/`output.render`/`execute`、description 不是占位；UI 的 `id` 是否等于包名、`factory` 是否返回 `{ inject, apply }`、是否至少注册一个带 `name`/`id`/组件的插槽。

单元测试查行为：参数处理、返回值字段、失败路径、渲染内容。它把"代码写错"和"环境没起来"分开。

不查：DSH 接受你的 schema、插件真的装上了、页面真的有元素。

## 3 激活

1. **Plugins** > **Add plugin**，选包目录。
2. 看安装结果 `application`：`applied` 才算生效；`restart-required` 需重启（换 JS 模块代）；`overridden` 说明更高优先级 patch 层赢了。
3. 确认插件行：`id` 是 slug、`enabled`、标题是 locale 那句、图标是自己的。
4. 有 `plugin_manager` 时只读确认用 `list_plugins` / `list_bundles`；`install_bundle` 的 `target` 传绝对路径。
5. Skill 的"激活"是 `install-skill.mjs <slug>` 后**开新会话**可见。

## 4 行为

- **Host 工具**：新会话里工具列表出现该名字 → 真调一次，输入可验算（`hello forge` + `uppercase` → `HELLO FORGE`、length 11、sha256 与 `shasum -a 256` 一致）→ 再触发一次失败路径（缺必填参数），确认错误可修正。
- **UI**：刷新页面看到元素 → **改一行文案再刷新**，看到新文案才算加载了你的代码（同 slot id 不算证据）→ 窄窗口与深浅色各看一眼。
- **Skill**：新会话里能选到 → 用真实任务跑通一次。

## 回滚

| 对象 | 做法 |
| --- | --- |
| 插件 | **Plugins** 里关掉该行（配置保留）；彻底移除用 `remove_bundle`，它插入的行一起消失 |
| Skill | 删 `$DSH_HOME/skills/<slug>`（软链只删链接） |
| 代码 | `git revert` + 发一个 patch 版本；不移动旧 tag |

回滚后开新会话确认，不要只看旧会话。

## 交付清单

- [ ] `validate --strict` 0 error / 0 warn
- [ ] `smoke` 0 处；`test` 全绿（新行为有断言）
- [ ] `sync-index.mjs` 之后索引无变化
- [ ] `application: applied`，插件行 `enabled`
- [ ] en / zh 的标题、描述、详情、图标都对
- [ ] 工具真调一次 / 页面看到新元素 / Skill 真实任务跑通
- [ ] `CHANGELOG` 记了；要发版已 `release --bump`
- [ ] `DETAIL.md` 限制段写了这次没验证的部分