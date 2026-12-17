# 单元索引

> 由 `scripts/sync-index.mjs` 从 [registry/units.json](../registry/units.json) 生成，请勿手改。
> 增删单元后运行 `node scripts/sync-index.mjs`，再用 `node scripts/validate.mjs --strict` 确认索引与登记表一致。

| 类型 | 单元 | 版本 | 状态 | 入口 | 说明 |
| --- | --- | --- | --- | --- | --- |
| 插件 | `echo-tool` | 0.1.0 | 稳定 | [`packages/echo-tool`](../packages/echo-tool) | 零依赖 Host 工具示例：注册 forge_echo 回显文本并给出长度与 sha256。 |
| 插件 | `hello-dock` | 0.1.0 | 稳定 | [`packages/hello-dock`](../packages/hello-dock) | Web UI 示例：在 composer dock 插槽画一枚 dsh-forge 徽章。 |
| Skill | `dsh-forge-scaffold` | 0.2.0 | 稳定 | [`skills/dsh-forge-scaffold/SKILL.md`](../skills/dsh-forge-scaffold/SKILL.md) | 在本仓库新建或修改插件/Skill 时加载的开发流程 skill。 |
| 插件 | `fixed-title` | 0.1.0 | 实验 | [`packages/fixed-title`](../packages/fixed-title) | 把浏览器标签页标题钉死在「DeeSeek Harness」，不再跟随当前会话标题变化。 |
| 插件 | `server-resource-monitor` | 0.1.0 | 实验 | [`packages/server-resource-monitor`](../packages/server-resource-monitor) | 服务器资源监控页面：CPU、内存/Swap、磁盘/IO、网络（含 IP/MAC/网关/DNS）、负载与 Top 进程，带趋势、可用余量和按阈值判定。 |
| 插件 | `session-navigation` | 0.3.2 | 稳定 | [`packages/session-navigation`](../packages/session-navigation) | 近期会话切换面板（Ctrl/Cmd+Shift+K）与侧边栏悬浮临时展开；只读浏览器内已加载的会话摘要。 |

## 读法

- **类型**：`插件` 是可安装的 bundle（`packages/<slug>`）；`Skill` 是 `SKILL.md`（`skills/<slug>`）。
- **版本**：每个单元独立 semver。插件的真值在它的 `package.json`，Skill 的真值在 `registry/units.json`；两处必须与 changelog 的最新版本段一致。
- **状态**：`实验` 可以先变；`稳定` 的改动要遵守 [约定与版本](03-conventions.md#版本) 的兼容性规则；`弃用` 仍可用但不再加功能；`归档` 只读保留。
- **入口**：插件目录下 `package.json` 的 `exports["."]` 是 Host 入口，`docs/DETAIL.md` 是插件详情页正文。
