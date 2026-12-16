---
name: dsh-forge-scaffold
description: Use when adding or changing a DSH plugin bundle or skill inside the dsh-forge repository — scaffolding a package under packages/ or a skill under skills/, choosing between a Host tool plugin and a Web UI plugin, filling locale/icon/detail metadata, wiring ctx.tools.register or a client slot, running scripts/validate.mjs, or installing the result into a DSH profile and verifying it in a new session.
---

# dsh-forge 插件与 Skill 工位

这个仓库只做两件事：把 DSH 插件包（bundle）和 Skill 做成可复现的目录结构，并在装进 profile 之前把结构错误挡在本地。

## 先判定产物类型

| 用户要的结果 | 产物 | 放在哪 |
| --- | --- | --- |
| 模型多一个可调用的工具 / 监听事件 / 提供服务 | Host 插件 | `packages/<slug>/` |
| 界面上多一个元素、面板、徽章 | Web UI 插件（bundle + `client.js` + `dsh.client`） | `packages/<slug>/` |
| 让 agent 按一套固定做法完成任务 | Skill | `skills/<slug>/SKILL.md` |

判不出来就问一句"这个结果出现在 DSH 的哪里"，不要靠猜。

## 步骤

1. **定 slug**：kebab-case，例如 `time-badge`。包名固定 `@forge/<slug>`，patch 的 row id 也用 `<slug>`。
2. **生成骨架**：
   ```bash
   node scripts/new-plugin.mjs <slug> --kind host   # 或 --kind ui
   node scripts/new-skill.mjs <slug> --description "什么时候该用这个 skill"
   ```
3. **填实现**（只改骨架里 TODO 的位置）：
   - Host：`ctx.tools.register({ name, description, parameters, output: { schema, render }, execute })`；依赖服务写进 `export const inject = [...]`。
   - UI：`client.js` 里 `window.__ModuleLoader__.load({ id, factory(require) { ... return { inject, apply } } })`，`apply` 里 `ctx.slots.inject(slot, () => ctx.slots.register({ name, id, order }, Component))`。
   - 参数与 output schema 必须同步演进：`render` 读的字段一定是 `schema` 里声明过的。
4. **元数据三件套**（漏了插件行会显示默认图或英文模板文案）：
   - `locale/en.json` + `locale/zh.json` 的 `meta.title` / `meta.description`；
   - `icon.svg`：原创或可再分发的图形，≤ 256 KiB，留在包内；
   - `docs/DETAIL.md`：功能 / 用法 / 限制三段，只写真正验证过的行为。
5. **加进 README 的资产清单**，并在 `CHANGELOG.md` 记一条。
6. **校验**：`node scripts/validate.mjs <slug>` 与 `node scripts/smoke.mjs <slug>`，warning 也要清零再提交。
7. **安装**：在 DSH 的 **Plugins** > **Add plugin** 里选包目录（有 `plugin_manager` 工具时用 `install_bundle`，target 传绝对路径）。**不要**手写 profile 的 `package.json` 或 `cordis.patch.yml`，也不要在 `$DSH_HOME` 下建包。
8. **验证**：开新会话看插件行是否 `enabled`；工具插件真实调用一次看回显；UI 插件刷新页面看元素是否出现（slot id 没变的缓存不能当证据）。
9. **Skill 安装**：`node scripts/install-skill.mjs <slug>`（软链到 `$DSH_HOME/skills/<slug>`），然后**开新会话**确认它在技能列表里——Skill 在会话启动时被发现。

## 硬约束

- 一个包只解决一件事；跨功能需求拆成多个 bundle，别在一个包里塞两套能力。
- 零构建优先：模板只用原生 ESM + `node:` 内置模块。确实需要 `@deepseek-ai/*` 或第三方包时，在 `package.json` 里声明依赖，并在包 README/详情里写清为什么必须依赖。
- patch 的 `config` 是整体替换而不是深合并；改已装插件的配置时要重述全部字段。
- `client.js` 不经过构建，必须自包含（React 通过 `factory(require)` 取），不要写 `import` 语句。
- 图标、路径、`files` 都必须留在包内；绝对路径和指到包外的符号链接会被拒。
- 不提交 `node_modules`、个人绝对路径、密钥。

## 完成标准

- `node scripts/validate.mjs` 与 `node scripts/smoke.mjs` 全绿（0 error、0 warn、0 处）。
- 安装结果 `application: applied` 且插件行 `enabled`。
- 目标能力被实际观察过一次：工具调用回显正确，或页面上看到了新元素。
- README 资产表、`CHANGELOG.md` 已更新。