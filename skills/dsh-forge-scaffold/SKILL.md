---
name: dsh-forge-scaffold
description: Use when adding or changing a DSH plugin bundle or skill inside the dsh-forge repository — appending a feature to an existing unit, scaffolding a new package under packages/ or a skill under skills/, choosing between a Host tool plugin and a Web UI plugin, filling locale/icon/detail metadata, wiring ctx.tools.register or a client slot, adding unit tests, registering the unit in registry/units.json, running validate/smoke/test, or releasing a version with scripts/release.mjs.
---

# dsh-forge 插件与 Skill 工位

这个仓库只做两件事：把 DSH 插件包（bundle）和 Skill 做成可复现的目录结构，并在装进 profile 之前把结构错误挡在本地。**动手前先读仓库根的 `AGENTS.md`**——事实源、硬规则、完成定义都在那里，本文件是它的操作版。

## 先判定产物类型与层级

| 用户要的结果 | 产物 | 放在哪 |
| --- | --- | --- |
| 模型多一个可调用的工具 / 监听事件 / 提供服务 | Host 插件 | `packages/<slug>/` |
| 界面上多一个元素、面板、徽章 | Web UI 插件（bundle + `client.js` + `dsh.client`） | `packages/<slug>/` |
| 让 agent 按一套固定做法完成任务 | Skill | `skills/<slug>/SKILL.md` |

层级判断：**能追加就追加**。同一个可见位置、同一套开关、同一组依赖、同一份叙事 → 改现有单元；需要独立开关/独立版本节奏/重依赖/自己的图标与详情页 → 新开单元。判据展开在 `docs/05-layout-and-scaling.md`。

## 步骤

1. **定 slug**：kebab-case，包名 `@forge/<slug>`，patch 行 id 与客户端注册 id 都用 `<slug>`，工具名用 snake_case。
2. **生成或复用**：
   ```bash
   node scripts/new-plugin.mjs <slug> --kind host   # 或 --kind ui
   node scripts/new-skill.mjs <slug> --description "什么时候该用这个 skill"
   ```
   脚手架会自动建目录、写骨架（含 `test/` 与 `CHANGELOG.md`）、**登记 `registry/units.json`**、重生成索引。追加需求时不要重跑脚手架。
3. **填实现**（只改骨架里占位的位置）：
   - Host：`ctx.tools.register({ name, description, parameters, output: { schema, render }, execute })`；依赖服务写进 `export const inject = [...]`。
   - UI：`client.js` 里 `window.__ModuleLoader__.load({ id, factory(require) { ... return { inject, apply } } })`，`apply` 里 `ctx.slots.inject(slot, () => ctx.slots.register({ name, id, order }, Component))`。
   - 参数与 output schema 必须同步演进：`render` 读的字段一定是 `schema` 里声明过的。
4. **元数据三件套**：`locale/en.json` + `locale/zh.json` 的 `meta.title`/`meta.description`；原创 `icon.svg`（≤ 256 KiB，包内）；`docs/DETAIL.md` 的功能 / 用法 / 限制三段。只写验证过的行为。
5. **测试**：在 `test/*.test.mjs` 里补断言——注册形状、参数必填、返回字段、失败路径。追加需求时先加断言再改实现。
6. **记账**：`CHANGELOG.md` 的 `Unreleased` 记一条；`docs/DETAIL.md` 的限制段同步。**不要**手改 README 的单元表或 `docs/INDEX.md`（生成物）。
7. **三关校验**：
   ```bash
   node scripts/validate.mjs <slug> --strict
   node scripts/smoke.mjs <slug>
   node scripts/test.mjs <slug>
   node scripts/sync-index.mjs            # 应无变化
   ```
8. **安装**：**Plugins** > **Add plugin** 选包目录（有 `plugin_manager` 时用 `install_bundle`，target 传绝对路径）。**不要**手写 profile 的 `package.json` 或 `cordis.patch.yml`。
9. **验证**：开新会话看插件行 `enabled`、`application: applied`；工具真调一次看回显可验算；UI 刷新页面看到元素（同 slot id 不能当更新证据）。Skill 用 `node scripts/install-skill.mjs <slug>` 后**开新会话**确认。
10. **发版**：需要时 `node scripts/release.mjs <slug> --bump patch|minor|major`，再 `git push && git push --tags`。版本号不要手改。

## 硬约束

- 一个单元只解决一件事；跨功能需求拆单元，别在一个包里塞两套能力。
- 零构建：原生 ESM + `node:` 内置模块。确需依赖时写进 `package.json` 并由人确认。
- `client.js` 不过构建，必须自包含，不能写 `import`。
- patch 的 `config` 是整体替换；改已装插件配置要重述全部字段。
- 图标、路径、`files` 都必须留在包内；绝对路径与出包符号链接会被拒。
- 版本与 registry 只由 `release.mjs` / 脚手架写；手改会被 `validate` 抓。
- 不提交 `node_modules`、个人绝对路径、密钥。

## 完成标准

- `validate --strict` 0 error / 0 warn；`smoke` 0 处；`test` 全绿。
- `sync-index.mjs` 之后索引无变化。
- 装进 DSH 看到 `applied` 且行 `enabled`。
- 目标能力被实际观察过一次：工具调用回显正确，或页面上看到新元素。
- `CHANGELOG.md` 与 `docs/DETAIL.md` 的限制段已更新。
- 交付报告写清哪一道关**没**验证。