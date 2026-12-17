# 变更记录

格式：`- 类型(范围): 一句话`，类型沿用 Conventional Commits。未发布的改动放在 `Unreleased` 下。

## Unreleased

### 新增

- feat(projects): 并入 `caliper` 整仓快照到 `projects/caliper/`（`xiaren-zhuxin1/caliper` @ `26b7b88`，v0.16.2，159 文件）；新增 `docs/06-project-layer.md` 说明项目层边界；新增 `projects/caliper/docs/INDEX.md` 文档索引。
- feat(fixed-title): 新单元 `fixed-title` @ 0.1.0（实验）：把浏览器标签页标题钉在 `DeeSeek Harness`，不随会话标题变化；注册 `shell.overlay` 列表槽位里的零渲染组件，`MutationObserver` 拦回后续写入。

### 修复

- fix(repo): 补回被 `.gitignore` 的 `lib/` 规则误伤的 `scripts/lib/registry.mjs`，`validate` / `smoke` / `test` / `release` / 脚手架恢复可运行；`.gitignore` 改为只忽略仓库根的 `/lib/`。
- fix(tests): `scripts/test.mjs` 固定 `--test-reporter=tap`，修掉 Node 22+ 默认 spec 输出下计数恒为 `?` 的问题。

## [0.3.0] - 2026-12-16 —— 收敛

### 变更

- docs: 合并 `docs/06-versioning-and-release` 进 `docs/03-conventions`（约定与版本），版本规则只留一处。
- docs: 删除 `docs/07-collaboration`，人工流程并入 `CONTRIBUTING.md`，AI 流程留在 `AGENTS.md`。
- docs: 删除 `docs/00-quickstart`（并入 README 快速开始）与 `README.en.md`（镜像文档必然漂移）。
- docs: `AGENTS.md` 只保留事实源 / 硬规则 / 完成定义 / 问人条件，细节改为链接；README 从 258 行压到约 180 行。
- docs: 插件解剖去掉与 03 重复的版本段，改为指向 `03#版本`。
- chore(tests): UI 与 Host 模板测试只留行为断言，注册形状交给 `smoke`，同一逻辑不再维护两遍。
- chore(tests): `hello-dock` 测试 4 条压到 2 条（id/插槽由 smoke 覆盖）。

### 移除

- `docs/00-quickstart.md`、`docs/06-versioning-and-release.md`、`docs/07-collaboration.md`、`README.en.md`。
- 迁移：读 `docs/05` 看生长规则，`docs/03` 看约定与版本，`CONTRIBUTING.md` 看人工流程，`AGENTS.md` 看 AI 契约。

## [0.2.0] - 2026-12-16 —— 可生长的工程结构

### 新增

- feat(registry): 新增 `registry/units.json` 单元登记表（清单 / 版本 / 状态），作为唯一索引。
- feat(scripts): `sync-index.mjs` 从登记表生成 README 单元表与 `docs/INDEX.md`；`validate` 检查索引是否过期。
- feat(scripts): `test.mjs` + 每个插件的 `test/` 单元测试（node:test）；`validate` 会警告缺测试的插件。
- feat(scripts): `release.mjs` 统一写版本：`--bump` / `--set` / `--tag-only` / `--dry-run`，收 changelog、重生成索引、校验、提交、打 `<slug>@v<version>` tag。
- feat(scripts): `new-plugin.mjs` / `new-skill.mjs` 自动建 `CHANGELOG` 与 `test/`、登记 registry、重生成索引。
- feat(docs): `AGENTS.md`（AI/脚本硬契约）、`docs/05-layout-and-scaling.md`（追加 vs 新建）、`docs/06-versioning-and-release.md`（独立版本与发布）、`docs/07-collaboration.md`（人工/AI 流程、PR、评审、并发）。
- feat(docs): README 重构为「治理层 / 单元层 / 模块层」，增加单元索引、发版流程、读者分流。
- feat(units): `echo-tool` 与 `hello-dock` 增加单元测试（8 条断言）与 `CHANGELOG.md`。

### 变更

- chore(validate): Skill `description` 长度按语种判定（中文 ≥ 24 / 英文 ≥ 40）。
- chore(validate): `files` 覆盖检查排除 `CHANGELOG.md`、`test/`（不随包分发）。
- chore(templates): 插件模板带 `test/` 与 `CHANGELOG.md`；Host 模板的工具描述改为可直接通过的占位文案。

### 修复

- fix(scripts): `docs/INDEX.md` 里的单元链接改为相对 `docs/` 的路径（原先指向不存在的 `docs/packages/...`）。

> 仓库级版本号只用于标记结构演进，不对应任何可安装产物；单元版本各自独立。

## [0.1.0] - 2026-12-16

### 新增

- feat(repo): 建立仓库骨架 —— `packages/` 插件区、`skills/` 技能区、`templates/` 脚手架、`docs/` 规则、`scripts/` 工具链。
- feat(scripts): `validate.mjs` 静态校验（manifest / patch 方言 / 入口语法 / locale / 图标 / files / SKILL frontmatter），支持单包过滤与 `--strict`。
- feat(scripts): `smoke.mjs` 契约冒烟 —— 用假 ctx 真跑 `apply` / `client.js` 的 `factory`，检查工具与插槽注册形状。
- feat(scripts): `new-plugin.mjs`、`new-skill.mjs`、`install-skill.mjs` 三个脚手架与安装脚本。
- feat(hello-dock): 最小可用 Web UI 插件示例，往 `conversation.composer.dock` 挂一枚徽章。
- feat(echo-tool): 零依赖 Host 工具插件示例，注册 `forge_echo`（回显 + 长度 + sha256）。
- feat(skill): `dsh-forge-scaffold` —— 在本仓库新建/修改插件与 Skill 时加载。
- docs: 快速上手、插件解剖、Skill 解剖、仓库约定、验证清单。
- chore(ci): 提供 `templates/ci/validate.yml`（push/PR 跑 validate --strict + smoke + 脚手架冒烟）；放到 `.github/workflows/` 即可启用。
