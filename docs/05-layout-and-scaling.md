# 布局与生长

仓库今天 5 个插件 + 1 个 Skill（另有 `projects/` 项目层），明天会有十几个。这份文档定义"东西放哪、什么时候该拆"，新增需求不需要重新设计目录。单元内部结构见 [01](01-plugin-anatomy.md) / [02](02-skill-anatomy.md)。

## 1. 三层模型

```
仓库根（治理层）      AGENTS.md README docs/ registry/ scripts/ templates/ .github/
   ├── 单元（安装层）  packages/<slug>/ · skills/<slug>/   可单独安装、禁用、升版、打 tag
   └── 实现（模块层）  <unit>/lib/ · test/ · docs/          只在单元内可见
```

判据：**能被用户单独装上或单独关掉的东西，才配当单元**；否则它只是某个单元 `lib/` 里的一段实现。

## 2. 单元统一外形

插件：`package.json` · `cordis.patch.yml` · `index.js`（薄入口）· `lib/`（需要时）· `client.js`（仅 UI）· `test/` · `locale/{en,zh}.json` · `docs/DETAIL.md` · `icon.svg` · `CHANGELOG.md`。

Skill：`SKILL.md` · `CHANGELOG.md` · `references/` · `scripts/` · `assets/`。

入口保持薄（目标 ≤ 120 行）：注册、装配、把逻辑交给 `lib/`。

## 3. 追加还是新建

先问：**用户会希望它和现有能力一起装、一起关吗？**

| 信号 | 追加 | 新建 |
| --- | --- | --- |
| 可见位置 | 同一插槽 / 同一工具族的补充 | 新插槽、新工具族 |
| 开关语义 | 一起装一起关 | 需要独立禁用 |
| 版本节奏 | 同步演进 | 一方高频、一方稳定 |
| 依赖 | 不新增 | 引入重依赖/外部服务 |
| 叙事 | 现有图标与文案说得通 | 需要自己的图标与详情页 |
| 体量 | 实现仍 < ~400 行 | 已能清晰拆出独立职责 |

**追加的固定动作**（漏一条就是半成品）：

1. 行为改在 `index.js` / `client.js` / `lib/`。
2. `test/` 加断言（新参数、新分支、新注册）。
3. `CHANGELOG.md` 的 `Unreleased` 记一条。
4. `docs/DETAIL.md` 的功能与限制段同步。
5. 需要发版时 `node scripts/release.mjs <slug> --bump minor|patch`。

**新建**：`node scripts/new-plugin.mjs <slug> --kind host|ui` 或 `new-skill.mjs` —— 会自动建目录与骨架、写 CHANGELOG 与 `test/`、登记 registry、重生成索引。填完实现与文案后过三关，首次入库用 `release --tag-only`。

## 4. 单元内部怎么长大

| 信号 | 做法 |
| --- | --- |
| 入口超过 ~120 行 | 逻辑搬进 `lib/<topic>.mjs`，入口只留注册 |
| 一个文件两种以上职责 | 按"能不能单独测"拆文件 |
| 参数/分支变多 | 先加测试再改实现 |
| 文档超过 ~100 行 | `DETAIL.md` 分节；仓库级规则进 `docs/` |
| 想 import 另一个单元 | 停下：复制，或把它下沉成独立单元；不要 `../../other-package` |

## 5. 拆包与归档

拆包时机：一个单元开始承担两套开关、两套受众、两套依赖，或单文件长期超过 ~400 行。

1. 新 slug 按新单元建，旧单元先不动；
2. 行为迁过去并补测试，迁移期两个单元都登记；
3. 旧单元转 `deprecated`，`DETAIL.md` 顶部写迁移路径；
4. 至少一个 minor 后转 `archived`（目录与 tag 保留，不再发版）。

状态含义见 [约定与版本](03-conventions.md#弃用与归档)。

## 6. 根目录容量

根目录只允许：`AGENTS.md README.md CONTRIBUTING.md CHANGELOG.md LICENSE docs/ registry/ scripts/ templates/ packages/ skills/ projects/ .github/`。

`projects/<name>/` 是**项目层**：完整上游工具项目快照（如 `projects/caliper/`），不是 DSH 单元，不进 `registry/units.json`，不走 `release.mjs`。规则见 [06-project-layer.md](06-project-layer.md)。

- 不放 `src/`、`lib/`、`utils/`；`scripts/` 只放仓库工具，不放某个单元的运行时代码。
- 新增根级文档要同时更新 README 的文档地图。

## 7. 未来拆成多个仓库

布局已为拆分留路：每个单元自包含，`package.json` 带 `name`/`version`/`exports`/`files`；tag 带单元前缀（`<slug>@v<version>`）；registry 是纯 JSON。搬迁时连同目录与 tag 一起走即可。

## 8. 反模式

| 反模式 | 后果 |
| --- | --- |
| 所有工具塞进一个 `toolbox` | 用户无法只关掉其中一个，版本被最活跃的工具拖死 |
| 单元间相对路径 import | 拆包即断，装到 profile 后路径也不成立 |
| 根目录建 `src/` 放共享逻辑 | 根目录变成第二个应用，安装/版本边界消失 |
| `files: ["*"]` | 测试、变更记录、密钥风险一起发出去 |