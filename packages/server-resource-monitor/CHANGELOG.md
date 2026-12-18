# server-resource-monitor 变更记录

格式：`## [x.y.z] - YYYY-MM-DD`，段落用 Added / Changed / Fixed / Removed。版本必须与 `registry/units.json` 及 `package.json` 一致。

## Unreleased

- 网络表增加每个接口的今日累计接收/发送流量，以及物理网卡今日合计。
- IP 地址列单行省略显示，悬停 `title` 查看全部 IPv4/IPv6 地址。
- 每日流量状态持久化到 `$DSH_HOME/state/server-resource-monitor/daily-traffic.json`，每分钟轻量刷新日切基线。

## [0.1.0] - 2026-12-17

### Added

- 左侧边栏常驻「服务器资源监控」页与主面板页面。
- CPU、内存/Swap、磁盘容量与 IO、网络、负载和 Top 进程监控。
- 网络信息包含 IPv4/IPv6、MAC、MTU、默认网关和 DNS。
- 约 10 分钟趋势、可用余量、阈值判定与瓶颈提示。
- 刷新间隔选择、暂停/继续、手动刷新、JSON 快照导出。
- 按需采样：页面关闭后不后台运行；磁盘容量 30 秒缓存、进程详情 10 秒采样。
- 单元测试覆盖指标快照、缺失值、共享磁盘、IP 字段和历史缓冲。
