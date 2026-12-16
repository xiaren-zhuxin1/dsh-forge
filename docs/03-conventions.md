# 约定与版本

仓库级规则只有这一份。命名、依赖、文案、版本、发布、提交都在这；插件/Skill 的结构见 [01](01-plugin-anatomy.md) / [02](02-skill-anatomy.md)。

## 命名

| 对象 | 规则 | 例 |
| --- | --- | --- |
| 单元目录 / slug | kebab-case，按"领域 + 结果"命名 | `repo-stats`、`time-badge` |
| 包名 | `@forge/<slug>` | `@forge/repo-stats` |
| patch 行 `id` | 等于 slug，全局唯一 | `id: repo-stats` |
| 工具名 | snake_case，带单元前缀 | `forge_echo`、`repo_stats` |
| 客户端插槽注册 id | 等于 slug | `id: 'hello-dock'` |
| Skill `name` | 等于目录名 | `pdf-split` |

避免 `utils`、`helpers`、`misc` 这类无边界名字。新增前先查：没有重复 slug、重复行 id、重复工具名。

## 一单元一事

一个单元只解决一类结果（一个工具、一组同领域工具、界面上的一个元素）。需要第二类就开新单元——合并的代价是"用户只想装一半"时没法装。

单元之间不互相 import；共享逻辑复制，或下沉成独立单元并登记。目录内部分文件按"能不能单独测"来切。

## 模块与依赖

- 只用原生 ESM（`type: module`）；不引构建工具、不提交 `dist/`。
- 默认零依赖：`node:` 内置模块 + DSH 提供的能力。
- 确需依赖：写进 `dependencies`，并在 `DETAIL.md` 的限制段说明为什么必须；引入依赖要人确认。
- `client.js` 不过构建，不能写 `import`。

## 文案与资源

- `locale/en.json` 与 `zh.json` 都必须有 `meta.title`、`meta.description`；英文标题用句首大写。
- 描述写"用户在哪看到什么 / 模型多出什么能力"，不写模板话。
- 图标原创或可再分发，SVG/PNG/JPEG/WebP，≤ 256 KiB，路径留在包内。
- `docs/DETAIL.md` 固定三段：功能 / 用法 / 限制，只写验证过的行为。

## 版本

**真值归属**：插件看 `packages/<slug>/package.json` 的 `version`；Skill 看 `registry/units.json` 的 `version`。两者都必须等于自己 `CHANGELOG.md` 的首个版本段，`validate --strict` 强制。版本只由 `scripts/release.mjs` 写。

| 递增 | 含义 | 例 |
| --- | --- | --- |
| `patch` | 修 bug、改文案、改文档，契约不变 | 修正码点长度计算 |
| `minor` | 新增能力/可选参数/新增插槽，旧用法仍可用 | 新增 `uppercase` 参数 |
| `major` | 破坏性变更（下表） | 把 `forge_echo` 改名 |

0.x 阶段：minor 可带行为调整，但同一 minor 内的 patch 必须兼容；到 `1.0.0` 才算契约冻结。

**什么算对外契约（改这些 = 破坏性）**：

- 工具 `name`、参数名/类型/必填性、`output.schema` 字段、`render` 的内容结构；
- 插槽 `name`、注册 `id`、组件出现的位置；
- locale 的 `meta.title` / `meta.description`（被文档或截图引用时）；
- Skill 的 `name`（等于目录名）与 `description` 的触发语义（改窄/改宽都影响路由）；
- patch 行的 `id` 与 `config` 字段名（`config` 整体替换，删字段即破坏）。

**CHANGELOG 格式**（每个单元一份）：

```markdown
## Unreleased

## [0.2.0] - 2026-12-16

### Added / Changed / Fixed / Removed / Deprecated

- 一条一句话，写用户/模型看到的变化
```

`## Unreleased` 永远保留在最上面（可为空）；仓库级变更记根 `CHANGELOG.md`，不混进单元 changelog。

**tag**：`<slug>@v<version>`，annotated，打在 `main` 的发布提交上。不移动、不复用、不强推——发错了发一个新 patch。

## 发布

```bash
node scripts/release.mjs <slug> --bump patch|minor|major
git push && git push --tags
```

`release.mjs` 按序做：算新版本 → 写真值（插件 `package.json` / Skill registry）→ 把 `Unreleased` 收成 `## [ver] - 日期` → 重生成索引 → `validate --strict`（不绿即中止）→ 提交 `chore(release): <slug>@<ver>` → 打 tag。

| 模式 | 用途 |
| --- | --- |
| `--bump patch\|minor\|major` | 语义递增 |
| `--set X.Y.Z` | 指定版本 |
| `--tag-only` | 只打 tag（首次入库补 tag） |
| `--dry-run` / `--no-commit` / `--no-tag` | 只规划 / 不提交 / 不打 tag |

**升级 DSH 之后**：重跑三关（覆盖不到运行期），至少装一次受影响单元看行为；若服务或插槽变了，按破坏性流程升 major，并在 changelog 与 `DETAIL.md` 写明"要求 DSH ≥ x"。

## 弃用与归档

`registry/units.json` 的 `status`：

| 状态 | 含义 | 允许的改动 |
| --- | --- | --- |
| `experimental` | 接口可能变 | 任意，含破坏性 |
| `stable` | 契约有效 | 遵守上面的递增规则 |
| `deprecated` | 仍可用，不再加功能 | 只修安全/阻断性 bug；`DETAIL.md` 顶部写迁移路径 |
| `archived` | 只读保留 | 只改文档 |

弃用流程：`DETAIL.md` 顶部加弃用说明 → registry 改 `deprecated` + changelog 记 `Deprecated` → 保留至少一个 minor → 转 `archived`（目录与 tag 保留）。删除单元必须人确认。

## 生成物

- `README.md` 的 `units:begin`/`units:end` 区块与 `docs/INDEX.md` 由 `node scripts/sync-index.mjs` 从 registry 渲染，**不要手改**；`validate` 检查是否过期。
- 改 registry 或新增单元后立刻重生成，再提交。

## 测试

- 每个插件有 `test/*.test.mjs`，只用 `node:test`，不引第三方断言库。
- 断言对象是"用户/模型可观察的结果"，不是内部函数名；改行为先加断言。
- 跑法：`node scripts/test.mjs [slug]`。

## 提交

```
<type>(<scope>): <summary>
feat(hello-dock): add composer dock badge
fix(echo-tool): count code points instead of UTF-16 units
chore(release): echo-tool@0.1.1
```

`type`：`feat` / `fix` / `docs` / `refactor` / `test` / `chore`；`scope`：单元 slug 或 `repo`。一个提交只做一件事。

## 禁止项

- 手写 profile 的 `package.json`、`cordis.patch.yml`，或在 `$DSH_HOME` 下建包。
- 手改版本号、registry、README 生成区块、`docs/INDEX.md`。
- 提交 `node_modules`、个人绝对路径、密钥、会话导出。
- 包里写绝对路径或指到包外的符号链接。
- 把未验证的行为写进 `meta.description`、`DETAIL.md` 或 `CHANGELOG`。
- 同一个 PR 里顺手重构无关单元。