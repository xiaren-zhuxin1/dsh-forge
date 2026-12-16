## 这个改动解决什么

<!-- 一句话：用户在哪个位置看到什么结果，或模型多出什么能力。 -->

## 层级

- [ ] 追加到现有单元：`<slug>`
- [ ] 新建单元（已登记 registry）
- [ ] 仓库级（脚本 / 规则 / 模板）

## 产物形态

- [ ] Host 插件（工具 / 事件 / 服务）
- [ ] Web UI 插件（插槽 / 面板 / 元素）
- [ ] Skill
- [ ] 只改文档 / 脚手架 / 校验

## 验证

- [ ] `node scripts/validate.mjs --strict` 通过（贴输出）
- [ ] `node scripts/smoke.mjs` 通过（贴输出）
- [ ] `node scripts/test.mjs` 通过（新行为有断言）
- [ ] `node scripts/sync-index.mjs` 之后索引无变化
- [ ] 安装结果 `application: applied`，插件行 `enabled`
- [ ] 行为取证：工具被真实调用一次（返回值可验算），或刷新页面看到新元素（贴截图/回显）
- [ ] Skill：新会话可见，真实任务跑通一次

## 版本与契约

- [ ] 是否破坏性（工具名/参数/返回字段/插槽名/locale key/Skill 触发语义）？
- [ ] 已执行 `release.mjs --bump patch|minor|major`（或说明本次不发版）
- [ ] `CHANGELOG.md` 已记一条；首个版本段等于 registry 版本

## 没验证的部分

<!-- 写清楚这次没做到什么，同步更新 docs/DETAIL.md 的「限制」。 -->