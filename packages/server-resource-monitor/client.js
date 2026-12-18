/**
 * Browser half of the server resource monitor bundle.
 *
 * The sidebar entry opens a standalone main-area page. The page polls the
 * Host's local-metric route every three seconds and renders it with the host
 * theme tokens and locale service; all timers and fetch work live inside the
 * page component and stop when the page unmounts.
 */
window.__ModuleLoader__.load({
  id: '@forge/server-resource-monitor',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const NS = 'server-resource-monitor'
    const PANEL_ID = 'server-resource-monitor'
    const ENDPOINT = '/api/server-resource-monitor/metrics'
    const REFRESH_MS = 3000
    const REFRESH_OPTIONS = [2000, 5000, 10000, 30000]
    let boundT = key => key

    const TONE_BY_LEVEL = {
      sufficient: 'success',
      tight: 'warn',
      insufficient: 'error',
      unknown: 'idle',
    }

    const DICTIONARIES = {
      zh: {
        'panel': '服务器资源监控',
        'title': '服务器资源监控',
        'subtitle': '每 {seconds} 秒自动刷新',
        'refresh': '刷新',
        'refreshing': '刷新中…',
        'paused': '已暂停自动刷新',
        'refreshInterval': '刷新间隔',
        'pause': '暂停',
        'resume': '继续',
        'export': '导出快照',
        'back': '返回对话',
        'updatedAt': '更新于 {time}',
        'staleData': '数据延迟 {seconds} 秒',
        'loading': '正在读取本机系统指标…',
        'refreshError': '刷新失败：{message}',
        'errorTitle': '无法读取系统指标',
        'errorHint': '请确认 Host 运行在 Linux 环境，并且当前用户可读取 /proc。',
        'retry': '重试',
        'overall': '总体判定',
        'bottleneck': '瓶颈原因',
        'noBottleneck': '各项资源均在阈值内',
        'statusHint': '按 CPU / 内存 / Swap / 磁盘 / IO / 网络 / 负载阈值综合判定',
        'headroom.title': '可用余量',
        'headroom.cpu': 'CPU {value}',
        'headroom.memory': '内存 {value}',
        'headroom.swap': 'Swap {value}',
        'headroom.disk': '磁盘 {value}',
        'status.sufficient': '资源充足',
        'status.tight': '资源偏紧',
        'status.insufficient': '资源不足',
        'status.unknown': '采样中',
        'partialWarning': '部分指标不可用：{message}',
        'metric.cpu': 'CPU',
        'metric.memory': '内存',
        'metric.swap': 'Swap',
        'metric.disk': '磁盘',
        'metric.diskIo': '磁盘 IO',
        'metric.network': '网络',
        'metric.load': '负载',
        'cpu.coreCount': '{count} 个逻辑核心',
        'cpu.overall': '整机使用率',
        'cpu.breakdown': '用户 {user} · 系统 {system} · IO 等待 {iowait} · Steal {steal}',
        'cpu.maxCore': '最高核心使用率：{value}',
        'cpu.cores': '各核使用率',
        'cpu.coreLabel': '核心 {index}',
        'thresholdPercent': '阈值：偏紧 ≥{tight}% · 不足 ≥{insufficient}%',
        'memory.used': '已用 {used} / {total}',
        'memory.available': '可用 {available}',
        'memory.cached': '缓存 {cached}',
        'memory.swap': 'Swap',
        'memory.swapUsed': '已用 {used} / {total}',
        'memory.swapDisabled': '未启用',
        'disk.worst': '最满本地分区：{mount}',
        'disk.used': '已用 {used} / {total}',
        'disk.columns.mount': '挂载点',
        'disk.columns.device': '设备',
        'disk.columns.fs': '文件系统',
        'disk.columns.scope': '范围',
        'disk.columns.inode': 'inode 使用率',
        'disk.local': '本地',
        'disk.shared': '共享',
        'disk.columns.used': '已用 / 总量',
        'disk.columns.usage': '使用率',
        'diskio.title': '磁盘 IO',
        'diskio.columns.device': '设备',
        'diskio.columns.read': '读取',
        'diskio.columns.write': '写入',
        'diskio.columns.iops': 'IOPS（读 / 写）',
        'diskio.columns.busy': '繁忙度',
        'network.title': '网络流量',
        'network.columns.interface': '接口',
        'network.columns.state': '状态',
        'network.columns.ip': 'IP 地址',
        'network.columns.mac': 'MAC 地址',
        'network.columns.today': '今日流量',
        'network.columns.rx': '下行',
        'network.columns.tx': '上行',
        'network.columns.link': '链路',
        'network.columns.errors': '错误 / 丢包',
        'network.up': '在线',
        'network.down': '离线',
        'network.noIp': '未配置 IP',
        'network.todayTotal': '今日合计：↓ {rx} · ↑ {tx}',
        'network.gateway': '网关 {value}',
        'network.dns': 'DNS {value}',
        'network.threshold': '阈值：偏紧 ≥{tight}% · 不足 ≥{insufficient}%；错误/丢包 ≥0.5 / 10 次/秒',
        'load.title': '系统负载',
        'load.one': '1 分钟',
        'load.five': '5 分钟',
        'load.fifteen': '15 分钟',
        'load.perCore': '每核 {value}',
        'load.running': '运行 / 总进程 {running} / {total}',
        'load.threshold': '阈值：偏紧 ≥{tight}/核 · 不足 ≥{insufficient}/核',
        'process.title': 'Top 进程',
        'process.count': '共 {count} 个进程',
        'process.countUnknown': '进程总数未知',
        'process.columns.pid': 'PID',
        'process.columns.name': '进程',
        'process.columns.cpu': 'CPU',
        'process.columns.mem': '内存',
        'process.columns.rss': 'RSS',
        'reason.cpu': 'CPU 使用率 {value}（最高核心 {maxCore}）',
        'reason.memory': '内存使用率 {value}',
        'reason.swap': 'Swap 使用率 {value}',
        'reason.disk': '磁盘 {subject} 使用率 {value}',
        'reason.diskIo': '磁盘 {subject} 繁忙度 {value}',
        'reason.network': '网络 {subject} 利用率 {value}',
        'reason.networkErrors': '网络 {subject} 错误 / 丢包 {value}/秒',
        'reason.load': '1 分钟负载 {value}（每核 {perCore}）',
        'footer.source': '数据来源：本机 /proc 与 /sys（Linux）',
        'empty': '暂无数据',
        'samplePending': '等待下一次采样…',
      },
      en: {
        'panel': 'Server resources',
        'title': 'Server resources',
        'subtitle': 'Refreshes every {seconds} seconds',
        'refresh': 'Refresh',
        'refreshing': 'Refreshing…',
        'paused': 'Auto-refresh paused',
        'refreshInterval': 'Refresh interval',
        'pause': 'Pause',
        'resume': 'Resume',
        'export': 'Export snapshot',
        'back': 'Back to conversation',
        'updatedAt': 'Updated {time}',
        'staleData': 'Data is {seconds}s old',
        'loading': 'Reading local system metrics…',
        'refreshError': 'Refresh failed: {message}',
        'errorTitle': 'System metrics unavailable',
        'errorHint': 'The Host must run on Linux and the current user must be able to read /proc.',
        'retry': 'Retry',
        'overall': 'Overall',
        'bottleneck': 'Bottlenecks',
        'noBottleneck': 'All resources are within their thresholds',
        'statusHint': 'Combined judgment from CPU, memory, swap, disk, IO, network, and load thresholds',
        'headroom.title': 'Headroom',
        'headroom.cpu': 'CPU {value}',
        'headroom.memory': 'Memory {value}',
        'headroom.swap': 'Swap {value}',
        'headroom.disk': 'Disk {value}',
        'status.sufficient': 'Sufficient',
        'status.tight': 'Tight',
        'status.insufficient': 'Insufficient',
        'status.unknown': 'Sampling',
        'partialWarning': 'Some metrics are unavailable: {message}',
        'metric.cpu': 'CPU',
        'metric.memory': 'Memory',
        'metric.swap': 'Swap',
        'metric.disk': 'Disk',
        'metric.diskIo': 'Disk IO',
        'metric.network': 'Network',
        'metric.load': 'Load',
        'cpu.coreCount': '{count} logical cores',
        'cpu.overall': 'Overall usage',
        'cpu.breakdown': 'User {user} · System {system} · IO wait {iowait} · Steal {steal}',
        'cpu.maxCore': 'Max core usage: {value}',
        'cpu.cores': 'Per-core usage',
        'cpu.coreLabel': 'Core {index}',
        'thresholdPercent': 'Thresholds: tight ≥{tight}% · insufficient ≥{insufficient}%',
        'memory.used': 'Used {used} / {total}',
        'memory.available': 'Available {available}',
        'memory.cached': 'Cached {cached}',
        'memory.swap': 'Swap',
        'memory.swapUsed': 'Used {used} / {total}',
        'memory.swapDisabled': 'Not enabled',
        'disk.worst': 'Fullest local filesystem: {mount}',
        'disk.used': 'Used {used} / {total}',
        'disk.columns.mount': 'Mount',
        'disk.columns.device': 'Device',
        'disk.columns.fs': 'Filesystem',
        'disk.columns.scope': 'Scope',
        'disk.columns.inode': 'inode usage',
        'disk.local': 'Local',
        'disk.shared': 'Shared',
        'disk.columns.used': 'Used / total',
        'disk.columns.usage': 'Usage',
        'diskio.title': 'Disk IO',
        'diskio.columns.device': 'Device',
        'diskio.columns.read': 'Read',
        'diskio.columns.write': 'Write',
        'diskio.columns.iops': 'IOPS (read / write)',
        'diskio.columns.busy': 'Busy',
        'network.title': 'Network traffic',
        'network.columns.interface': 'Interface',
        'network.columns.state': 'State',
        'network.columns.ip': 'IP address',
        'network.columns.mac': 'MAC address',
        'network.columns.today': 'Today',
        'network.columns.rx': 'Down',
        'network.columns.tx': 'Up',
        'network.columns.link': 'Link',
        'network.columns.errors': 'Errors / drops',
        'network.up': 'Up',
        'network.down': 'Down',
        'network.noIp': 'No IP assigned',
        'network.todayTotal': 'Today: ↓ {rx} · ↑ {tx}',
        'network.gateway': 'Gateway {value}',
        'network.dns': 'DNS {value}',
        'network.threshold': 'Thresholds: tight ≥{tight}% · insufficient ≥{insufficient}%; errors/drops ≥0.5 / 10 per second',
        'load.title': 'System load',
        'load.one': '1 min',
        'load.five': '5 min',
        'load.fifteen': '15 min',
        'load.perCore': 'Per core {value}',
        'load.running': 'Running / total processes {running} / {total}',
        'load.threshold': 'Thresholds: tight ≥{tight}/core · insufficient ≥{insufficient}/core',
        'process.title': 'Top processes',
        'process.count': '{count} processes',
        'process.countUnknown': 'Process total unavailable',
        'process.columns.pid': 'PID',
        'process.columns.name': 'Process',
        'process.columns.cpu': 'CPU',
        'process.columns.mem': 'Memory',
        'process.columns.rss': 'RSS',
        'reason.cpu': 'CPU usage {value} (busiest core {maxCore})',
        'reason.memory': 'Memory usage {value}',
        'reason.swap': 'Swap usage {value}',
        'reason.disk': 'Disk {subject} usage {value}',
        'reason.diskIo': 'Disk {subject} busy {value}',
        'reason.network': 'Network {subject} utilization {value}',
        'reason.networkErrors': 'Network {subject} errors / drops {value}/s',
        'reason.load': '1-minute load {value} (per core {perCore})',
        'footer.source': 'Source: local /proc and /sys (Linux)',
        'empty': 'No data',
        'samplePending': 'Waiting for the next sample…',
      },
    }

    const CSS = `
      .srm-root {
        height: 100%;
        overflow: auto;
        box-sizing: border-box;
        background: var(--dsw-alias-bg-base);
        color: var(--dsw-alias-label-primary);
      }
      .srm-root *, .srm-root *::before, .srm-root *::after { box-sizing: border-box; }
      .srm-container {
        max-width: 1240px;
        margin: 0 auto;
        padding: 24px 28px 48px;
        display: flex;
        flex-direction: column;
        gap: 14px;
        font-size: 13px;
        line-height: 1.5;
      }
      .srm-header {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 16px;
        flex-wrap: wrap;
        position: sticky;
        top: 0;
        z-index: 2;
        padding: 10px 0 8px;
        background: var(--dsw-alias-bg-base);
      }
      .srm-title-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
      .srm-title { margin: 0; font-size: 20px; line-height: 1.35; font-weight: 650; letter-spacing: -0.01em; }
      .srm-subtitle { margin-top: 6px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .srm-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .srm-updated { font-size: 12px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
      .srm-btn {
        appearance: none;
        border: 1px solid var(--dsw-alias-border-l1);
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-primary);
        border-radius: 6px;
        padding: 5px 12px;
        font: inherit;
        font-size: 12px;
        line-height: 1.4;
        cursor: pointer;
      }
      .srm-btn:hover { background: var(--dsw-alias-bg-layer-2); }
      .srm-btn:disabled { opacity: 0.55; cursor: default; }
      .srm-select {
        appearance: auto;
        border: 1px solid var(--dsw-alias-border-l1);
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-primary);
        border-radius: 6px;
        padding: 4px 6px;
        font: inherit;
        font-size: 12px;
        line-height: 1.4;
      }
      .srm-tone-success { --srm-tone: var(--dsw-alias-state-success-primary); }
      .srm-tone-warn { --srm-tone: var(--dsw-alias-state-warn-primary); }
      .srm-tone-error { --srm-tone: var(--dsw-alias-state-error-primary); }
      .srm-tone-idle { --srm-tone: var(--dsw-alias-label-secondary); }
      .srm-status-chip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        color: var(--srm-tone);
        background: var(--dsw-alias-bg-layer-2);
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 999px;
        padding: 2px 9px;
        font-size: 11.5px;
        line-height: 1.5;
        white-space: nowrap;
      }
      .srm-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; flex: none; }
      .srm-banner {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 18px;
        flex-wrap: wrap;
        background: var(--dsw-alias-bg-layer-1);
        border: 1px solid var(--dsw-alias-border-l1);
        border-left: 3px solid var(--srm-tone);
        border-radius: 10px;
        padding: 16px 18px;
      }
      .srm-banner-label { font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
      .srm-banner-value { margin-top: 2px; font-size: 22px; font-weight: 650; line-height: 1.3; color: var(--srm-tone); }
      .srm-banner-hint { margin-top: 6px; max-width: 560px; font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
      .srm-headroom { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 10px; margin-top: 8px; font-size: 11px; color: var(--dsw-alias-label-secondary); }
      .srm-headroom-title { font-weight: 500; }
      .srm-headroom-item { font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-primary); }
      .srm-banner-reasons { min-width: 280px; flex: 1; max-width: 620px; }
      .srm-reasons-title { font-size: 11.5px; color: var(--dsw-alias-label-secondary); margin-bottom: 7px; }
      .srm-chips { display: flex; flex-wrap: wrap; gap: 6px; }
      .srm-chip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        border: 1px solid var(--dsw-alias-border-l1);
        background: var(--dsw-alias-bg-layer-2);
        border-radius: 999px;
        padding: 3px 9px;
        font-size: 11.5px;
      }
      .srm-chip-level { color: var(--srm-tone); font-weight: 600; }
      .srm-none { font-size: 12px; color: var(--dsw-alias-state-success-primary); }
      .srm-grid-4 { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
      .srm-grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 12px; }
      .srm-card {
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 9px;
        background: var(--dsw-alias-bg-layer-1);
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 10px;
        padding: 15px 16px;
      }
      .srm-card-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
      .srm-card-title { margin: 0; font-size: 12.5px; line-height: 1.4; font-weight: 600; color: var(--dsw-alias-label-primary); }
      .srm-card-extra { font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
      .srm-card-footer { margin-top: auto; padding-top: 4px; font-size: 11px; color: var(--dsw-alias-label-secondary); }
      .srm-metric-top { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
      .srm-metric-value { font-size: 28px; line-height: 1.1; font-weight: 650; font-variant-numeric: tabular-nums; letter-spacing: -0.02em; }
      .srm-metric-sub { font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
      .srm-breakdown { font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
      .srm-kv { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
      .srm-kv b { color: var(--dsw-alias-label-primary); font-weight: 500; font-variant-numeric: tabular-nums; }
      .srm-bar { width: 100%; height: 6px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2); overflow: hidden; }
      .srm-bar-fill { height: 100%; border-radius: inherit; background: var(--srm-tone, var(--dsw-alias-brand-primary)); transition: width 240ms ease; }
      .srm-spark { width: 100%; height: 30px; color: var(--srm-tone, var(--dsw-alias-brand-primary)); }
      .srm-spark svg { display: block; width: 100%; height: 100%; overflow: visible; }
      .srm-spark-area { fill: currentColor; opacity: 0.10; }
      .srm-spark-line { fill: none; stroke: currentColor; stroke-width: 1.5; vector-effect: non-scaling-stroke; }
      .srm-spark-empty { display: flex; align-items: center; color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .srm-subblock { margin-top: 3px; padding-top: 8px; border-top: 1px solid var(--dsw-alias-border-l1); display: flex; flex-direction: column; gap: 5px; }
      .srm-subhead { display: flex; align-items: baseline; justify-content: space-between; font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
      .srm-subhead b { color: var(--dsw-alias-label-primary); font-weight: 500; }
      .srm-cores { display: grid; grid-template-columns: repeat(auto-fill, minmax(104px, 1fr)); gap: 8px 12px; }
      .srm-core { min-width: 0; font-size: 11px; color: var(--dsw-alias-label-secondary); }
      .srm-core-head { display: flex; align-items: baseline; justify-content: space-between; gap: 6px; margin-bottom: 3px; }
      .srm-core-value { color: var(--dsw-alias-label-primary); font-variant-numeric: tabular-nums; }
      .srm-table-wrap { width: 100%; overflow-x: auto; }
      .srm-table { width: 100%; border-collapse: collapse; font-size: 12px; line-height: 1.5; }
      .srm-table th {
        text-align: left;
        font-weight: 500;
        color: var(--dsw-alias-label-secondary);
        padding: 6px 10px;
        border-bottom: 1px solid var(--dsw-alias-border-l1);
        white-space: nowrap;
      }
      .srm-table td {
        padding: 7px 10px;
        border-bottom: 1px solid var(--dsw-alias-border-l1);
        white-space: nowrap;
      }
      .srm-table tr:last-child td { border-bottom: 0; }
      .srm-table tbody tr:hover td { background: var(--dsw-alias-bg-layer-2); }
      .srm-num { font-variant-numeric: tabular-nums; }
      .srm-inline-usage { display: flex; align-items: center; gap: 8px; min-width: 120px; }
      .srm-inline-usage .srm-bar { width: 72px; flex: none; }
      .srm-ip-cell { display: flex; align-items: center; gap: 5px; width: 220px; max-width: 220px; overflow: hidden; white-space: nowrap; font-size: 11px; line-height: 1.35; }
      .srm-ip-primary { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
      .srm-ip-count { flex: none; color: var(--dsw-alias-label-secondary); font-size: 10.5px; }
      .srm-empty { padding: 18px 4px; text-align: center; color: var(--dsw-alias-label-secondary); font-size: 12px; }
      .srm-load-row { display: flex; flex-wrap: wrap; gap: 6px 16px; font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
      .srm-load-row b { color: var(--dsw-alias-label-primary); font-weight: 500; font-variant-numeric: tabular-nums; }
      .srm-load-rates { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
      .srm-rate-item { background: var(--dsw-alias-bg-layer-2); border-radius: 6px; padding: 6px 8px; }
      .srm-rate-label { font-size: 10.5px; color: var(--dsw-alias-label-secondary); }
      .srm-rate-value { margin-top: 1px; font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; }
      .srm-loading { min-height: 260px; align-items: center; justify-content: center; color: var(--dsw-alias-label-secondary); font-size: 13px; }
      .srm-error-card { border-color: var(--dsw-alias-state-error-primary); }
      .srm-error-title { font-size: 14px; font-weight: 600; color: var(--dsw-alias-state-error-primary); }
      .srm-error-text { font-size: 12px; color: var(--dsw-alias-label-secondary); word-break: break-word; }
      .srm-inline-error {
        border: 1px solid var(--dsw-alias-state-error-primary);
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-state-error-primary);
        border-radius: 8px;
        padding: 8px 12px;
        font-size: 12px;
      }
      .srm-warning {
        border: 1px solid var(--dsw-alias-state-warn-primary);
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-state-warn-primary);
        border-radius: 8px;
        padding: 8px 12px;
        font-size: 12px;
      }
      .srm-error-hint {
        margin-top: 6px;
        font-size: 11.5px;
        color: var(--dsw-alias-label-secondary);
      }
      .srm-footer { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; font-size: 11px; color: var(--dsw-alias-label-secondary); }
      @media (max-width: 760px) {
        .srm-container { padding: 16px 14px 36px; }
        .srm-grid-4, .srm-grid-2 { grid-template-columns: 1fr; }
        .srm-load-rates { grid-template-columns: repeat(3, minmax(0, 1fr)); }
      }
    `

    function clamp(value, min, max) {
      return Math.min(max, Math.max(min, value))
    }

    function fmtNumber(value, digits = 2) {
      if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—'
      return Number(value).toLocaleString(undefined, { maximumFractionDigits: digits })
    }

    function fmtPct(value) {
      if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—'
      return `${Number(value).toFixed(1)}%`
    }

    function fmtBytes(value) {
      if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—'
      const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
      let number = Number(value)
      let unit = 0
      while (number >= 1024 && unit < units.length - 1) {
        number /= 1024
        unit += 1
      }
      const digits = unit === 0 ? 0 : number >= 100 ? 0 : number >= 10 ? 1 : 2
      return `${number.toFixed(digits)} ${units[unit]}`
    }

    function fmtRate(value) {
      return value === null || value === undefined ? '—' : `${fmtBytes(value)}/s`
    }

    function fmtTime(value) {
      if (!value) return '—'
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return '—'
      return date.toLocaleTimeString([], { hour12: false })
    }

    function fmtDuration(seconds) {
      const total = Number(seconds)
      if (!Number.isFinite(total) || total < 0) return '—'
      const days = Math.floor(total / 86400)
      const hours = Math.floor((total % 86400) / 3600)
      const minutes = Math.floor((total % 3600) / 60)
      if (days > 0) return `${days}d ${hours}h`
      if (hours > 0) return `${hours}h ${minutes}m`
      return `${minutes}m`
    }

    function statusText(t, level) {
      const key = TONE_BY_LEVEL[level] === undefined ? 'unknown' : level
      return t(`status.${key}`)
    }

    function levelForValue(value, component) {
      if (value === null || value === undefined || !Number.isFinite(Number(value)) || component === undefined) return 'unknown'
      if (Number(value) >= component.insufficient) return 'insufficient'
      if (Number(value) >= component.tight) return 'tight'
      return 'sufficient'
    }

    function StatusChip({ level, t }) {
      const tone = TONE_BY_LEVEL[level] ?? 'idle'
      return h('span', { className: `srm-status-chip srm-tone-${tone}`, role: 'status', 'aria-live': 'polite' },
        h('span', { className: 'srm-dot' }),
        statusText(t, level))
    }

    function Bar({ value, max = 100, tone = 'idle' }) {
      const width = value === null || value === undefined || !Number.isFinite(Number(value))
        ? 0
        : clamp(Number(value) / max * 100, 0, 100)
      return h('div', { className: `srm-bar srm-tone-${tone}`, 'aria-hidden': 'true' },
        h('div', { className: 'srm-bar-fill', style: { width: `${width}%` } }))
    }

    function Sparkline({ points, pick, max, tone = 'idle' }) {
      const values = (points ?? [])
        .map(point => pick(point))
        .filter(value => value !== null && value !== undefined && Number.isFinite(Number(value)))
        .map(Number)
      if (values.length < 2) {
        return h('div', { className: 'srm-spark srm-spark-empty', 'aria-hidden': 'true' }, '—')
      }
      const width = 240
      const height = 30
      const upper = max ?? Math.max(1, ...values)
      const step = width / (values.length - 1)
      const coordinates = values.map((value, index) => [
        index * step,
        height - clamp(value / upper, 0, 1) * height,
      ])
      const line = coordinates
        .map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`)
        .join(' ')
      const area = `${line} L${width},${height} L0,${height} Z`
      return h('div', { className: `srm-spark srm-tone-${tone}`, 'aria-hidden': 'true' },
        h('svg', { viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'none' },
          h('path', { d: area, className: 'srm-spark-area' }),
          h('path', { d: line, className: 'srm-spark-line' })))
    }

    function MetricCard({ title, level, footer, t, children }) {
      return h('section', { className: 'srm-card' },
        h('div', { className: 'srm-card-head' },
          h('h2', { className: 'srm-card-title' }, title),
          h(StatusChip, { level, t })),
        children,
        footer ? h('div', { className: 'srm-card-footer' }, footer) : null)
    }

    function SectionCard({ title, level, extra, footer, showStatus = true, t, children }) {
      return h('section', { className: 'srm-card' },
        h('div', { className: 'srm-card-head' },
          h('h2', { className: 'srm-card-title' }, title),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
            extra ? h('span', { className: 'srm-card-extra' }, extra) : null,
            showStatus ? h(StatusChip, { level, t }) : null)),
        children,
        footer ? h('div', { className: 'srm-card-footer' }, footer) : null)
    }

    function Table({ columns, rows, emptyText }) {
      return h('div', { className: 'srm-table-wrap' },
        h('table', { className: 'srm-table' },
          h('thead', null,
            h('tr', null, columns.map(column =>
              h('th', { key: column.key, scope: 'col' }, column.label)))),
          h('tbody', null,
            rows.length === 0
              ? h('tr', null, h('td', { colSpan: columns.length, className: 'srm-empty' }, emptyText))
              : rows.map((row, index) =>
                h('tr', { key: index }, columns.map(column =>
                  h('td', { key: column.key, className: column.numeric ? 'srm-num' : undefined },
                    column.render(row))))))))
    }

    function thresholdText(component, t) {
      if (component === undefined || component.tight === undefined) return ''
      return t('thresholdPercent', { tight: component.tight, insufficient: component.insufficient })
    }

    function reasonText(reason, t) {
      switch (reason.metric) {
        case 'cpu':
          return t('reason.cpu', { value: fmtPct(reason.value), maxCore: fmtPct(reason.maxCorePct) })
        case 'memory':
          return t('reason.memory', { value: fmtPct(reason.value) })
        case 'swap':
          return t('reason.swap', { value: fmtPct(reason.value) })
        case 'disk':
          return t('reason.disk', { subject: reason.subject ?? '—', value: fmtPct(reason.value) })
        case 'diskIo':
          return t('reason.diskIo', { subject: reason.subject ?? '—', value: fmtPct(reason.value) })
        case 'network':
          return (reason.errorRate ?? 0) >= 0.5
            ? t('reason.networkErrors', { subject: reason.subject ?? '—', value: fmtNumber(reason.errorRate, 2) })
            : t('reason.network', { subject: reason.subject ?? '—', value: fmtPct(reason.value) })
        case 'load':
          return t('reason.load', { value: fmtNumber(reason.value, 2), perCore: fmtNumber(reason.perCore, 2) })
        default:
          return t(`metric.${reason.metric}`)
      }
    }

    function StatusBanner({ judgment, t }) {
      const overall = judgment?.overall ?? 'unknown'
      const tone = TONE_BY_LEVEL[overall] ?? 'idle'
      const bottlenecks = judgment?.bottlenecks ?? []
      const headroom = judgment?.headroom ?? {}
      const headroomItems = []
      if (headroom.cpuPct !== null && headroom.cpuPct !== undefined) {
        headroomItems.push(t('headroom.cpu', { value: fmtPct(headroom.cpuPct) }))
      }
      if (headroom.memoryBytes !== null && headroom.memoryBytes !== undefined) {
        headroomItems.push(t('headroom.memory', { value: fmtBytes(headroom.memoryBytes) }))
      }
      if (headroom.swapBytes !== null && headroom.swapBytes !== undefined && headroom.swapBytes > 0) {
        headroomItems.push(t('headroom.swap', { value: fmtBytes(headroom.swapBytes) }))
      }
      if (headroom.diskBytes !== null && headroom.diskBytes !== undefined) {
        headroomItems.push(t('headroom.disk', { value: fmtBytes(headroom.diskBytes) }))
      }
      return h('section', { className: `srm-banner srm-tone-${tone}` },
        h('div', null,
          h('div', { className: 'srm-banner-label' }, t('overall')),
          h('div', { className: 'srm-banner-value' }, statusText(t, overall)),
          h('div', { className: 'srm-banner-hint' }, t('statusHint')),
          headroomItems.length === 0
            ? null
            : h('div', { className: 'srm-headroom' },
              h('span', { className: 'srm-headroom-title' }, t('headroom.title')),
              headroomItems.map((item, index) =>
                h('span', { key: index, className: 'srm-headroom-item' }, item)))),
        h('div', { className: 'srm-banner-reasons' },
          h('div', { className: 'srm-reasons-title' }, t('bottleneck')),
          h('div', { className: 'srm-chips' },
            bottlenecks.length === 0
              ? h('span', { className: 'srm-none' }, overall === 'unknown' ? t('samplePending') : t('noBottleneck'))
              : bottlenecks.map((reason, index) => {
                const chipTone = TONE_BY_LEVEL[reason.level] ?? 'idle'
                return h('span', { key: index, className: `srm-chip srm-tone-${chipTone}` },
                  h('span', { className: 'srm-chip-level' }, statusText(t, reason.level)),
                  h('span', null, reasonText(reason, t)))
              }))))
    }

    function CpuCard({ data, component, t }) {
      const cpu = data.cpu
      const tone = TONE_BY_LEVEL[component.level] ?? 'idle'
      return h(MetricCard, {
        title: t('metric.cpu'),
        level: component.level,
        footer: thresholdText(component, t),
        t,
      },
      h('div', { className: 'srm-metric-top' },
        h('span', { className: 'srm-metric-value' }, fmtPct(cpu?.overall?.usagePct)),
        h('span', { className: 'srm-metric-sub' },
          t('cpu.coreCount', { count: cpu?.cores?.length ?? data.host?.coreCount ?? '—' }))),
      h(Bar, { value: cpu?.overall?.usagePct, tone }),
      h(Sparkline, { points: data.history, pick: point => point.cpuPct, max: 100, tone }),
      h('div', { className: 'srm-breakdown' },
        cpu?.overall
          ? t('cpu.breakdown', {
            user: fmtPct(cpu.overall.userPct),
            system: fmtPct(cpu.overall.systemPct),
            iowait: fmtPct(cpu.overall.iowaitPct),
            steal: fmtPct(cpu.overall.stealPct),
          })
          : t('samplePending')),
      component.maxCorePct === null || component.maxCorePct === undefined
        ? null
        : h('div', { className: 'srm-breakdown' },
          t('cpu.maxCore', { value: fmtPct(component.maxCorePct) })))
    }

    function MemoryCard({ memory, component, swapComponent, history, t }) {
      const tone = TONE_BY_LEVEL[component.level] ?? 'idle'
      const swapEnabled = (memory?.swapTotalBytes ?? 0) > 0
      return h(MetricCard, {
        title: t('metric.memory'),
        level: component.level,
        footer: thresholdText(component, t),
        t,
      },
      h('div', { className: 'srm-metric-top' },
        h('span', { className: 'srm-metric-value' }, fmtPct(memory?.usedPct))),
      h(Bar, { value: memory?.usedPct, tone }),
      h(Sparkline, { points: history, pick: point => point.memoryPct, max: 100, tone }),
      h('div', { className: 'srm-kv' },
        h('span', null, t('memory.used', { used: fmtBytes(memory?.usedBytes), total: fmtBytes(memory?.totalBytes) }))),
      h('div', { className: 'srm-kv' },
        h('span', null, t('memory.available', { available: fmtBytes(memory?.availableBytes) })),
        h('b', null, t('memory.cached', { cached: fmtBytes(memory?.cachedBytes) }))),
      h('div', { className: 'srm-subblock' },
        h('div', { className: 'srm-subhead' },
          h('span', null, t('memory.swap')),
          h('b', null, memory === null || memory === undefined
            ? t('samplePending')
            : swapEnabled ? fmtPct(memory?.swapUsedPct) : t('memory.swapDisabled'))),
        swapEnabled
          ? h(Bar, { value: memory?.swapUsedPct, tone: toneForSwap(memory?.swapUsedPct, swapComponent ?? component) })
          : null,
        swapEnabled
          ? h('div', { className: 'srm-kv' },
            h('span', null, t('memory.swapUsed', {
              used: fmtBytes(memory?.swapUsedBytes),
              total: fmtBytes(memory?.swapTotalBytes),
            })))
          : null))
    }

    function toneForSwap(value, component) {
      return TONE_BY_LEVEL[levelForValue(value, component)] ?? 'idle'
    }

    function DiskCard({ component, history, t }) {
      const tone = TONE_BY_LEVEL[component.level] ?? 'idle'
      return h(MetricCard, {
        title: t('metric.disk'),
        level: component.level,
        footer: thresholdText(component, t),
        t,
      },
      h('div', { className: 'srm-metric-top' },
        h('span', { className: 'srm-metric-value' }, fmtPct(component.value))),
      h('div', { className: 'srm-metric-sub' },
        t('disk.worst', { mount: component.subject ?? '—' })),
      h(Bar, { value: component.value, tone }),
      h(Sparkline, { points: history, pick: point => point.diskPct, max: 100, tone }),
      h('div', { className: 'srm-kv' },
        h('span', null, t('disk.used', {
          used: fmtBytes(component.usedBytes),
          total: fmtBytes(component.totalBytes),
        }))))
    }

    function LoadCard({ load, component, history, t }) {
      const tone = TONE_BY_LEVEL[component.level] ?? 'idle'
      const barValue = component.perCore === null || component.perCore === undefined
        ? null
        : component.perCore / 1.5 * 100
      return h(MetricCard, {
        title: t('load.title'),
        level: component.level,
        footer: component.tight === undefined ? '' : t('load.threshold', {
          tight: component.tight,
          insufficient: component.insufficient,
        }),
        t,
      },
      h('div', { className: 'srm-metric-top' },
        h('span', { className: 'srm-metric-value' }, fmtNumber(load?.one, 2)),
        h('span', { className: 'srm-metric-sub' }, t('load.perCore', { value: fmtNumber(component.perCore, 2) }))),
      h(Bar, { value: barValue, tone }),
      h(Sparkline, { points: history, pick: point => point.loadPerCore, max: 1.5, tone }),
      h('div', { className: 'srm-load-rates' },
        h('div', { className: 'srm-rate-item' },
          h('div', { className: 'srm-rate-label' }, t('load.one')),
          h('div', { className: 'srm-rate-value' }, fmtNumber(load?.one, 2))),
        h('div', { className: 'srm-rate-item' },
          h('div', { className: 'srm-rate-label' }, t('load.five')),
          h('div', { className: 'srm-rate-value' }, fmtNumber(load?.five, 2))),
        h('div', { className: 'srm-rate-item' },
          h('div', { className: 'srm-rate-label' }, t('load.fifteen')),
          h('div', { className: 'srm-rate-value' }, fmtNumber(load?.fifteen, 2)))),
      h('div', { className: 'srm-kv' },
        h('span', null, t('load.running', {
          running: load?.running ?? '—',
          total: load?.total ?? '—',
        }))))
    }

    function CoresCard({ data, component, t }) {
      const cores = data.cpu?.cores ?? []
      return h(SectionCard, {
        title: t('cpu.cores'),
        level: component.level,
        extra: t('cpu.coreCount', { count: cores.length }),
        footer: thresholdText(component, t),
        t,
      },
      cores.length === 0
        ? h('div', { className: 'srm-empty' }, t('samplePending'))
        : h('div', { className: 'srm-cores' }, cores.map(core => {
          const coreLevel = levelForValue(core.usagePct, component)
          const tone = TONE_BY_LEVEL[coreLevel] ?? 'idle'
          return h('div', { key: core.index, className: `srm-core srm-tone-${tone}` },
            h('div', { className: 'srm-core-head' },
              h('span', null, t('cpu.coreLabel', { index: core.index })),
              h('span', { className: 'srm-core-value' }, fmtPct(core.usagePct))),
            h(Bar, { value: core.usagePct, tone }))
        })))
    }

    function DiskCapacityCard({ data, component, t }) {
      const filesystems = data.disk?.filesystems ?? []
      return h(SectionCard, {
        title: t('metric.disk'),
        level: component.level,
        footer: thresholdText(component, t),
        t,
      },
      h(Table, {
        columns: [
          { key: 'mount', label: t('disk.columns.mount'), render: row => row.mount },
          { key: 'device', label: t('disk.columns.device'), render: row => row.device },
          { key: 'fs', label: t('disk.columns.fs'), render: row => row.fsType },
          {
            key: 'scope',
            label: t('disk.columns.scope'),
            render: row => row.shared ? t('disk.shared') : t('disk.local'),
          },
          {
            key: 'used',
            label: t('disk.columns.used'),
            numeric: true,
            render: row => t('disk.used', { used: fmtBytes(row.usedBytes), total: fmtBytes(row.totalBytes) }),
          },
          {
            key: 'inode',
            label: t('disk.columns.inode'),
            numeric: true,
            render: row => row.inodeUsedPct === null || row.inodeUsedPct === undefined ? '—' : fmtPct(row.inodeUsedPct),
          },
          {
            key: 'usage',
            label: t('disk.columns.usage'),
            render: row => {
              const rowLevel = levelForValue(row.usedPct, component)
              return h('div', { className: 'srm-inline-usage' },
                h(Bar, { value: row.usedPct, tone: TONE_BY_LEVEL[rowLevel] ?? 'idle' }),
                h('span', { className: 'srm-num' }, fmtPct(row.usedPct)))
            },
          },
        ],
        rows: filesystems,
        emptyText: t('empty'),
      }))
    }

    function DiskIoCard({ data, component, t }) {
      const devices = data.disk?.io ?? []
      return h(SectionCard, {
        title: t('diskio.title'),
        level: component.level,
        footer: thresholdText(component, t),
        t,
      },
      h(Sparkline, {
        points: data.history,
        pick: point => point.diskIoPct,
        max: 100,
        tone: TONE_BY_LEVEL[component.level] ?? 'idle',
      }),
      h(Table, {
        columns: [
          { key: 'device', label: t('diskio.columns.device'), render: row => row.device },
          { key: 'read', label: t('diskio.columns.read'), numeric: true, render: row => fmtRate(row.readBytesPerSec) },
          { key: 'write', label: t('diskio.columns.write'), numeric: true, render: row => fmtRate(row.writeBytesPerSec) },
          {
            key: 'iops',
            label: t('diskio.columns.iops'),
            numeric: true,
            render: row => `${fmtNumber(row.readIops, 0)} / ${fmtNumber(row.writeIops, 0)}`,
          },
          {
            key: 'busy',
            label: t('diskio.columns.busy'),
            render: row => {
              const rowLevel = levelForValue(row.busyPct, component)
              return h('div', { className: 'srm-inline-usage' },
                h(Bar, { value: row.busyPct, tone: TONE_BY_LEVEL[rowLevel] ?? 'idle' }),
                h('span', { className: 'srm-num' }, fmtPct(row.busyPct)))
            },
          },
        ],
        rows: devices,
        emptyText: t('empty'),
      }))
    }

    function NetworkCard({ data, component, t }) {
      const interfaces = data.network ?? []
      const summary = data.networkSummary ?? {}
      const summaryParts = []
      if (summary.defaultGateway) {
        summaryParts.push(t('network.gateway', {
          value: summary.defaultInterface
            ? `${summary.defaultGateway} (${summary.defaultInterface})`
            : summary.defaultGateway,
        }))
      }
      if (Array.isArray(summary.dns) && summary.dns.length > 0) {
        summaryParts.push(t('network.dns', { value: summary.dns.join(', ') }))
      }
      const physical = interfaces.filter(row => !row.virtual)
      const todayRx = physical.reduce((sum, row) => sum + (Number(row.rxBytesToday) || 0), 0)
      const todayTx = physical.reduce((sum, row) => sum + (Number(row.txBytesToday) || 0), 0)
      if (physical.length > 0) {
        summaryParts.push(t('network.todayTotal', {
          rx: fmtBytes(todayRx),
          tx: fmtBytes(todayTx),
        }))
      }
      return h(SectionCard, {
        title: t('network.title'),
        level: component.level,
        extra: summaryParts.join(' · '),
        footer: component.tight === undefined
          ? ''
          : t('network.threshold', { tight: component.tight, insufficient: component.insufficient }),
        t,
      },
      h(Sparkline, {
        points: data.history,
        pick: point => (point.rxBytesPerSec ?? 0) + (point.txBytesPerSec ?? 0),
        tone: TONE_BY_LEVEL[component.level] ?? 'idle',
      }),
      h(Table, {
        columns: [
          { key: 'interface', label: t('network.columns.interface'), render: row => row.interface },
          { key: 'state', label: t('network.columns.state'), render: row => row.up ? t('network.up') : t('network.down') },
          {
            key: 'ip',
            label: t('network.columns.ip'),
            render: row => {
              const addresses = [...(row.ipv4 ?? []), ...(row.ipv6 ?? [])]
              if (addresses.length === 0) return t('network.noIp')
              const primary = addresses[0]
              return h('div', {
                className: 'srm-ip-cell',
                title: addresses.join('\n'),
                'aria-label': addresses.join(', '),
              },
              h('span', { className: 'srm-ip-primary' }, primary),
              addresses.length > 1
                ? h('span', { className: 'srm-ip-count' }, `+${addresses.length - 1}`)
                : null)
            },
          },
          { key: 'mac', label: t('network.columns.mac'), render: row => row.mac ?? '—' },
          { key: 'rx', label: t('network.columns.rx'), numeric: true, render: row => fmtRate(row.rxBytesPerSec) },
          { key: 'tx', label: t('network.columns.tx'), numeric: true, render: row => fmtRate(row.txBytesPerSec) },
          {
            key: 'today',
            label: t('network.columns.today'),
            numeric: true,
            render: row => `↓ ${fmtBytes(row.rxBytesToday)} · ↑ ${fmtBytes(row.txBytesToday)}`,
          },
          {
            key: 'link',
            label: t('network.columns.link'),
            numeric: true,
            render: row => {
              const parts = []
              if (row.speedMbps !== null && row.speedMbps !== undefined) parts.push(`${fmtNumber(row.speedMbps, 0)} Mbps`)
              if (row.mtu !== null && row.mtu !== undefined) parts.push(`MTU ${row.mtu}`)
              if (row.utilizationPct !== null && row.utilizationPct !== undefined) parts.push(fmtPct(row.utilizationPct))
              return parts.length > 0 ? parts.join(' · ') : '—'
            },
          },
          {
            key: 'errors',
            label: t('network.columns.errors'),
            numeric: true,
            render: row => `${fmtNumber(row.errorsPerSec, 2)} / ${fmtNumber(row.dropsPerSec, 2)}`,
          },
        ],
        rows: interfaces,
        emptyText: t('empty'),
      }))
    }

    function ProcessesCard({ data, t }) {
      const processes = data.processes?.top ?? []
      return h(SectionCard, {
        title: t('process.title'),
        extra: data.processes?.total === null || data.processes?.total === undefined
          ? t('process.countUnknown')
          : t('process.count', { count: data.processes.total }),
        showStatus: false,
        t,
        footer: '',
      },
      h(Table, {
        columns: [
          { key: 'pid', label: t('process.columns.pid'), numeric: true, render: row => row.pid },
          { key: 'name', label: t('process.columns.name'), render: row => row.name },
          { key: 'cpu', label: t('process.columns.cpu'), numeric: true, render: row => fmtPct(row.cpuPct) },
          { key: 'mem', label: t('process.columns.mem'), numeric: true, render: row => fmtPct(row.memPct) },
          { key: 'rss', label: t('process.columns.rss'), numeric: true, render: row => fmtBytes(row.rssBytes) },
        ],
        rows: processes,
        emptyText: t('samplePending'),
      }))
    }

    function Dashboard({ data, t }) {
      const judgment = data.judgment ?? { overall: 'unknown', components: {}, bottlenecks: [] }
      const components = judgment.components ?? {}
      const cpuComponent = components.cpu ?? { level: 'unknown' }
      const memoryComponent = components.memory ?? { level: 'unknown' }
      const swapComponent = components.swap ?? memoryComponent
      const diskComponent = components.disk ?? { level: 'unknown' }
      const diskIoComponent = components.diskIo ?? { level: 'unknown' }
      const networkComponent = components.network ?? { level: 'unknown' }
      const loadComponent = components.load ?? { level: 'unknown' }
      return h(React.Fragment, null,
        h(StatusBanner, { judgment, t }),
        h('div', { className: 'srm-grid-4' },
          h(CpuCard, { data, component: cpuComponent, t }),
          h(MemoryCard, {
            memory: data.memory,
            component: memoryComponent,
            swapComponent,
            history: data.history,
            t,
          }),
          h(DiskCard, { component: diskComponent, history: data.history, t }),
          h(LoadCard, { load: data.load, component: loadComponent, history: data.history, t })),
        h(CoresCard, { data, component: cpuComponent, t }),
        h('div', { className: 'srm-grid-2' },
          h(DiskCapacityCard, { data, component: diskComponent, t }),
          h(DiskIoCard, { data, component: diskIoComponent, t })),
        h(NetworkCard, { data, component: networkComponent, t }),
        h(ProcessesCard, { data, t }),
        h('div', { className: 'srm-footer' },
          h('span', null, t('footer.source')),
          h('span', null, data.host ? `${data.host.hostname} · ${data.host.platform} ${data.host.release}` : '')))
    }

    function ErrorCard({ message, t, onRetry }) {
      return h('section', { className: 'srm-card srm-error-card' },
        h('div', { className: 'srm-error-title' }, t('errorTitle')),
        h('div', { className: 'srm-error-text', role: 'alert' }, message || t('errorHint')),
        message ? h('div', { className: 'srm-error-hint' }, t('errorHint')) : null,
        h('div', null, h('button', { className: 'srm-btn', type: 'button', onClick: onRetry }, t('retry'))))
    }

    function Header({
      data,
      t,
      refreshing,
      refreshMs,
      onRefreshMsChange,
      paused,
      onTogglePause,
      onRefresh,
      onExport,
      onClose,
    }) {
      const host = data?.host
      const hostText = host ? `${host.hostname} · ${host.platform} ${host.release} · ${fmtDuration(host.uptimeSec)}` : ''
      const ageSeconds = data?.collectedAt
        ? Math.max(0, Math.round((Date.now() - Date.parse(data.collectedAt)) / 1000))
        : null
      const staleText = ageSeconds !== null && ageSeconds > Math.max(10, refreshMs / 1000 * 3)
        ? ` · ${t('staleData', { seconds: ageSeconds })}`
        : ''
      return h('header', { className: 'srm-header' },
        h('div', null,
          h('div', { className: 'srm-title-row' },
            h('h1', { className: 'srm-title' }, t('title')),
            h(StatusChip, { level: data?.judgment?.overall ?? 'unknown', t })),
          h('div', { className: 'srm-subtitle' },
            `${paused ? t('paused') : t('subtitle', { seconds: Math.round(refreshMs / 1000) })}${hostText ? ` · ${hostText}` : ''}${staleText}`)),
        h('div', { className: 'srm-actions' },
          h('span', { className: 'srm-updated' },
            data?.collectedAt ? t('updatedAt', { time: fmtTime(data.collectedAt) }) : ''),
          h('select', {
            className: 'srm-select',
            value: String(refreshMs),
            title: t('refreshInterval'),
            'aria-label': t('refreshInterval'),
            onChange: event => onRefreshMsChange(Number(event.target.value)),
          }, REFRESH_OPTIONS.map(option =>
            h('option', { key: option, value: String(option) }, `${Math.round(option / 1000)}s`))),
          h('button', { className: 'srm-btn', type: 'button', onClick: onTogglePause },
            paused ? t('resume') : t('pause')),
          h('button', { className: 'srm-btn', type: 'button', onClick: onRefresh, disabled: refreshing },
            refreshing ? t('refreshing') : t('refresh')),
          h('button', { className: 'srm-btn', type: 'button', onClick: onExport, disabled: !data }, t('export')),
          h('button', { className: 'srm-btn', type: 'button', onClick: onClose }, t('back'))))
    }

    function ServerMonitorPage(props) {
      const t = props.t ?? boundT
      const onClose = props.onClose
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      const [refreshing, setRefreshing] = useState(false)
      const [refreshMs, setRefreshMs] = useState(() => {
        try {
          const stored = Number(localStorage.getItem('srm.refreshMs'))
          return REFRESH_OPTIONS.includes(stored) ? stored : REFRESH_MS
        } catch {
          return REFRESH_MS
        }
      })
      const [paused, setPaused] = useState(false)
      const inFlight = useRef(false)
      const alive = useRef(true)

      useEffect(() => {
        alive.current = true
        return () => { alive.current = false }
      }, [])

      const load = useCallback(async (manual = false) => {
        if (inFlight.current) return
        inFlight.current = true
        if (manual && alive.current) setRefreshing(true)
        const controller = new AbortController()
        const timeoutId = setTimeout(() => controller.abort(), 8000)
        try {
          const response = await fetch(ENDPOINT, {
            cache: 'no-store',
            credentials: 'same-origin',
            signal: controller.signal,
          })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          const body = await response.json()
          if (!body || typeof body !== 'object') throw new Error('invalid metrics response')
          if (alive.current) {
            setData(body)
            setError(null)
          }
        } catch (caught) {
          const message = caught?.name === 'AbortError' ? 'request timeout' : caught instanceof Error ? caught.message : String(caught)
          if (alive.current) setError(message)
        } finally {
          clearTimeout(timeoutId)
          inFlight.current = false
          if (manual && alive.current) setRefreshing(false)
        }
      }, [])

      useEffect(() => {
        let stopped = false
        const tick = () => {
          if (!stopped && !paused && document.visibilityState !== 'hidden') void load()
        }
        void tick()
        const timer = setInterval(tick, refreshMs)
        const onVisibility = () => {
          if (!paused && document.visibilityState === 'visible') void load()
        }
        document.addEventListener('visibilitychange', onVisibility)
        return () => {
          stopped = true
          clearInterval(timer)
          document.removeEventListener('visibilitychange', onVisibility)
        }
      }, [load, paused, refreshMs])

      const retry = useCallback(() => { void load(true) }, [load])
      const changeRefreshMs = useCallback(value => {
        setRefreshMs(value)
        try {
          localStorage.setItem('srm.refreshMs', String(value))
        } catch {
          // Preference persistence is optional.
        }
      }, [])
      const exportSnapshot = useCallback(() => {
        if (!data) return
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
        const url = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = `server-resources-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
        document.body.appendChild(anchor)
        anchor.click()
        anchor.remove()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }, [data])

      let content
      if (data === null) {
        content = error
          ? h(ErrorCard, { message: error, t, onRetry: retry })
          : h('div', { className: 'srm-card srm-loading', role: 'status' }, t('loading'))
      } else if (data.available === false) {
        content = h(ErrorCard, { message: data.error, t, onRetry: retry })
      } else {
        content = h(Dashboard, { data, t })
      }

      return h('div', { className: 'srm-root' },
        h('style', null, CSS),
        h('div', { className: 'srm-container' },
          h(Header, {
            data,
            t,
            refreshing,
            refreshMs,
            onRefreshMsChange: changeRefreshMs,
            paused,
            onTogglePause: () => setPaused(value => !value),
            onRefresh: retry,
            onExport: exportSnapshot,
            onClose: () => onClose?.(),
          }),
          Array.isArray(data?.warnings) && data.warnings.length > 0
            ? h('div', { className: 'srm-warning', role: 'status' },
              t('partialWarning', { message: data.warnings.join('；') }))
            : null,
          error && data !== null && data.available !== false
            ? h('div', { className: 'srm-inline-error' }, t('refreshError', { message: error }))
            : null,
          content))
    }

    function ServerMonitorIcon({ size = 16 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 36 36',
        fill: 'none',
        'aria-hidden': true,
        style: { display: 'block' },
      },
      h('rect', {
        x: 4.5,
        y: 7,
        width: 27,
        height: 18.5,
        rx: 2.5,
        stroke: 'currentColor',
        strokeWidth: 2,
      }),
      h('path', { d: 'M4.5 12.5H31.5', stroke: 'currentColor', strokeWidth: 1.5 }),
      h('path', {
        d: 'M8.5 19.5h4.2l2.1-4.2 3.2 7.2 2.5-3h6.8',
        stroke: 'currentColor',
        strokeWidth: 2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }),
      h('path', { d: 'M13.5 28.5h9', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' }))
    }

    return {
      inject: ['slots', 'locale', 'layout'],
      apply(ctx) {
        if (typeof ctx.locale?.register === 'function') {
          ctx.effect(() => ctx.locale.register(NS, DICTIONARIES), 'server-monitor: dictionaries')
        }
        const t = typeof ctx.locale?.bind === 'function' ? ctx.locale.bind(NS) : key => key
        boundT = t

        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
          inject: () => ({ onClose: () => ctx.layout?.selectPanel?.(null) }),
        }, ServerMonitorPage))

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 20,
          locale: NS,
          label: () => t('panel'),
        }, ServerMonitorIcon))

        ctx.effect(() => () => {
          try {
            if (ctx.layout?.panelInfo?.getSnapshot?.().activePanelId === PANEL_ID) {
              ctx.layout.selectPanel(null)
            }
          } catch {
            // The layout may already have withdrawn this panel during teardown.
          }
        }, 'server-monitor: leave the owned panel on unload')
      },
    }
  },
})
