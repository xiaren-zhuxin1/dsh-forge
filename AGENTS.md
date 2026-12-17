# AGENTS.md —— 仓库工作契约

对**所有自动化协作者**（AI agent、脚本、CI）的硬约定；人工同样适用，只是人多一层拍板权。规则细节在 `docs/`，本文件只写"不能违反什么、什么算做完"。

仓库目标：长期、可叠加地维护 DSH 插件与 Skill。另设 `projects/<name>/` 项目层：完整工具项目快照，不是单元、不进 registry，规则见 `docs/06-project-layer.md`。今天能跑不是终点，三个月后加需求还能一眼看懂、一次改对才是。

## 1. 事实源（冲突时按序取值）

1. `registry/units.json` —— 单元清单 / 版本 / 状态，**唯一索引**。
2. `packages/<slug>/package.json`、`skills/<slug>/SKILL.md` —— 单元真值。
3. `packages/<slug>/docs/DETAIL.md` —— 对该单元对外承诺的行为与限制。
4. `docs/` —— 仓库规则；代码与测试 —— 实现细节。
5. 生成物（README 的 `units` 区块、`docs/INDEX.md`）**不是事实源**。
6. 旧提交、口头约定、模型记忆 —— 不作依据。

## 2. 开工前读什么

| 任务 | 读 |
| --- | --- |
| 任何改动 | 本文件 → [docs/03-conventions](docs/03-conventions.md) |
| 判断追加还是新建 | [docs/05-layout-and-scaling](docs/05-layout-and-scaling.md) §1–3 |
| 写插件 / 写 Skill | [docs/01](docs/01-plugin-anatomy.md) / [docs/02](docs/02-skill-anatomy.md)，再看目标单元的 `CHANGELOG.md`、`test/`、`DETAIL.md` |
| 看 projects/ 项目层 | [docs/06-project-layer.md](docs/06-project-layer.md) |
| 交付前 | [docs/04-verification](docs/04-verification.md) 的清单 |

## 3. 硬规则

- **R1 一单元一事**：一个单元只解决一类结果；第二类结果开新单元。
- **R2 不改 profile**：不写 `$DSH_HOME`/profile 的 `package.json`、`cordis.patch.yml`，只产出仓库文件 + 安装说明。
- **R3 零构建**：原生 ESM，不引打包器、不提交 `dist/`；`client.js` 不写 `import`（从 `factory(require)` 取）。
- **R4 manifest 必填**：`type: module`、`exports["."]`、`dsh.bundle.patch`、`files`、`private: true`；UI 插件另加 `exports["./client"]` + `dsh.client`。
- **R5 显示三件套**：`locale/en.json` + `zh.json` 的 `meta.title`/`meta.description`、原创图标（≤ 256 KiB，包内）、`docs/DETAIL.md`（功能/用法/限制）。
- **R6 版本与登记只由脚本写**：版本、`registry`、changelog 版本段经 `release.mjs` / 脚手架；手改会被 `validate` 抓。
- **R7 新单元先登记**：目录存在但没进 `registry/units.json` = 校验失败。
- **R8 生成物不手改**：README 的 `units` 区块、`docs/INDEX.md` 只由 `sync-index.mjs` 生成。
- **R9 测试随行为长**：改行为就加断言（`test/*.test.mjs`，只用 `node:test`）。
- **R10 契约变更走破坏性流程**：工具名、参数/返回字段、插槽名、locale key、Skill 触发语义 —— 见 [docs/03#版本](docs/03-conventions.md#版本)。
- **R11 不进仓库**：密钥、个人绝对路径、`node_modules`、会话导出、`.env`。

## 4. 命令

```bash
node scripts/validate.mjs --strict     # 结构 + registry + 版本/索引一致性
node scripts/smoke.mjs                 # 假 ctx 真跑 apply / client factory
node scripts/test.mjs                  # 单元测试
node scripts/sync-index.mjs            # 重生成单元表与 docs/INDEX.md
node scripts/new-plugin.mjs <slug> --kind host|ui
node scripts/new-skill.mjs <slug> --description "..."
node scripts/release.mjs <slug> --bump patch|minor|major
```

安装：**Plugins** > **Add plugin** 选包目录（或 `plugin_manager` `install_bundle`，target 传绝对路径）；Skill 用 `install-skill.mjs` 后**开新会话**。

## 5. 完成定义（Definition of Done）

- [ ] 层级正确：能追加就不新建；新建已登记、已加 changelog 与测试。
- [ ] 行为变更同步：`CHANGELOG` 的 `Unreleased`、`DETAIL.md` 限制段。
- [ ] `validate --strict` 0 error / 0 warn；`smoke` 0 处；`test` 全绿。
- [ ] `sync-index.mjs` 之后索引无变化。
- [ ] 能装就装：`application: applied`、行 `enabled`；工具真调一次或页面出现新元素。
- [ ] 交付报告写明：改了什么单元、验证到哪一关、**哪些没验证**。

## 6. 必须停下来问人

1. 删除或重命名单元。2. 引入第三方运行时依赖。3. 跨单元接口重构。
4. 改本文件或 `docs/03` 的硬规则。5. 拿不到目标平台证据且无法装一次验证。

## 7. 交付报告模板

```
改动：<单元 slug> — <一句话>
层级：追加 / 新建 / 仓库级
验证：validate ✅ / smoke ✅ / test ✅ / 装进 DSH ✅(applied, enabled) / 行为 ✅(...)
未验证：<写清楚，并已同步到 DETAIL 的限制段>
影响：<是否破坏性、是否需要 release --bump>
```