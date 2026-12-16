# AGENTS.md —— 仓库工作契约

本文件是这个仓库对**所有自动化协作者**（AI agent、脚本、CI）的硬约定；人工协作者同样适用，只是人还多一层判断权。改代码前先读完本文件，再按"开工前必读"的顺序补上下文。

仓库目标只有一个：**长期、可叠加地维护 DSH 插件与 Skill**。今天能用不是终点，三个月后加需求时还能一眼看懂、一次改对，才是。

---

## 1. 事实源与优先级

冲突时按此顺序取值，不要靠印象：

1. `registry/units.json` —— 单元清单、版本视图、状态。**这是唯一索引**。
2. `packages/<slug>/package.json` / `skills/<slug>/SKILL.md` —— 单元自己的真值（插件版本、Skill 的 name 与 description）。
3. `packages/<slug>/docs/DETAIL.md` —— 该单元对外承诺的行为与限制。
4. `docs/` —— 仓库级规则。
5. 代码与测试 —— 实现细节。
6. 旧提交、口头约定、模型记忆 —— 仅供参考，不作依据。

生成物（`README.md` 的 units 区块、`docs/INDEX.md`）**不是事实源**，由 `scripts/sync-index.mjs` 从 registry 渲染；改它们等于改影子。

## 2. 开工前必读

| 任务 | 必读 |
| --- | --- |
| 任何改动 | 本文件 → [docs/03-conventions](docs/03-conventions.md) → [docs/06-versioning-and-release](docs/06-versioning-and-release.md) |
| 新单元 / 追加需求 | 加读 [docs/05-layout-and-scaling](docs/05-layout-and-scaling.md) |
| 写插件 | 加读 [docs/01-plugin-anatomy](docs/01-plugin-anatomy.md) → 目标包 `docs/DETAIL.md`、`CHANGELOG.md`、`test/` |
| 写 Skill | 加读 [docs/02-skill-anatomy](docs/02-skill-anatomy.md) → 目标 skill 的 `SKILL.md` |
| 交付前 | [docs/04-verification](docs/04-verification.md) 的清单 |

## 3. 目录模型（三层，别混）

```
仓库根（治理层）      AGENTS.md / README.md / docs/ / registry/ / scripts/ / templates/
单元（安装与版本层）  packages/<slug>/ 或 skills/<slug>/   ← 一个单元自包含、独立版本、独立 changelog
单元内模块（实现层）  <unit>/lib/*.mjs、test/、docs/       ← 只在本单元内使用
```

- 根目录**不放业务代码**：根上只允许治理文件、工具脚本、模板、registry。
- 单元之间**不互相 import**；共享逻辑要么复制，要么下沉成独立单元并显式登记。
- 单元可以被单独安装、单独禁用、单独升版、单独打 tag —— 这是"分离"的全部含义。

## 4. 追加还是新建

**优先追加**。满足下面全部条件就在现有单元里改：

- 同一个用户可见位置（同一个插槽、同一个工具族）；
- 同一套开关语义（用户要么整包装，要么不装）；
- 同一份图标与 locale 叙事仍然说得通；
- 同一组依赖（新增依赖会改变安装成本）；
- 同一个测试文件能自然扩展。

**必须新建**，只要命中任意一条：

- 需要独立开关或独立卸载；
- 版本节奏不同（一边频繁变、一边稳定）；
- 引入重依赖或外部服务；
- 需要自己的图标、详情页、面向不同受众；
- 单个实现文件将超过约 400 行，且能清晰拆出独立职责。

判据展开见 [docs/05-layout-and-scaling](docs/05-layout-and-scaling.md)。

## 5. 硬规则

R1. **一包一事**：一个单元只解决一类结果。要第二类结果，开新单元。
R2. **不改 profile**：不写 `$DSH_HOME`/profile 的 `package.json`、`cordis.patch.yml`，不手改已装插件行。只产出仓库内文件 + 安装说明。
R3. **零构建**：原生 ESM，不引打包器、不提交 `dist/`。`client.js` 不得出现 `import`（从 `factory(require)` 取依赖）。
R4. **manifest 必填**：插件必须有 `exports["."]`、`dsh.bundle.patch`、`files`、`private: true`、`type: module`；UI 插件还必须 `exports["./client"]` + `dsh.client`。
R5. **显示三件套**：`locale/en.json` + `locale/zh.json` 的 `meta.title`/`meta.description`、原创图标（≤ 256 KiB，包内）、`docs/DETAIL.md`（功能/用法/限制）。
R6. **版本单一写入者**：版本只由 `scripts/release.mjs` 改；手改必然与 registry/changelog 漂移。
R7. **每单元 changelog**：`packages|skills/<slug>/CHANGELOG.md` 首个版本段必须等于 registry 里的版本。
R8. **登记**：新单元必须写进 `registry/units.json`（`new-plugin.mjs` / `new-skill.mjs` 会自动做），否则 `validate` 直接失败。
R9. **生成物不手改**：README 的 `units:begin/end` 区块与 `docs/INDEX.md` 只由 `sync-index.mjs` 生成。
R10. **测试随行为长**：新增或改变行为，必须在 `test/*.test.mjs` 里留一条断言；插件没有 `test/` 会被 `validate` 警告。
R11. **对外契约**：工具 `name`、参数名与类型、`output.schema` 字段、插槽 `name`/`id`、locale key、Skill `name` 与 `description` 的语义 —— 改这些是破坏性变更，走 major 或先弃用。
R12. **不放进仓库**：密钥、个人绝对路径、`node_modules`、会话导出、`.env`。

## 6. 命令

```bash
node scripts/validate.mjs --strict     # 结构 + registry + 索引一致性；warning 也算失败
node scripts/smoke.mjs                 # 假 ctx 真跑 apply / client factory，验注册形状
node scripts/test.mjs                  # 单元测试（node:test），零依赖
node scripts/sync-index.mjs            # 重新生成 README 单元表 + docs/INDEX.md

node scripts/new-plugin.mjs <slug> --kind host|ui --title "..." --description "..."
node scripts/new-skill.mjs <slug> --description "..."
node scripts/install-skill.mjs <slug>  # 软链到 $DSH_HOME/skills

node scripts/release.mjs <slug> --bump patch|minor|major   # 或 --set X.Y.Z / --tag-only
```

装插件走 DSH 的 **Plugins > Add plugin** 选目录（或 `plugin_manager` `install_bundle`，target 传绝对路径）。

## 7. 一次任务算完成，当且仅当

- [ ] 改动落在正确层级：能追加就不新建；新建已登记。
- [ ] 行为变更同时更新：`CHANGELOG.md`（Unreleased）、必要时版本（`release.mjs`）、`docs/DETAIL.md` 的限制段。
- [ ] `node scripts/validate.mjs --strict` 0 error / 0 warn。
- [ ] `node scripts/smoke.mjs` 0 处；`node scripts/test.mjs` 全绿（新增行为有断言）。
- [ ] `node scripts/sync-index.mjs` 之后索引无变化。
- [ ] 能装的话：插件行 `enabled`、`application: applied`；工具真被调用一次或页面出现新元素。
- [ ] 交付报告写清：改了什么单元、验证到哪一道关、**哪些没验证**。

## 8. 改动落点对照

| 想改的东西 | 落点 |
| --- | --- |
| 工具行为 | `packages/<slug>/index.js` 或 `lib/`；同步 `test/` 与 `docs/DETAIL.md` |
| 工具契约（名字/参数/返回） | 同上 + 破坏性变更流程（docs/06） |
| 界面元素 | `packages/<slug>/client.js`；插槽名改动 = 破坏性 |
| 显示文案 | `locale/en.json`、`locale/zh.json`（两处一起） |
| 插件详情页 | `docs/DETAIL.md`（只写验证过的行为） |
| 版本 | `node scripts/release.mjs <slug> ...` |
| 新单元 | `new-plugin.mjs` / `new-skill.mjs`，然后补实现与文案 |
| 仓库规则 | `docs/03-conventions.md`；若改的是硬规则，同步本文件 |

## 9. 禁止项

- 用 `sed`/`jq` 之类工具批量改 `registry/units.json`、README 生成区块、`docs/INDEX.md`。
- 为了让校验通过而放宽 `validate.mjs` 的规则（先修问题；确实要改规则，写进 docs 并说明理由）。
- 在同一个 PR 里顺手重构无关单元。
- 未验证就把行为写成既成事实（详情页、description、changelog 都算）。
- 移动、复用、强推已推送的 tag。

## 10. 必须停下来问人的情况

1. 要删除或重命名单元（会破坏已装用户与本机 profile）。
2. 要引入第三方运行时依赖（改变安装成本与供应链）。
3. 要跨多个单元做接口重构。
4. 要改本文件或 `docs/03-conventions.md` 的硬规则。
5. 目标平台行为拿不到证据（例如某个插槽是否真的存在），且无法用装一次来验证。

## 11. 交付报告模板

```
改动：<单元 slug> — <一句话>
层级：追加 / 新建 / 仓库级
验证：validate ✅ / smoke ✅ / test ✅ / 装进 DSH ✅(applied, enabled) / 行为 ✅(调用一次，结果…)
未验证：<写清楚，并已同步到 DETAIL 的限制段>
影响：<是否破坏性、是否需要 release --bump>
```