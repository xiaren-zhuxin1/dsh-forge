# Forge 回声工具

Host 工具插件的最小完整示例：声明 `inject: ['tools']`，在 `apply` 里用 `ctx.tools.register` 注册一个模型可调用的工具。

## 功能

注册工具 `forge_echo`：

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `text` | string | 是 | 要回显的 UTF-8 文本，原样保留 |
| `uppercase` | boolean | 否 | 转大写后再回显，hash 基于最终返回的文本 |

返回 `{ text, length, sha256 }`：长度按 Unicode 码点计，`sha256` 是返回文本的 64 位十六进制摘要。模型看到的一行是 `forge_echo → <文本> (<长度> chars, sha256 <前 12 位>…)`。

## 用法

1. 装进当前 profile，确认插件行 `enabled`。
2. 开新会话，工具列表里应出现 `forge_echo`。
3. 让模型调用一次，例如对 `hello forge` 取大写，返回文本应为 `HELLO FORGE`、长度 11。
4. 校验摘要：`printf '%s' 'HELLO FORGE' | shasum -a 256` 应等于返回的 `sha256`。

## 限制

- 只做纯函数回显，不读写文件、不发网络请求、不留副作用。
- 没有 `Config` schema，因此没有插件级配置项；需要配置时参考 `docs/01-plugin-anatomy.md` 里 schemastery 的写法。
- 工具名不带项目前缀冲突检测：装第二个同名 `forge_echo` 的插件时，工具注册会一起失败，排查时先看这里。