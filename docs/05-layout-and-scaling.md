# 布局与生长：仓库怎么装下以后所有需求

仓库今天有 2 个插件、1 个 Skill，明天会有十几个。这份文档定义"东西放哪、什么时候该拆"，让新增需求不需要重新设计目录。

## 1. 三层模型

```
仓库根（治理层）        AGENTS.md README.md docs/ registry/ scripts/ templates/ .github/
      │                 只放规则、工具、清单；不放业务代码
      ├── 单元（安装层）  packages/<slug>/  skills/<slug>/
      │                 能被单独安装/禁用/升版/打 tag 的最小发布单位
      └── 实现（模块层） <unit>/lib/*.mjs  <unit>/test/  <unit>/docs/
                        只在本单元内使用，外部不可见
```

**判据**：任何东西如果能被用户单独装上或单独关掉，它就是"单元"；不能，它就应该待在某个单元的 `lib/` 里。

## 2. 单元的统一外形

插件包（`packages/<slug>/`）：

```
package.json        manifest：exports / files / dsh.bundle / dsh.client
cordis.patch.yml    插入 profile 插件表的行（id = slug）
index.js            薄入口：只做注册（目标 ≤ 120 行）
lib/                实现模块；纯函数优先，方便测
client.js           仅 UI 插件：不过构建的客户端半区
test/               *.test.mjs，node:test，零依赖
locale/en.json      meta.title / meta.description
locale/zh.json
docs/DETAIL.md      详情页：功能 / 用法 / 限制
icon.svg            ≤ 256 KiB，原创
CHANGELOG.md        首个版本段 = registry 里的版本
```

Skill（`skills/<slug>/`）：

```
SKILL.md            frontmatter: name(=目录名) / description(触发条件)
CHANGELOG.md        版本真值在 registry，这里记变更
references/         长资料，按需读（正文给读取条件）
scripts/            可执行的机械步骤
assets/             模板、字体等产物骨架
```

## 3. 追加 vs 新建

**先问一句：这次的需求，用户会希望它和现有能力一起装、一起关吗？**

| 信号 | 追加到现有单元 | 新建单元 |
| --- | --- | --- |
| 用户可见位置 | 同一个插槽 / 同一个工具的补充 | 新插槽、新工具族 |
| 开关语义 | 一起装一起关 | 需要独立禁用 |
| 版本节奏 | 同步演进 | 一方高频变、一方稳定 |
| 依赖 | 不新增依赖 | 引入重依赖/外部服务 |
| 叙事 | 现有图标与文案说得通 | 需要自己的图标与详情页 |
| 体量 | 实现文件仍 < ~400 行 | 已能清晰拆出独立职责 |
| 受众 | 同一个使用场景 | 个人工作台 vs 团队共用 |

**追加时的检查清单**（照做就不会漏）：

1. 行为改在 `index.js` / `client.js` / `lib/`，入口保持薄。
2. `test/` 里加断言（新参数、新分支、新插槽注册）。
3. `CHANGELOG.md` 的 `Unreleased` 写一条。
4. `docs/DETAIL.md` 同步功能/限制；改契约就在「限制」写清破坏性。
5. `locale` / 图标只在"叙事真的变了"时改（改了也是破坏性变更的一部分）。
6. 需要发版：`node scripts/release.mjs <slug> --bump minor|patch`。

**新建时的检查清单**：

1. `node scripts/new-plugin.mjs <slug> --kind host|ui` 或 `new-skill.mjs`。
2. 它会自动：建目录、写骨架、建 CHANGELOG、登记 registry、重生成索引。
3. 填实现 → 填文案 → 填详情 → 画图标。
4. `validate --strict` + `smoke` + `test` 三绿。
5. 首次发布：`node scripts/release.mjs <slug> --tag-only`（0.1.0 已就位时）或 `--set 0.1.0`。

## 4. 单元内部怎么长大

| 信号 | 做法 |
| --- | --- |
| 入口超过 ~120 行 | 把逻辑搬进 `lib/<topic>.mjs`，入口只留注册 |
| 一个文件有两种以上职责 | 拆文件，按"能不能单独测"来分 |
| 参数/分支变多 | 先加测试再改实现；测试就是行为规格 |
| 文档超过 ~100 行 | `DETAIL.md` 分节；仓库级规则进 `docs/` |
| 需要复用另一个单元的逻辑 | 停止：复制，或把它下沉成独立单元；不要 `../../other-package/...` |

**拆包的时机**：当"追加"开始让某个单元承担两套开关、两套受众、两套依赖，或者单文件长期超过 ~400 行。拆的时候：

1. 新 slug 先按新单元建（保留旧单元不动）；
2. 把行为迁过去并补测试，重复实现期间两个单元都登记在 registry；
3. 旧单元转 `deprecated`，`DETAIL.md` 顶部写清迁移路径；
4. 至少一个 minor 周期后转 `archived`（目录保留，不再发版）。

## 5. 命名与可扩展性

- slug 用 kebab-case，按"领域 + 结果"命名：`repo-stats`、`time-badge`、`pdf-split`。避免 `utils`、`helpers`、`misc` 这类无边界名字。
- 工具名 snake_case，带单元前缀避免全局冲突：`forge_echo`、`repo_stats`。
- 插槽注册 id 用 slug，保证一个单元在一个插槽里最多出现一次。
- 未来的命名空间：如果某天要按领域分组（例如 `dsh-*` 全家桶），**迁移的是目录而非 slug**；registry 的 `slug` 是稳定标识，`package.json` 的 `name` 可以带更长的 scope。

## 6. 根目录的容量上限

根目录只允许这些位置，新增根级文件要先问自己"这是治理还是业务"：

```
AGENTS.md  README.md  README.en.md  CONTRIBUTING.md  CHANGELOG.md  LICENSE
docs/  registry/  scripts/  templates/  packages/  skills/  .github/
```

- 不允许根级 `src/`、`lib/`、`utils/`。
- `scripts/` 只放仓库工具，不放某个单元的运行时代码。
- 新增根级治理文档要同时在 `docs/INDEX.md` 的邻居（README 文档地图）里登记。

## 7. 未来拆成多个仓库

当前布局已经为"拆分"留了后路，不需要重写：

- 每个单元是自包含目录，`package.json` 已带 `name`/`version`/`exports`/`files`；
- 版本 tag 带单元前缀（`<slug>@v<version>`），拆出去时可直接对应；
- registry 是纯 JSON，可被外部工具读取；
- 只要把 `packages/<slug>` 连目录带 tag 搬走，即可独立成仓；留下 `archived` 记录与迁移说明即可。

## 8. 反模式

| 反模式 | 后果 |
| --- | --- |
| 所有工具塞进一个 `toolbox` 插件 | 用户无法只关掉其中一个，版本节奏被最活跃的工具拖死 |
| 单元之间相对路径 import | 拆包即断，安装到 profile 后路径也不成立 |
| 在根目录建 `src/` 放共享逻辑 | 根目录变成第二个应用，安装/版本边界消失 |
| 用 `files: ["*"]` 打包一切 | 测试、变更记录、密钥风险一起发出去 |
| 一个 slug 装两类受众 | locale、图标、详情页互相将就，最终谁都不合用 |