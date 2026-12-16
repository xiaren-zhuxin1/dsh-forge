# 版本与发布

每个单元独立版本、独立 changelog、独立 tag。仓库本身不发布（根 `package.json` 是 `private`，版本号只是占位）。

## 1. 版本真值归谁

| 单元类型 | 真值位置 | 镜像 | 谁写 |
| --- | --- | --- | --- |
| 插件 | `packages/<slug>/package.json` 的 `version` | `registry/units.json` | 只能由 `scripts/release.mjs` |
| Skill | `registry/units.json` 的 `version` | 自己的 `CHANGELOG.md` 首个版本段 | 只能由 `scripts/release.mjs` |

`node scripts/validate.mjs --strict` 会强制三处一致：

```
registry.version == package.json.version（插件）
registry.version == CHANGELOG.md 的首个 ## [x.y.z]（两者）
```

任何手改都会在 `validate` 里立刻失败——这是故意的。

## 2. 语义化版本怎么用

| 递增 | 含义 | 例 |
| --- | --- | --- |
| `patch` | 修 bug、改文案、改文档，行为契约不变 | 修正码点长度计算 |
| `minor` | 新增能力、新增参数（可选）、新增插槽注册，旧用法仍可用 | 新增 `uppercase` 参数 |
| `major` | 破坏性变更：改工具名、删参数、改 `output.schema` 字段、改插槽名、改 Skill 触发语义 | 把 `forge_echo` 改名 |

0.x 阶段约定：

- `0.x.y` 里 minor 可以带行为调整，但**同一 minor 内的 patch 必须向后兼容**。
- 到 `1.0.0` 意味着"对外契约冻结"，之后破坏性变更必须 major + 弃用周期。

## 3. 什么算对外契约（破坏性清单）

- 工具：`name`、参数名、参数类型与必填性、`output.schema` 字段名与类型、`output.render` 的内容结构。
- UI：插槽 `name`、注册 `id`、组件是否出现在同一位置。
- 显示：`locale` 的 `meta.title` / `meta.description` 被外部引用时（详情页、文档截图）。
- Skill：`name`（等于目录名，改名等于换单元）、`description` 的触发语义（改窄/改宽影响路由）。
- patch：行 `id`、`config` 字段名（`config` 是整体替换，删字段即破坏）。

只改实现、不改上面任何一项 → 不算破坏性。

## 4. CHANGELOG 格式

每个单元一个 `CHANGELOG.md`（Keep a Changelog 的简化版）：

```markdown
# echo-tool 变更记录

## Unreleased

- （进行中的改动写这里，发布时由 release.mjs 收进版本段）

## [0.1.0] - 2026-12-16

### Added

- 注册 forge_echo ...
```

规则：

- `## Unreleased` 永远保留在最上面（可以为空）。
- 版本段标题固定 `## [x.y.z] - YYYY-MM-DD`。
- 段落只用 `Added` / `Changed` / `Fixed` / `Removed` / `Deprecated`。
- 一条一句话，说"用户/模型看到的变化"，不写内部重构细节。
- 仓库级变更（脚本、规则、脚手架）记在根 `CHANGELOG.md`，不要混进单元 changelog。

## 5. 发布流程

```bash
# 1. 确认 Unreleased 里已有这次的内容
node scripts/validate.mjs --strict
node scripts/test.mjs

# 2. 发布（会改版本、收 changelog、重生成索引、再校验、提交、打 tag）
node scripts/release.mjs <slug> --bump minor

# 3. 推送提交与 tag
git push && git push --tags
```

`release.mjs` 做这些事，按顺序：

1. 从 registry 读当前版本，按 `--bump` 或 `--set` 算出新版本；
2. 写回真值（插件 `package.json` / Skill registry），同步 registry；
3. 把 `## Unreleased` 段变成 `## [新版本] - 今天`，并在上方补一个空的 `## Unreleased`；
4. 重新生成 `README` 单元表与 `docs/INDEX.md`；
5. 跑 `validate --strict`，不绿就中止（不留半成品提交）；
6. `git add -A` + `git commit -m "chore(release): <slug>@<version>"`；
7. 打 annotated tag `<slug>@v<version>`。

其他模式：

| 命令 | 用途 |
| --- | --- |
| `--set 1.2.3` | 指定版本（不按语义递增） |
| `--bump patch\|minor\|major` | 语义递增 |
| `--tag-only` | 只打 tag，不动版本与 changelog（首次入库补 tag 用） |
| `--dry-run` | 只打印计划，不写文件、不提交 |
| `--no-commit` / `--no-tag` | 只改文件，由你手动提交/打 tag |

## 6. Tag 规范

- 格式：`<slug>@v<version>`，例：`echo-tool@v0.1.0`、`dsh-forge-scaffold@v0.1.0`。
- 一律打 **annotated tag**，message 写 `<slug> <version>`（release.mjs 自动）。
- 打在 `main` 的发布提交上；不要在分支上打。
- **不移动、不复用、不强推**。发错了就发一个新 patch，tag 保留为证据。
- 查询：`git tag -l "echo-tool@*"`、`git show echo-tool@v0.1.0`。

## 7. 弃用与归档

status 在 `registry/units.json` 里，三个状态各有明确含义：

| 状态 | 含义 | 允许的改动 |
| --- | --- | --- |
| `experimental` | 接口可能变，别依赖 | 任意，含破坏性 |
| `stable` | 契约有效，用户可依赖 | 遵守第 2 节的递增规则 |
| `deprecated` | 仍可用，但不再加功能 | 只修安全/阻断性 bug；`DETAIL.md` 顶部写迁移路径 |
| `archived` | 只读保留，不再发版 | 只改文档 |

弃用流程：

1. `DETAIL.md` 顶部加 `> **已弃用**：改用 <新单元>，迁移方式 …`；
2. registry `status: "deprecated"`，`CHANGELOG` 记一条 `Deprecated`；
3. 至少保留一个 minor 周期；
4. 转 `archived`（目录与 tag 保留，插件从 profile 卸载由用户决定）。

删除单元是破坏性动作，见 `AGENTS.md` 第 10 节：必须由人确认。

## 8. 与 DSH 版本的关系

单元对 DSH 的依赖是**隐式契约**：用到的服务（`ctx.tools`、`ctx.slots`）与插槽名来自当前安装的 DSH。升级 DSH 后：

1. 重跑 `validate` / `smoke` / `test`（覆盖不到运行期）；
2. 至少装一次受影响单元，看插件行与行为（包 `docs/04-verification.md`）；
3. 如果 DSH 改了服务或插槽，按破坏性流程升 major，并在 changelog 写"要求 DSH ≥ x"。

建议在 `docs/DETAIL.md` 的「限制」里写明"在哪个 DSH 版本上验证过"。

## 9. 回滚

- 代码：`git revert <发布提交>`，然后 `--bump patch` 发一个修复版（不要删 tag）。
- 已装插件：在 **Plugins** 里禁用该行即可，配置保留；要彻底移除用 `remove_bundle`。
- Skill：删 `$DSH_HOME/skills/<slug>`（软链只删链接）。
- 版本降级不是常规操作；如果非降不可，用 `--set` 发一个新版本号，不移动旧 tag。