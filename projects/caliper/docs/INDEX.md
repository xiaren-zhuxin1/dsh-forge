# Caliper 文档索引

本目录是 dsh-forge `projects/caliper/` 项目层快照：来自 `xiaren-zhuxin1/caliper` @ `26b7b88`（v0.16.2）。
项目层不是 DSH 单元（不进 `registry/units.json`，不走 `release.mjs`），保留原仓的目录结构。

## 先看这几份

| 想看什么 | 读 |
| --- | --- |
| 项目是什么、怎么装、CLI 怎么用 | [README.md](../README.md) |
| 为什么这么设计（概念、契约、闸门算法） | [DESIGN.md](../DESIGN.md) |
| 哪些判定是确定性的、哪些不是 | [DETERMINISM.md](../DETERMINISM.md) |
| 里程碑与当前进度 | [ROADMAP.md](../ROADMAP.md) |

## 文档地图

| 文件 | 内容 |
| --- | --- |
| [README.md](../README.md) | 总览、安装、CLI、规则总表、评测、字段口径、开发；上半部按版本记变更 |
| [DESIGN.md](../DESIGN.md) | 设计方案：问题定义、设计原则、架构、数据契约、四道闸算法、状态机 |
| [DETERMINISM.md](../DETERMINISM.md) | 确定性说明：哪些校验可复算、哪些只能作提示 |
| [ROADMAP.md](../ROADMAP.md) | 阶段计划（M0–M4）与依赖顺序 |
| [docs/gate-manual.md](gate-manual.md) | 动作门禁（工具 dispatch 之前）的设计说明（尚未实现） |
| [docs/dsh-plugin.md](dsh-plugin.md) | DSH 插件设计（`integrations/dsh-caliper-gate`） |
| [docs/provider-notes.md](provider-notes.md) | 服务商实测记录（跑过才知道的事实） |
| [docs/merge-financial-gate.md](merge-financial-gate.md) | 合并记录：financial-gate → caliper |
| [docs/branch-consolidation.md](branch-consolidation.md) | 分支收敛记录 |
| [integrations/dsh-caliper-gate/README.md](../integrations/dsh-caliper-gate/README.md) | DSH 门禁插件完整说明（安装、配置、状态机、排错） |
| [integrations/dsh-caliper-gate/docs/DETAIL.md](../integrations/dsh-caliper-gate/docs/DETAIL.md) | DSH 插件详情页：功能 / 用法 / 限制 |
| [integrations/dsh-caliper-gate/docs/INSTALL.md](../integrations/dsh-caliper-gate/docs/INSTALL.md) | DSH 插件安装说明 |
| [integrations/workbuddy-stop-hook/README.md](../integrations/workbuddy-stop-hook/README.md) | WorkBuddy Stop hook 说明 |
| [integrations/workbuddy-skill/SKILL.md](../integrations/workbuddy-skill/SKILL.md) | WorkBuddy 的 caliper-verify Skill |
| [integrations/dsh/SKILL.md](../integrations/dsh/SKILL.md) | DSH 用 caliper 的短说明 |

## 代码与测试

- 包入口：`pyproject.toml` → `caliper = "caliper.cli:main"`；源码 `src/caliper/`，测试 `tests/`（`pytest -q`）。
- DSH 门禁插件：`integrations/dsh-caliper-gate/`（`node --test test/*.test.mjs`）。
- 示例：`examples/`（`demo_verify.py`、`eval_live.py`、`live_check.py`、`live_repair.py` 与两份 sample）。
