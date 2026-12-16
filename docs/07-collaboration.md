# 协作：人工与 AI 走同一条流水线

这个仓库同时被人和 AI 修改。规则只写一套，区别只有两点：**人可以为"要不要做"拍板，AI 必须报告"哪些没验证"**。

## 1. 角色与权限

| 角色 | 可以决定 | 必须遵守 |
| --- | --- | --- |
| 人（仓库所有者） | 要不要新建单元、要不要破坏性变更、要不要删除/重命名、是否引入依赖 | 同样跑校验；同样不手改生成物 |
| AI agent | 单元内部实现、文案、测试、文档、版本递增（按规则） | [AGENTS.md](../AGENTS.md) 的硬规则；不越权做上面四件事 |
| CI | 只读校验 | 失败即阻断合并，不做修复 |

## 2. 人工流程

```bash
# 1. 开分支（命名见下）
git switch main && git pull
git switch -c feat/repo-stats

# 2. 改动（追加先改测试，新建先跑脚手架）
node scripts/new-plugin.mjs repo-stats --kind host --title "Repo stats" --description "..."

# 3. 三道自动关
node scripts/validate.mjs --strict
node scripts/smoke.mjs
node scripts/test.mjs

# 4. 需要发版时
node scripts/release.mjs repo-stats --bump minor

# 5. 提交与推送
git add -A && git commit -m "feat(repo-stats): add repo_stats tool"
git push -u origin feat/repo-stats
```

分支命名：

| 前缀 | 用途 | 例 |
| --- | --- | --- |
| `feat/<slug>-<topic>` | 新能力 / 新单元 | `feat/repo-stats` |
| `fix/<slug>-<topic>` | 修 bug | `fix/echo-tool-codepoints` |
| `docs/<topic>` | 只改文档 | `docs/versioning` |
| `chore/<topic>` | 脚本、模板、CI | `chore/ci-template` |

提交信息：`<type>(<scope>): <summary>`，`scope` 用单元 slug 或 `repo`。一个提交只做一件事。

## 3. AI 流程

AI 的目标不是"改完就行"，是**改完之后仓库仍然自洽**。

1. **读**：`AGENTS.md` → 相关 `docs/` → 目标单元的 `CHANGELOG.md` / `docs/DETAIL.md` / `test/` → 代码。
2. **判层级**：追加还是新建？（`docs/05` 第 3 节）判不出来先问人，不要猜着开工。
3. **改**：行为 + 测试 + changelog 一条 + 详情页限制段，四处一起动。
4. **验**：`validate --strict` → `smoke` → `test`；能装就装一次，真实调用一次。
5. **记账**：`sync-index.mjs`（新单元时）；发版用 `release.mjs`。
6. **报告**：按 `AGENTS.md` 第 11 节的模板，**必须写"未验证"**。

AI 不允许做的事（会被人为打断的）：删除/重命名单元、引入依赖、跨单元重构、改 `AGENTS.md` 或 `docs/03` 的硬规则、为了让校验通过而放宽校验。

## 4. PR 要求

一个 PR 一个单元（仓库级改动除外）。PR 描述必须包含：

- 这次解决什么问题，用户在哪个位置看到结果；
- 层级判断：追加 / 新建 / 仓库级；
- 验证到哪一道关（贴 `validate` / `smoke` / `test` 输出，装过的贴 `application` 与一次真实回显）；
- 未验证的部分；
- 是否破坏性、是否需要 `release --bump`。

模板见 `.github/PULL_REQUEST_TEMPLATE.md`。

## 5. 评审清单

通用：

- [ ] 改动落在正确层级；没有顺手重构无关单元。
- [ ] `registry` 与真值一致；索引已重生成（`validate` 会抓）。
- [ ] 版本递增与变更性质匹配（patch / minor / major）。
- [ ] 新行为有测试；测试断言的是行为而非实现细节。
- [ ] 文档只写验证过的行为。

插件：

- [ ] 工具 `name` / 参数 / `output.schema` / `render` 对齐；无破坏性改名。
- [ ] `locale` en+zh 都是真实文案；图标是原创且 ≤ 256 KiB。
- [ ] `files` 覆盖运行时文件；`client.js` 无 `import`。

Skill：

- [ ] `description` 写的是"什么时候用"，不是实现介绍。
- [ ] 正文有验证步骤；引用的 `references/` 存在。
- [ ] 装到 `$DSH_HOME/skills` 后新会话可见。

## 6. 并发与冲突

- **同一单元**一次只开一个 PR；两处同时改同一 slug 会让 changelog 与版本互相覆盖。
- **不同单元**可以并行；合并顺序影响不大。
- `registry/units.json` 与生成物是热点：**后合并的人重跑** `node scripts/sync-index.mjs` 再提交一次，不要手工解冲突。
- 版本冲突（两个 PR 都升同一单元）以后合并者的语义为准重新 `--bump`。

## 7. 沟通约定

- 需求先用 `.github/ISSUE_TEMPLATE/plugin-proposal.yml` 写成"结果 + 验证方式 + 边界"，判不清形态的提案先补信息再开工。
- 评审只提两类意见：**会破坏契约的**、**会让下一个人改错的**。风格偏好不进评审。
- 一次交付一个单元；跨单元的需求拆成多个 PR，用 issue 串起来。