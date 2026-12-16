# 仓库约定

约定存在的目的是让"加一个插件"变成机械动作，而不是每次重新设计一遍。

## 命名

| 对象 | 规则 | 例 |
| --- | --- | --- |
| 包目录 | kebab-case，与 slug 一致 | `packages/time-badge/` |
| 包名 | `@forge/<slug>` | `@forge/time-badge` |
| patch 行 id | 与 slug 一致，全局唯一 | `id: time-badge` |
| 工具名 | snake_case，带领域前缀 | `forge_echo`、`repo_stats` |
| Skill 目录 | kebab-case | `skills/pdf-split/` |
| Skill `name` | 等于目录名 | `pdf-split` |
| 客户端 slot 注册 id | 与 slug 一致 | `id: 'time-badge'` |

新增包之前先确认没有同名 id 和同名工具：id 冲突会让整行被跳过，工具名冲突会让注册失败。

## 一个包只做一件事

- 一个包解决一类结果：一个工具、一组同领域的工具、或界面上的一个元素。
- 需要两套能力就拆两个包，各带自己的图标、文案、详情。合并的代价是"用户只想装一半"时没法装。
- 包之间不互相 import；共享逻辑复制或下沉到独立依赖，不要靠目录相对路径跨包引用。

## 模块与依赖

- 只用原生 ESM（`type: module`），不引构建工具、不提交 `dist/`。
- 默认**零依赖**：`node:` 内置模块 + DSH 提供的能力够用。
- 确需依赖时：写进 `package.json` 的 `dependencies`，并在 `docs/DETAIL.md` 的「限制」里写明为什么需要它。
- `client.js` 不能写 `import`（不过构建），依赖从 `factory(require)` 取。

## 文案与资源

- `locale/en.json` 和 `locale/zh.json` 都必须有 `meta.title`、`meta.description`。
- 英文标题用句首大写（`Forge bench badge`，不是 `Forge Bench Badge`）；中文标题写功能，不写"插件"。
- `meta.description` 一句话说清"用户在哪看到什么/模型多出什么能力"，不要贴模板文案。
- 图标原创或来自可再分发的素材，保留必要的署名信息；格式 SVG/PNG/JPEG/WebP，≤ 256 KiB，路径留在包内。
- `docs/DETAIL.md` 固定三段：**功能**、**用法**、**限制**。只写已经验证过的行为。

## 单元登记与版本

- 每个单元（插件包 / Skill）在 `registry/units.json` 登记一行：`slug` / `kind` / `version` / `status` / `since` / `summary`。**这是唯一索引**，新增由脚手架自动写入。
- 版本真值：插件看 `package.json` 的 `version`，Skill 看 `registry/units.json`；两处都必须与自己的 `CHANGELOG.md` 首个版本段相等，`validate --strict` 强制。
- 版本只由 `node scripts/release.mjs <slug> --bump patch|minor|major` 写。手改 = 漂移。
- tag 格式 `<slug>@v<version>`，annotated，打在 `main` 的发布提交上；不移动、不复用、不强推。
- 语义化与破坏性清单见 [版本与发布](06-versioning-and-release.md)。

## 生成物

- `README.md` 的 `units:begin` / `units:end` 区块与 `docs/INDEX.md` 由 `node scripts/sync-index.mjs` 从 registry 渲染，**不要手改**；`validate` 会检查是否过期。
- 改 registry 或新增单元后立刻重生成，再提交。

## 测试

- 每个插件必须有 `test/*.test.mjs`，只用 `node:test`，不引第三方断言库。
- 新增或改变行为时，先补一条断言再改实现；断言对象是"用户/模型可观察的结果"，不是内部函数名。
- 跑法：`node scripts/test.mjs [slug]`。

## 校验与 CI

- 提交前本地过三道：`node scripts/validate.mjs --strict`、`node scripts/smoke.mjs`、`node scripts/test.mjs`。
- CI 工作流是 `templates/ci/validate.yml`。本仓库暂不跟踪 `.github/workflows/`：推送凭据没有 `workflow` 权限时，任何包含该路径的推送都会被 GitHub 拒绝。换成有权限的凭据后复制进去即可，工作流内容不需要改。
- CI 与本地跑同一套命令；规则不允许"CI 通过但本地没跑过"。

## 提交

```
<type>(<scope>): <summary>

feat(hello-dock): add composer dock badge
fix(echo-tool): count code points instead of UTF-16 units
docs(quickstart): clarify new-session requirement for skills
chore(ci): pin node 22 in validate workflow
```

- `type`：`feat` / `fix` / `docs` / `refactor` / `test` / `chore`。
- `scope`：包 slug 或 `repo`。
- 一个提交只做一件事；`node scripts/validate.mjs` 必须绿。

## 禁止项

- 手写 profile 的 `package.json`、`cordis.patch.yml`，或在 `$DSH_HOME` 下直接建包。
- 手改版本号、`registry/units.json` 之外的"影子清单"、README 生成区块或 `docs/INDEX.md`。
- 提交 `node_modules`、个人绝对路径、密钥、会话导出。
- 在包里写绝对路径或指到包外的符号链接（图标与详情资源会被拒）。
- 把未验证的行为写进 `meta.description`、`docs/DETAIL.md` 或 `CHANGELOG`。
- 在同一个 PR 里顺手重构无关单元。