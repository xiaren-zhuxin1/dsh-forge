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

## 版本与记账

- 新包从 `0.1.0` 起；行为变更升 minor，破坏性变更升 minor 并写清楚（0.x 阶段不假装稳定）。
- 每次功能变更在 `CHANGELOG.md` 的 `Unreleased` 下记一条，格式 `- 类型(范围): 一句话`。
- 新包要同时更新 README 的资产清单表；漏了表等于别人不知道它的存在。

## 校验与 CI

- 提交前本地过两道：`node scripts/validate.mjs --strict` 和 `node scripts/smoke.mjs`。
- CI 工作流是 `templates/ci/validate.yml`。本仓库暂不跟踪 `.github/workflows/`：推送凭据没有 `workflow` 权限时，任何包含该路径的推送都会被 GitHub 拒绝。换成有权限的凭据后复制进去即可，工作流内容不需要改。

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
- 提交 `node_modules`、个人绝对路径、密钥、会话导出。
- 在包里写绝对路径或指到包外的符号链接（图标与详情资源会被拒）。
- 把未验证的行为写进 `meta.description` 或 `docs/DETAIL.md`。