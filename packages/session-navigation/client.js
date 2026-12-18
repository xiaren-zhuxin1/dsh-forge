/**
 * Client half of the session-navigation bundle.
 *
 * Two independent pieces share one small presentation store:
 *   - a recent-session palette in the conversation header / frame overlay;
 *   - a renderless probe in the sidebar foot that implements hover-to-peek
 *     only while the sidebar is collapsed.
 *
 * The file is intentionally plain JavaScript and uses the browser module
 * table's React instance. It does not import a Harness Client package.
 */
window.__ModuleLoader__.load({
  id: '@forge/session-navigation',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const h = React.createElement

    const NS = 'sessionNavigation'
    const STORAGE_KEY = 'dsh.sessionNavigation.lastVisited.v1'
    const MAX_VISITED = 100
    const DEFAULT_LIMIT = 12
    const SEARCH_LIMIT = 20
    const HOVER_OPEN_DELAY = 120
    const HOVER_CLOSE_DELAY = 180
    const HOVER_LIMIT = 8
    const HISTORY_KEY = 'dsh.sessionNavigation.history.v1'
    const HISTORY_LIMIT = 50
    /** 页面重新打开/刷新后，是否把侧边栏收起为默认状态。 */
    const COLLAPSE_SIDEBAR_ON_START = true

    const zh = {
      'button.label': '切换近期会话',
      'shortcut.label': '切换近期会话',
      'dialog.title': '切换近期会话',
      'search.placeholder': '搜索标题、工作区或会话 ID',
      'section.pinned': '置顶',
      'section.recent': '最近',
      'section.results': '搜索结果',
      'badge.current': '当前',
      'status.running': '运行中',
      'status.pending': '待处理',
      'status.unread': '未读',
      'status.failed': '出错',
      'time.justNow': '刚刚',
      'time.minutes': '{n} 分钟前',
      'time.hours': '{n} 小时前',
      'time.days': '{n} 天前',
      'workspace.ungrouped': '未分组',
      'session.new': '新会话',
      'session.currentDraft': '当前草稿',
      'empty.noSessions': '还没有其他会话',
      'empty.noMatches': '没有匹配的会话',
      'footer.navigate': '选择',
      'footer.open': '打开',
      'footer.close': '关闭',
      'footer.more': '还有 {n} 个会话，输入关键词搜索',
      'menu.openAll': '打开搜索面板',
      'history.back': '后退',
      'history.forward': '前进',
    }

    const en = {
      'button.label': 'Switch recent session',
      'shortcut.label': 'Switch recent session',
      'dialog.title': 'Switch recent session',
      'search.placeholder': 'Search title, workspace, or session ID',
      'section.pinned': 'Pinned',
      'section.recent': 'Recent',
      'section.results': 'Results',
      'badge.current': 'Current',
      'status.running': 'Running',
      'status.pending': 'Needs attention',
      'status.unread': 'Unread',
      'status.failed': 'Failed',
      'time.justNow': 'just now',
      'time.minutes': '{n}m ago',
      'time.hours': '{n}h ago',
      'time.days': '{n}d ago',
      'workspace.ungrouped': 'Ungrouped',
      'session.new': 'New session',
      'session.currentDraft': 'Current draft',
      'empty.noSessions': 'No other sessions yet',
      'empty.noMatches': 'No matching sessions',
      'footer.navigate': 'Select',
      'footer.open': 'Open',
      'footer.close': 'Close',
      'footer.more': '{n} more sessions — type to search',
      'menu.openAll': 'Open search palette',
      'history.back': 'Back',
      'history.forward': 'Forward',
    }

    const CSS = `
      .dsh-sn-icon-button {
        position: relative;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 30px;
        height: 30px;
        padding: 0;
        border: 0;
        border-radius: 8px;
        background: transparent;
        color: var(--dsw-alias-label-secondary);
        cursor: pointer;
        transition: background-color .12s ease, color .12s ease;
      }
      .dsh-sn-icon-button:hover,
      .dsh-sn-icon-button:focus-visible {
        background: color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent);
        color: var(--dsw-alias-label-primary);
      }
      .dsh-sn-icon-button:focus-visible {
        outline: 2px solid var(--dsw-alias-brand-primary);
        outline-offset: 1px;
      }
      .dsh-sn-icon-button:disabled {
        opacity: .32;
        cursor: default;
      }
      .dsh-sn-icon-button:disabled:hover {
        background: transparent;
        color: var(--dsw-alias-label-secondary);
      }
      .dsh-sn-history-nav {
        display: inline-flex;
        align-items: center;
        gap: 0;
        padding: 2px;
        border-radius: 9px;
        background: color-mix(in srgb, var(--dsw-alias-label-primary) 4%, transparent);
      }
      .dsh-sn-history-nav .dsh-sn-icon-button {
        width: 26px;
        height: 26px;
        border-radius: 7px;
      }
      .dsh-sn-history-nav .dsh-sn-icon-button:first-child {
        margin-right: 1px;
      }
      .dsh-sn-history-nav .dsh-sn-icon-button:not(:disabled):hover {
        background: var(--dsw-alias-bg-overlay);
        color: var(--dsw-alias-label-primary);
        box-shadow: 0 1px 3px color-mix(in srgb, var(--dsw-alias-label-primary) 14%, transparent);
      }
      .dsh-sn-tooltip {
        position: absolute;
        top: calc(100% + 7px);
        right: 0;
        z-index: 30;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        white-space: nowrap;
        padding: 6px 9px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 8px;
        background: var(--dsw-alias-bg-overlay);
        color: var(--dsw-alias-label-primary);
        font-size: 11px;
        line-height: 1;
        box-shadow: var(--dsw-elevation-panel);
        pointer-events: none;
      }
      .dsh-sn-tooltip-keys {
        color: var(--dsw-alias-label-secondary);
      }

      /* ── 遮罩：用官方 mask 令牌，不做模糊，避免深色下整屏发灰 ──────── */
      .dsh-sn-overlay {
        position: absolute;
        inset: 0;
        z-index: 1;
        display: flex;
        align-items: flex-start;
        justify-content: center;
        box-sizing: border-box;
        padding: max(8vh, 48px) 16px 24px;
        background: var(--dsw-alias-bg-mask-2);
        pointer-events: auto;
        animation: dsh-sn-fade .14s ease-out;
      }
      /* ── 面板：同官方 Modal 的层级与阴影，不再用重投影 ─────────────── */
      .dsh-sn-panel {
        display: flex;
        flex-direction: column;
        width: min(560px, 100%);
        max-height: min(68vh, 660px);
        overflow: hidden;
        border: 0;
        border-radius: var(--dsw-radius-panel);
        background: color-mix(in srgb, var(--dsw-alias-brand-primary) 3%, var(--dsw-alias-bg-layer-2));
        box-shadow: var(--dsw-elevation-prominent);
        animation: dsh-sn-pop .16s cubic-bezier(.2, .9, .3, 1);
      }

      /* ── 顶部搜索栏 ────────────────────────────────────────────── */
      .dsh-sn-head {
        display: flex;
        align-items: center;
        gap: 10px;
        flex: none;
        padding: 16px 20px 14px;
        border-bottom: 1px solid color-mix(in srgb, var(--dsw-alias-border-l1) 55%, transparent);
        color: var(--dsw-alias-label-secondary);
      }
      .dsh-sn-head > svg {
        flex: none;
        opacity: .7;
      }
      .dsh-sn-search {
        flex: 1;
        min-width: 0;
        border: 0;
        outline: 0;
        background: transparent;
        color: var(--dsw-alias-label-primary);
        caret-color: var(--dsw-alias-brand-primary);
        font: inherit;
        font-size: 14.5px;
        line-height: 22px;
      }
      .dsh-sn-search::placeholder {
        color: var(--dsw-alias-label-secondary);
        opacity: .8;
      }
      .dsh-sn-esc {
        flex: none;
        padding: 2px 7px;
        border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l1) 80%, transparent);
        border-radius: 7px;
        background: transparent;
        color: var(--dsw-alias-label-secondary);
        font-size: 10.5px;
        line-height: 16px;
        letter-spacing: .02em;
      }

      /* ── 列表 ──────────────────────────────────────────────────── */
      .dsh-sn-body {
        min-height: 0;
        overflow: auto;
        padding: 8px;
        scrollbar-width: thin;
        scrollbar-color: color-mix(in srgb, var(--dsw-alias-label-secondary) 26%, transparent) transparent;
      }
      .dsh-sn-body::-webkit-scrollbar {
        width: 10px;
      }
      .dsh-sn-body::-webkit-scrollbar-thumb {
        border: 3px solid transparent;
        border-radius: 999px;
        background-clip: padding-box;
        background-color: color-mix(in srgb, var(--dsw-alias-label-secondary) 26%, transparent);
      }
      .dsh-sn-body::-webkit-scrollbar-thumb:hover {
        background-color: color-mix(in srgb, var(--dsw-alias-label-secondary) 40%, transparent);
      }
      .dsh-sn-section-label {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 10px 10px 5px;
        color: var(--dsw-alias-label-secondary);
        font-size: 11px;
        font-weight: 600;
        line-height: 15px;
        letter-spacing: .02em;
        opacity: .9;
      }
      .dsh-sn-section-label::after {
        content: "";
        flex: 1;
        height: 1px;
        background: color-mix(in srgb, var(--dsw-alias-border-l1) 45%, transparent);
      }
      .dsh-sn-row {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        box-sizing: border-box;
        min-height: 46px;
        padding: 7px 10px;
        border-radius: 9px;
        color: var(--dsw-alias-label-primary);
        cursor: pointer;
        transition: background-color .1s ease, box-shadow .1s ease;
      }
      .dsh-sn-row + .dsh-sn-row {
        margin-top: 2px;
      }
      .dsh-sn-row.is-active {
        background: color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent);
        box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--dsw-alias-brand-primary) 22%, transparent);
      }
      .dsh-sn-row:active {
        background: color-mix(in srgb, var(--dsw-alias-brand-primary) 13%, transparent);
      }
      .dsh-sn-row-status {
        flex: none;
        width: 7px;
        height: 7px;
        margin-top: 6px;
        border-radius: 50%;
        background: var(--dsw-alias-state-idle-primary);
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-idle-primary) 14%, transparent);
      }
      .dsh-sn-row-status.is-running {
        background: var(--dsw-alias-state-success-primary);
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-success-primary) 16%, transparent);
      }
      .dsh-sn-row-status.is-pending {
        background: var(--dsw-alias-state-warn-primary);
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-warn-primary) 16%, transparent);
      }
      .dsh-sn-row-status.is-unread {
        background: var(--dsw-alias-brand-primary);
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, transparent);
      }
      .dsh-sn-row-status.is-failed {
        background: var(--dsw-alias-state-error-primary);
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-error-primary) 16%, transparent);
      }
      .dsh-sn-row-main {
        min-width: 0;
        flex: 1;
      }
      .dsh-sn-row-title {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        font-size: 13.5px;
        font-weight: 500;
        line-height: 19px;
      }
      .dsh-sn-row-title-text {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .dsh-sn-badge {
        flex: none;
        padding: 1px 6px;
        border-radius: 999px;
        background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent);
        color: var(--dsw-alias-brand-primary);
        font-size: 10px;
        font-weight: 500;
        line-height: 15px;
        letter-spacing: .02em;
      }
      .dsh-sn-row-meta {
        overflow: hidden;
        margin-top: 2px;
        color: var(--dsw-alias-label-secondary);
        font-size: 11.5px;
        line-height: 16px;
        letter-spacing: .01em;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .dsh-sn-pin {
        flex: none;
        margin-top: 4px;
        color: var(--dsw-alias-label-secondary);
        opacity: .75;
      }
      .dsh-sn-empty {
        padding: 42px 20px;
        color: var(--dsw-alias-label-secondary);
        font-size: 13px;
        line-height: 20px;
        text-align: center;
      }

      /* ── 悬浮下拉：鼠标停在按钮上直接选会话 ─────────────────────── */
      .dsh-sn-hover {
        position: relative;
        display: inline-flex;
      }
      .dsh-sn-menu {
        position: fixed;
        z-index: 80;
        display: flex;
        flex-direction: column;
        gap: 1px;
        padding: 5px;
        border-radius: 12px;
        background: var(--dsw-alias-bg-layer-2);
        box-shadow:
          var(--dsw-elevation-prominent),
          0 0 0 .5px color-mix(in srgb, var(--dsw-alias-border-l1) 70%, transparent);
        animation: dsh-sn-pop .12s cubic-bezier(.2, .9, .3, 1);
        overflow: auto;
        scrollbar-width: thin;
      }
      .dsh-sn-menu-row {
        display: flex;
        align-items: center;
        gap: 9px;
        width: 100%;
        box-sizing: border-box;
        min-height: 40px;
        padding: 6px 8px;
        border: 0;
        border-radius: 8px;
        background: transparent;
        color: var(--dsw-alias-label-primary);
        font: inherit;
        text-align: left;
        cursor: pointer;
        transition: background-color .08s ease;
      }
      .dsh-sn-menu-row:hover,
      .dsh-sn-menu-row:focus-visible {
        background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent);
        outline: none;
      }
      .dsh-sn-menu-row:active {
        background: color-mix(in srgb, var(--dsw-alias-brand-primary) 13%, transparent);
      }
      .dsh-sn-menu-row .dsh-sn-row-status {
        margin-top: 0;
      }
      .dsh-sn-menu-main {
        min-width: 0;
        flex: 1;
      }
      .dsh-sn-menu-title {
        overflow: hidden;
        color: var(--dsw-alias-label-primary);
        font-size: 13px;
        font-weight: 500;
        line-height: 18px;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .dsh-sn-menu-meta {
        overflow: hidden;
        margin-top: 1px;
        color: var(--dsw-alias-label-secondary);
        font-size: 11px;
        line-height: 15px;
        opacity: .85;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .dsh-sn-menu-foot {
        margin-top: 2px;
        padding: 6px 8px;
        border: 0;
        border-top: 1px solid color-mix(in srgb, var(--dsw-alias-border-l1) 55%, transparent);
        border-radius: 0 0 8px 8px;
        background: transparent;
        color: var(--dsw-alias-brand-primary);
        font: inherit;
        font-size: 11px;
        font-weight: 500;
        text-align: left;
        cursor: pointer;
      }
      .dsh-sn-menu-foot:hover {
        background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent);
        border-radius: 8px;
      }
      .dsh-sn-menu-empty {
        padding: 18px 12px;
        color: var(--dsw-alias-label-secondary);
        font-size: 12px;
        text-align: center;
      }

      /* ── 底部快捷键 ────────────────────────────────────────────── */
      .dsh-sn-foot {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex: none;
        padding: 10px 18px 12px;
        border-top: 1px solid color-mix(in srgb, var(--dsw-alias-border-l1) 55%, transparent);
        background: transparent;
        color: var(--dsw-alias-label-secondary);
        font-size: 11px;
      }
      .dsh-sn-foot-hints {
        display: flex;
        align-items: center;
        gap: 12px;
      }
      .dsh-sn-foot-hint {
        display: inline-flex;
        align-items: center;
        gap: 4px;
      }
      .dsh-sn-kbd {
        padding: 1px 5px;
        border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l1) 80%, transparent);
        border-radius: 5px;
        background: transparent;
        box-shadow: inset 0 -1px 0 color-mix(in srgb, var(--dsw-alias-border-l1) 60%, transparent);
        color: var(--dsw-alias-label-primary);
        font: inherit;
        font-size: 10px;
        line-height: 15px;
      }
      .dsh-sn-more {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      /* 深色主题：遮罩再轻一档、面板加一点品牌色，避免黑白硬碰 */
      body[data-ds-dark-theme] .dsh-sn-overlay {
        background: color-mix(in srgb, var(--dsw-alias-bg-mask-2) 65%, transparent);
      }
      body[data-ds-dark-theme] .dsh-sn-panel {
        background: color-mix(in srgb, var(--dsw-alias-brand-primary) 5%, var(--dsw-alias-bg-layer-2));
      }
      body[data-ds-dark-theme] .dsh-sn-menu {
        background: color-mix(in srgb, var(--dsw-alias-brand-primary) 4%, var(--dsw-alias-bg-layer-2));
      }

      @keyframes dsh-sn-fade {
        from { opacity: 0; }
        to { opacity: 1; }
      }
      @keyframes dsh-sn-pop {
        from { opacity: 0; transform: translateY(-4px) scale(.99); }
        to { opacity: 1; transform: none; }
      }

      @media (max-width: 520px) {
        .dsh-sn-overlay {
          padding: 8px 8px 16px;
        }
        .dsh-sn-panel {
          max-height: calc(100vh - 24px);
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .dsh-sn-overlay,
        .dsh-sn-panel {
          animation: none;
        }
        .dsh-sn-row,
        .dsh-sn-icon-button {
          transition: none;
        }
      }
    `

    function normalize(value) {
      return String(value ?? '')
        .toLocaleLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
    }

    function basename(path) {
      if (typeof path !== 'string' || path.length === 0) return ''
      return path.split(/[\\/]/).filter(Boolean).at(-1) ?? ''
    }

    function loadVisited() {
      const result = {}
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY)
        if (raw === null) return result
        const parsed = JSON.parse(raw)
        if (parsed === null || typeof parsed !== 'object') return result
        for (const [id, value] of Object.entries(parsed)) {
          if (typeof value === 'number' && Number.isFinite(value)) result[id] = value
        }
      } catch {
        // A blocked or malformed local store simply disables persistence.
      }
      return result
    }

    function saveVisited(map) {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map))
      } catch {
        // Keep the in-memory map when persistence is unavailable.
      }
    }

    const visited = loadVisited()

    function touchVisited(sessionId) {
      const now = Date.now()
      visited[sessionId] = now
      const newest = Object.entries(visited)
        .sort((left, right) => right[1] - left[1])
        .slice(0, MAX_VISITED)
      for (const id of Object.keys(visited)) delete visited[id]
      for (const [id, value] of newest) visited[id] = value
      saveVisited(visited)
      return now
    }

    function currentRowSessionId(list) {
      let row = Object.values(list.byId).find(item => (item.retainedBy?.mainView ?? 0) > 0)
      const seen = new Set()
      while (row !== undefined
        && (row.origin === 'subagent' || row.origin === 'side')
        && row.parentId !== undefined
        && !seen.has(row.id)) {
        seen.add(row.id)
        row = list.byId[row.parentId]
      }
      return row?.id
    }

    function buildWorkspaceIndex(snapshot) {
      const bySession = new Map()
      const byPath = new Map()
      for (const workspace of snapshot?.items ?? []) {
        byPath.set(workspace.path, workspace)
        for (const sessionId of workspace.sessionIds ?? []) bySession.set(sessionId, workspace)
      }
      return { bySession, byPath }
    }

    function workspaceLabel(row, index, t) {
      const workspace = index.bySession.get(row.id)
        ?? (row.cwd === undefined ? undefined : index.byPath.get(row.cwd))
      return workspace?.title || basename(row.cwd) || t('workspace.ungrouped')
    }

    function statusKind(row, statuses) {
      const status = statuses?.get?.(row.id)
      if (status?.pendingInteraction !== undefined) return 'pending'
      if (status?.completionFailed === true) return 'failed'
      if (status?.running === true || row.running === true) return 'running'
      if (status?.completionUnread === true) return 'unread'
      return undefined
    }

    function scoreRow(row, query, index, t) {
      const title = normalize(row.blank ? t('session.new') : row.displayTitle)
      const workspace = normalize(workspaceLabel(row, index, t))
      const id = normalize(row.id)
      let score = 0
      if (title.startsWith(query)) score += 100
      else if (title.includes(query)) score += 60
      if (workspace.startsWith(query)) score += 30
      else if (workspace.includes(query)) score += 15
      if (id.includes(query)) score += 10
      return score
    }

    function deriveRows({ list, workspaces, statuses, query, currentId, t }) {
      const workspaceSnapshot = workspaces ?? {
        items: [],
        archivedSessionIds: [],
        pinnedSessionIds: [],
      }
      const archived = new Set(workspaceSnapshot.archivedSessionIds ?? [])
      const pinnedOrder = workspaceSnapshot.pinnedSessionIds ?? []
      const pinnedSet = new Set(pinnedOrder)
      const index = buildWorkspaceIndex(workspaceSnapshot)
      const normalizedQuery = normalize(query)
      const allRows = []

      for (const id of list.ids ?? []) {
        const row = list.byId[id]
        if (row === undefined) continue
        if (row.origin === 'subagent' || row.origin === 'side') continue
        if (row.blank === true && row.id !== currentId) continue
        if (archived.has(row.id)) continue
        allRows.push({
          row,
          workspace: workspaceLabel(row, index, t),
          status: statusKind(row, statuses),
          visitedAt: visited[row.id] ?? 0,
          rank: Math.max(visited[row.id] ?? 0, row.updatedAt ?? 0),
        })
      }

      let rows = allRows
      if (normalizedQuery !== '') {
        rows = allRows
          .filter(item => scoreRow(item.row, normalizedQuery, index, t) > 0)
          .sort((left, right) => {
            const scoreDelta = scoreRow(right.row, normalizedQuery, index, t)
              - scoreRow(left.row, normalizedQuery, index, t)
            if (scoreDelta !== 0) return scoreDelta
            if (right.rank !== left.rank) return right.rank - left.rank
            return left.row.id < right.row.id ? -1 : 1
          })
      } else {
        rows = allRows.sort((left, right) => {
          const leftPinned = pinnedSet.has(left.row.id)
          const rightPinned = pinnedSet.has(right.row.id)
          if (leftPinned !== rightPinned) return leftPinned ? -1 : 1
          if (leftPinned) {
            return pinnedOrder.indexOf(left.row.id) - pinnedOrder.indexOf(right.row.id)
          }
          if (right.rank !== left.rank) return right.rank - left.rank
          return left.row.id < right.row.id ? -1 : 1
        })
      }

      const total = rows.length
      const limit = normalizedQuery === '' ? DEFAULT_LIMIT : SEARCH_LIMIT
      const visible = rows.slice(0, limit)
      return {
        rows: visible,
        total,
        pinnedSet,
        hasQuery: normalizedQuery !== '',
      }
    }

    function formatRelative(timestamp, now, t) {
      const diff = Math.max(0, now - timestamp)
      const minutes = Math.floor(diff / 60_000)
      if (minutes < 1) return t('time.justNow')
      if (minutes < 60) return t('time.minutes', { n: minutes })
      const hours = Math.floor(minutes / 60)
      if (hours < 24) return t('time.hours', { n: hours })
      const days = Math.floor(hours / 24)
      if (days < 7) return t('time.days', { n: days })
      try {
        return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(timestamp)
      } catch {
        return new Date(timestamp).toLocaleDateString()
      }
    }

    function HistoryIcon({ size = 16 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
      },
        h('path', {
          d: 'M13.35 5.05A5.8 5.8 0 1 1 14 8.7',
          stroke: 'currentColor',
          strokeWidth: 1.5,
          strokeLinecap: 'round',
        }),
        h('path', {
          d: 'M13.9 3.1v3.25h-3.25',
          stroke: 'currentColor',
          strokeWidth: 1.5,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M8 4.8v3.45l2.2 1.35',
          stroke: 'currentColor',
          strokeWidth: 1.5,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    function SearchIcon({ size = 16 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
      },
        h('circle', {
          cx: 7,
          cy: 7,
          r: 4.25,
          stroke: 'currentColor',
          strokeWidth: 1.5,
        }),
        h('path', {
          d: 'm10.2 10.2 3 3',
          stroke: 'currentColor',
          strokeWidth: 1.5,
          strokeLinecap: 'round',
        }),
      )
    }

    function PinIcon({ size = 13 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
      },
        h('path', {
          d: 'm5.1 2.9 7.9 7.9-2.2 2.2-1.7-1.7-3.1 3.1-.7-.7 3.1-3.1L6.4 8.5 4.2 10.7 2.9 9.4l1.9-1.9-1.9-1.9 2.2-2.2Z',
          stroke: 'currentColor',
          strokeWidth: 1.25,
          strokeLinejoin: 'round',
        }),
      )
    }

    function createPaletteStore() {
      let state = { open: false, query: '', activeId: null }
      const listeners = new Set()
      const emit = () => {
        for (const listener of listeners) listener()
      }
      const set = next => {
        state = next
        emit()
      }
      return {
        getSnapshot: () => state,
        subscribe: listener => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        open: () => set({ open: true, query: '', activeId: null }),
        close: () => {
          if (state.open) set({ ...state, open: false })
        },
        toggle: () => {
          if (state.open) set({ ...state, open: false })
          else set({ open: true, query: '', activeId: null })
        },
        setQuery: query => {
          if (state.query === query) return
          set({ ...state, query, activeId: null })
        },
        setActiveId: activeId => {
          if (state.activeId === activeId) return
          set({ ...state, activeId })
        },
      }
    }

    /**
     * 悬浮菜单的跨渲染状态机。
     *
     * 会话流式输出时，会话头部会高频重渲染，按钮组件可能被重建；如果开关状态、
     * 延时器留在组件内，就会「刚打开又被下一次重建取消」，表现为闪烁。
     * 所以把 open/位置/延时器放到插件级 controller 里，组件只负责订阅和转发指针事件。
     * 关闭判断用坐标 + elementFromPoint，不依赖某个具体 DOM 节点是否还是同一个。
     */
    function createHoverMenuController() {
      let snapshot = { open: false, top: 0, left: 0, width: 0, maxHeight: 0 }
      const listeners = new Set()
      let openTimer = null
      let closeTimer = null
      let pointer = null
      let tracking = false

      const emit = () => {
        for (const listener of listeners) listener()
      }
      const set = next => {
        snapshot = next
        emit()
      }

      const pointerInside = () => {
        if (pointer === null || typeof document.elementFromPoint !== 'function') return false
        const element = document.elementFromPoint(pointer.x, pointer.y)
        if (element === null) return false
        return element.closest('.dsh-sn-hover') !== null || element.closest('.dsh-sn-menu') !== null
      }

      const cancelClose = () => {
        if (closeTimer !== null) {
          window.clearTimeout(closeTimer)
          closeTimer = null
        }
      }

      const close = () => {
        if (openTimer !== null) {
          window.clearTimeout(openTimer)
          openTimer = null
        }
        cancelClose()
        if (tracking) {
          document.removeEventListener('pointermove', onPointerMove, true)
          tracking = false
        }
        pointer = null
        if (snapshot.open) set({ ...snapshot, open: false })
      }

      const scheduleClose = () => {
        cancelClose()
        closeTimer = window.setTimeout(() => {
          closeTimer = null
          if (pointerInside()) return
          close()
        }, HOVER_CLOSE_DELAY)
      }

      const onPointerMove = event => {
        pointer = { x: event.clientX, y: event.clientY }
        if (!snapshot.open) return
        if (pointerInside()) cancelClose()
        else scheduleClose()
      }

      const place = () => {
        const anchor = document.querySelector('.dsh-sn-hover')
        if (anchor === null) return false
        const rect = anchor.getBoundingClientRect()
        const width = Math.max(240, Math.min(340, window.innerWidth - 16))
        const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))
        const top = rect.bottom + 6
        set({
          open: true,
          top,
          left,
          width,
          maxHeight: Math.max(160, window.innerHeight - top - 12),
        })
        return true
      }

      const enter = event => {
        if (event !== undefined && typeof event.clientX === 'number') pointer = { x: event.clientX, y: event.clientY }
        cancelClose()
        if (snapshot.open || openTimer !== null) return
        openTimer = window.setTimeout(() => {
          openTimer = null
          if (!place()) return
          if (!tracking) {
            document.addEventListener('pointermove', onPointerMove, true)
            tracking = true
          }
        }, HOVER_OPEN_DELAY)
      }

      const leave = event => {
        if (event !== undefined && typeof event.clientX === 'number') pointer = { x: event.clientX, y: event.clientY }
        if (openTimer !== null) {
          window.clearTimeout(openTimer)
          openTimer = null
        }
        // 头部重渲染可能把按钮节点换掉并补发 mouseleave；指针其实还在按钮/菜单上时不关。
        if (pointerInside()) {
          cancelClose()
          return
        }
        if (snapshot.open) scheduleClose()
      }

      return {
        getSnapshot: () => snapshot,
        subscribe: listener => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        enter,
        leave,
        cancelClose,
        close,
        dispose: close,
      }
    }

    /**
     * 会话切换历史：浏览器的后退 / 前进语义。
     *
     * - ids 依次记录访问过的会话，index 指向当前所在位置；
     * - observe(id) 在当前会话变化时调用：来自后退/前进（expected）只移动 index，
     *   用户主动切到别的会话则截断前进分支并追加；
     * - go(direction, { openSession, hasSession }) 按方向找最近一个仍存在的会话并打开；
     * - 状态持久化到 localStorage，刷新页面后历史仍在。
     */
    function createSessionHistory() {
      let ids = []
      let index = -1
      const expected = new Map()
      let pendingIndex = null
      let expectedTimer = null
      let snapshot = { ids: [], index: -1 }
      const listeners = new Set()

      const emit = () => {
        for (const listener of listeners) listener()
      }
      const publish = () => {
        snapshot = { ids: ids.slice(), index }
        emit()
      }
      const save = () => {
        try {
          window.localStorage.setItem(HISTORY_KEY, JSON.stringify({ ids, index }))
        } catch {
          // 本地存储不可用时仅保留内存历史
        }
      }

      try {
        const raw = window.localStorage.getItem(HISTORY_KEY)
        if (raw !== null) {
          const parsed = JSON.parse(raw)
          if (parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.ids)) {
            const loaded = parsed.ids.filter(id => typeof id === 'string' && id !== '')
            if (loaded.length > 0) {
              const offset = Math.max(0, loaded.length - HISTORY_LIMIT)
              ids = loaded.slice(offset)
              const rawIndex = typeof parsed.index === 'number' ? parsed.index : loaded.length - 1
              index = Math.max(0, Math.min(ids.length - 1, Math.round(rawIndex - offset)))
            }
          }
        }
      } catch {
        // 忽略损坏的持久化
      }
      snapshot = { ids: ids.slice(), index }

      const clearExpectedTimer = () => {
        if (expectedTimer !== null) {
          window.clearTimeout(expectedTimer)
          expectedTimer = null
        }
      }
      const clearExpected = () => {
        expected.clear()
        pendingIndex = null
        clearExpectedTimer()
      }
      const armExpectedTimer = () => {
        clearExpectedTimer()
        expectedTimer = window.setTimeout(() => {
          expectedTimer = null
          expected.clear()
          pendingIndex = null
        }, 800)
      }

      const observe = sessionId => {
        if (typeof sessionId !== 'string' || sessionId === '') return
        if (expected.has(sessionId)) {
          const target = expected.get(sessionId)
          expected.delete(sessionId)
          const next = Math.max(0, Math.min(ids.length - 1, target))
          if (next !== index && ids[next] === sessionId) {
            index = next
            publish()
            save()
          }
          if (target === pendingIndex) pendingIndex = null
          if (expected.size === 0) clearExpectedTimer()
          return
        }
        // 重复观察当前条目（例如头部重挂载）：不动待定目标，也不产生新条目
        if (index >= 0 && ids[index] === sessionId) return
        clearExpected()
        // 用户主动切到别的会话：丢掉前进分支，追加新条目
        const trimmed = ids.slice(0, index + 1)
        trimmed.push(sessionId)
        while (trimmed.length > HISTORY_LIMIT) trimmed.shift()
        ids = trimmed
        index = ids.length - 1
        publish()
        save()
      }

      const go = (direction, options = {}) => {
        if (direction !== -1 && direction !== 1) return false
        // 连续快速点击时，从「已请求但尚未切换完成」的目标继续往前走。
        const base = pendingIndex !== null ? pendingIndex : index
        let target = base + direction
        while (target >= 0 && target < ids.length) {
          const id = ids[target]
          if (id !== ids[index] && (options.hasSession === undefined || options.hasSession(id))) {
            expected.set(id, target)
            pendingIndex = target
            armExpectedTimer()
            try {
              options.openSession(id)
            } catch {
              expected.delete(id)
              pendingIndex = null
              return false
            }
            return true
          }
          target += direction
        }
        return false
      }

      const dispose = () => {
        clearExpected()
        listeners.clear()
      }

      return {
        getSnapshot: () => snapshot,
        subscribe: listener => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        observe,
        go,
        dispose,
      }
    }

    /** 历史「后退/前进」图标：带箭杆的弯箭头，比裸 chevron 更像浏览器历史。 */
    function HistoryArrowIcon({ direction, size = 16 }) {
      const back = direction === 'back'
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
      },
        // 主箭头：水平箭杆指向左/右 + 箭头头部
        h('path', {
          d: back ? 'M12.5 8H4M7 4.5 3.5 8 7 11.5' : 'M3.5 8H12M9 4.5 12.5 8 9 11.5',
          stroke: 'currentColor',
          strokeWidth: 1.5,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    function SessionHistoryNav({ t, history, openSession, useSessions }) {
      const snapshot = React.useSyncExternalStore(history.subscribe, history.getSnapshot, history.getSnapshot)
      const list = useSessions(state => state)
      const currentId = React.useMemo(() => currentRowSessionId(list), [list])
      const [tip, setTip] = React.useState(null)

      React.useEffect(() => {
        if (currentId !== undefined) history.observe(currentId)
      }, [currentId, history])

      const exists = React.useCallback(id => list.byId[id] !== undefined, [list])

      const backTarget = React.useMemo(() => {
        for (let i = snapshot.index - 1; i >= 0; i -= 1) {
          if (exists(snapshot.ids[i])) return snapshot.ids[i]
        }
        return undefined
      }, [snapshot, exists])
      const forwardTarget = React.useMemo(() => {
        for (let i = snapshot.index + 1; i < snapshot.ids.length; i += 1) {
          if (exists(snapshot.ids[i])) return snapshot.ids[i]
        }
        return undefined
      }, [snapshot, exists])

      const go = direction => history.go(direction, { openSession, hasSession: exists })

      const button = (direction, enabled, label) => h('button', {
        type: 'button',
        className: 'dsh-sn-icon-button',
        'aria-label': label,
        'aria-disabled': enabled ? undefined : 'true',
        disabled: !enabled,
        onMouseEnter: () => setTip(direction),
        onMouseLeave: () => setTip(value => (value === direction ? null : value)),
        onFocus: () => setTip(direction),
        onBlur: () => setTip(value => (value === direction ? null : value)),
        onClick: () => go(direction === 'back' ? -1 : 1),
      },
        h(HistoryArrowIcon, { direction }),
        tip === direction && enabled && h('span', { className: 'dsh-sn-tooltip' }, label),
      )

      return h('span', { className: 'dsh-sn-history-nav' },
        button('back', backTarget !== undefined, t('history.back')),
        button('forward', forwardTarget !== undefined, t('history.forward')),
      )
    }

    function RecentSessionsButton({
      t,
      hoverMenu,
      useShortcuts,
      openPalette,
      openSession,
      useSessions,
      useWorkspaces,
      useSessionStatus,
    }) {
      const command = useShortcuts(rows => rows.find(row => row.id === 'session.recentSwitch'))
      const hover = React.useSyncExternalStore(hoverMenu.subscribe, hoverMenu.getSnapshot, hoverMenu.getSnapshot)
      const [hovered, setHovered] = React.useState(false)
      const [focused, setFocused] = React.useState(false)
      const [now, setNow] = React.useState(() => Date.now())
      const list = useSessions(state => state)
      const workspaces = useWorkspaces(state => state)
      const statuses = useSessionStatus(state => state)
      const currentId = React.useMemo(() => currentRowSessionId(list), [list])
      const rows = React.useMemo(() => deriveRows({
        list,
        workspaces,
        statuses,
        query: '',
        currentId,
        t,
      }).rows.slice(0, HOVER_LIMIT), [list, workspaces, statuses, currentId, t])
      const shortcut = command?.keys?.length ? command.keys.join('+') : undefined

      React.useEffect(() => {
        if (!hover.open) return undefined
        setNow(Date.now())
        const timer = window.setInterval(() => setNow(Date.now()), 60_000)
        return () => window.clearInterval(timer)
      }, [hover.open])

      React.useEffect(() => {
        if (!hover.open) return undefined
        const onKeyDown = event => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          hoverMenu.close()
        }
        const onPointerDown = event => {
          const target = event.target
          if (target instanceof Element && (target.closest('.dsh-sn-hover') !== null || target.closest('.dsh-sn-menu') !== null)) return
          hoverMenu.close()
        }
        // 注意：不监听 scroll。打字机输出/自动跟随会持续触发会话区域的 scroll，
        // 监听它会把手悬浮菜单一次次关掉；菜单是 fixed 定位，滚动时不需要关闭。
        const onResize = () => hoverMenu.close()
        document.addEventListener('keydown', onKeyDown, true)
        document.addEventListener('pointerdown', onPointerDown, true)
        window.addEventListener('resize', onResize)
        return () => {
          document.removeEventListener('keydown', onKeyDown, true)
          document.removeEventListener('pointerdown', onPointerDown, true)
          window.removeEventListener('resize', onResize)
        }
      }, [hover.open, hoverMenu])

      const choose = sessionId => {
        hoverMenu.close()
        openSession(sessionId)
      }

      const trigger = h('button', {
        type: 'button',
        className: 'dsh-sn-icon-button',
        'aria-label': t('button.label'),
        'aria-keyshortcuts': command?.aria,
        'aria-haspopup': 'menu',
        'aria-expanded': hover.open,
        onMouseEnter: event => {
          setHovered(true)
          hoverMenu.enter(event)
        },
        onMouseLeave: event => {
          setHovered(false)
          hoverMenu.leave(event)
        },
        onFocus: () => setFocused(true),
        onBlur: () => setFocused(false),
        onClick: () => {
          hoverMenu.close()
          openPalette()
        },
      }, h(HistoryIcon, { size: 16 }))

      const tooltip = (hovered || focused) && !hover.open && h('span', { className: 'dsh-sn-tooltip' },
        t('button.label'),
        shortcut !== undefined && h('span', { className: 'dsh-sn-tooltip-keys' }, shortcut),
      )

      const panel = !hover.open ? null : ReactDOM.createPortal(
        h('div', {
          className: 'dsh-sn-menu',
          role: 'menu',
          'aria-label': t('button.label'),
          style: {
            top: `${hover.top}px`,
            left: `${hover.left}px`,
            width: `${hover.width}px`,
            maxHeight: `${hover.maxHeight}px`,
          },
          onMouseEnter: event => hoverMenu.enter(event),
          onMouseLeave: event => hoverMenu.leave(event),
        },
          rows.length === 0
            ? h('div', { className: 'dsh-sn-menu-empty' }, t('empty.noSessions'))
            : rows.map(item => h('button', {
              key: item.row.id,
              type: 'button',
              role: 'menuitem',
              className: 'dsh-sn-menu-row',
              onClick: () => choose(item.row.id),
            },
              h('span', {
                className: `dsh-sn-row-status${item.status === undefined ? '' : ` is-${item.status}`}`,
                'aria-hidden': 'true',
              }),
              h('span', { className: 'dsh-sn-menu-main' },
                h('span', { className: 'dsh-sn-menu-title' }, item.row.blank === true ? t('session.new') : item.row.displayTitle),
                h('span', { className: 'dsh-sn-menu-meta' },
                  [item.workspace, formatRelative(item.row.updatedAt ?? 0, now, t)].filter(Boolean).join(' · ')),
              ),
            )),
          h('button', {
            type: 'button',
            className: 'dsh-sn-menu-foot',
            onClick: () => {
              hoverMenu.close()
              openPalette()
            },
          }, t('menu.openAll')),
        ),
        document.body,
      )

      return h('span', {
        className: 'dsh-sn-hover',
        onMouseEnter: event => {
          setHovered(true)
          hoverMenu.enter(event)
        },
        onMouseLeave: event => {
          setHovered(false)
          hoverMenu.leave(event)
        },
      }, trigger, tooltip, panel)
    }

    function RecentSessionsPalette({
      t,
      store,
      openSession,
      useSessions,
      useWorkspaces,
      useSessionStatus,
    }) {
      const snapshot = React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
      const list = useSessions(state => state)
      const workspaces = useWorkspaces(state => state)
      const statuses = useSessionStatus(state => state)
      const [now, setNow] = React.useState(() => Date.now())
      const [visitedRevision, setVisitedRevision] = React.useState(0)
      const inputRef = React.useRef(null)
      const previousFocus = React.useRef(null)

      const currentId = React.useMemo(() => currentRowSessionId(list), [list])

      React.useEffect(() => {
        if (currentId === undefined) return
        touchVisited(currentId)
        setVisitedRevision(value => value + 1)
      }, [currentId])

      React.useEffect(() => {
        if (!snapshot.open) return
        setNow(Date.now())
        const timer = window.setInterval(() => setNow(Date.now()), 60_000)
        return () => window.clearInterval(timer)
      }, [snapshot.open])

      React.useEffect(() => {
        if (!snapshot.open) return
        previousFocus.current = document.activeElement
        const frame = window.requestAnimationFrame(() => {
          inputRef.current?.focus()
          inputRef.current?.select?.()
        })
        return () => {
          window.cancelAnimationFrame(frame)
          const target = previousFocus.current
          previousFocus.current = null
          if (target instanceof HTMLElement && target.isConnected) {
            try {
              target.focus()
            } catch {
              // Focus can disappear when its control unmounts.
            }
          }
        }
      }, [snapshot.open])

      const derived = React.useMemo(() => deriveRows({
        list,
        workspaces,
        statuses,
        query: snapshot.query,
        currentId,
        t,
      }), [list, workspaces, statuses, snapshot.query, currentId, t, visitedRevision])

      const activeIndex = derived.rows.findIndex(row => row.row.id === snapshot.activeId)

      React.useEffect(() => {
        if (!snapshot.open) return
        if (derived.rows.length === 0) {
          if (snapshot.activeId !== null) store.setActiveId(null)
          return
        }
        if (!derived.rows.some(row => row.row.id === snapshot.activeId)) {
          store.setActiveId(derived.rows[0].row.id)
        }
      }, [snapshot.open, snapshot.activeId, derived.rows, store])

      const choose = React.useCallback(sessionId => {
        store.close()
        openSession(sessionId)
      }, [store, openSession])

      React.useEffect(() => {
        if (!snapshot.open) return
        const onKeyDown = event => {
          if (event.isComposing || event.defaultPrevented) return
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            store.close()
            return
          }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            if (derived.rows.length === 0) return
            const direction = event.key === 'ArrowDown' ? 1 : -1
            const base = activeIndex < 0 ? 0 : activeIndex
            const next = (base + direction + derived.rows.length) % derived.rows.length
            store.setActiveId(derived.rows[next].row.id)
            return
          }
          if (event.key === 'Enter') {
            event.preventDefault()
            const active = derived.rows.find(row => row.row.id === snapshot.activeId)
            if (active !== undefined) choose(active.row.id)
            return
          }
          if (event.key === 'Tab') {
            event.preventDefault()
            inputRef.current?.focus()
          }
        }
        document.addEventListener('keydown', onKeyDown, true)
        return () => document.removeEventListener('keydown', onKeyDown, true)
      }, [snapshot.open, snapshot.activeId, activeIndex, derived.rows, store, choose])

      if (!snapshot.open) return null

      const groups = []
      if (derived.hasQuery) {
        if (derived.rows.length > 0) groups.push({ label: t('section.results'), rows: derived.rows })
      } else {
        const pinnedRows = derived.rows.filter(row => derived.pinnedSet.has(row.row.id))
        const recentRows = derived.rows.filter(row => !derived.pinnedSet.has(row.row.id))
        if (pinnedRows.length > 0) groups.push({ label: t('section.pinned'), rows: pinnedRows })
        if (recentRows.length > 0) groups.push({ label: t('section.recent'), rows: recentRows })
      }

      const allIds = derived.rows.map(row => row.row.id)

      const renderRow = (item, index) => {
        const { row, workspace, status } = item
        const active = row.id === snapshot.activeId
        const title = row.blank === true ? t('session.new') : row.displayTitle
        const meta = [
          workspace,
          formatRelative(row.updatedAt ?? 0, now, t),
          status === undefined ? undefined : t(`status.${status}`),
        ].filter(Boolean).join(' · ')
        return h('div', {
          key: row.id,
          id: `dsh-sn-option-${index}`,
          role: 'option',
          'aria-selected': active,
          className: `dsh-sn-row${active ? ' is-active' : ''}`,
          onMouseEnter: () => store.setActiveId(row.id),
          onClick: () => choose(row.id),
        },
          h('span', {
            className: `dsh-sn-row-status${status === undefined ? '' : ` is-${status}`}`,
            'aria-hidden': 'true',
          }),
          h('span', { className: 'dsh-sn-row-main' },
            h('span', { className: 'dsh-sn-row-title' },
              h('span', { className: 'dsh-sn-row-title-text' }, title),
              row.id === currentId && h('span', { className: 'dsh-sn-badge' }, t('badge.current')),
            ),
            h('span', { className: 'dsh-sn-row-meta' }, meta),
          ),
          derived.pinnedSet.has(row.id) && h('span', { className: 'dsh-sn-pin' }, h(PinIcon, { size: 13 })),
        )
      }

      const footHints = h('span', { className: 'dsh-sn-foot-hints' },
        h('span', { className: 'dsh-sn-foot-hint' }, h('kbd', { className: 'dsh-sn-kbd' }, '↑'), h('kbd', { className: 'dsh-sn-kbd' }, '↓'), t('footer.navigate')),
        h('span', { className: 'dsh-sn-foot-hint' }, h('kbd', { className: 'dsh-sn-kbd' }, 'Enter'), t('footer.open')),
        h('span', { className: 'dsh-sn-foot-hint' }, h('kbd', { className: 'dsh-sn-kbd' }, 'Esc'), t('footer.close')),
      )

      return h('div', {
        className: 'dsh-sn-overlay',
        role: 'presentation',
        onPointerDown: event => {
          if (event.target === event.currentTarget) store.close()
        },
      },
        h('div', {
          className: 'dsh-sn-panel',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('dialog.title'),
          'data-shortcut-modal': 'session-navigation',
          onPointerDown: event => event.stopPropagation(),
        },
          h('div', { className: 'dsh-sn-head' },
            h(SearchIcon, { size: 16 }),
            h('input', {
              ref: inputRef,
              className: 'dsh-sn-search',
              value: snapshot.query,
              placeholder: t('search.placeholder'),
              'aria-label': t('search.placeholder'),
              role: 'combobox',
              'aria-autocomplete': 'list',
              'aria-expanded': true,
              'aria-controls': 'dsh-sn-listbox',
              'aria-activedescendant': activeIndex >= 0 ? `dsh-sn-option-${activeIndex}` : undefined,
              autoComplete: 'off',
              spellCheck: false,
              onChange: event => store.setQuery(event.target.value),
            }),
            h('span', { className: 'dsh-sn-esc' }, 'Esc'),
          ),
          h('div', {
            id: 'dsh-sn-listbox',
            className: 'dsh-sn-body',
            role: 'listbox',
            'aria-label': t('dialog.title'),
          },
            groups.length === 0
              ? h('div', { className: 'dsh-sn-empty' }, t(derived.hasQuery ? 'empty.noMatches' : 'empty.noSessions'))
              : groups.map(group => h(React.Fragment, { key: group.label },
                h('div', { className: 'dsh-sn-section-label', role: 'presentation' }, group.label),
                group.rows.map(item => renderRow(item, allIds.indexOf(item.row.id))),
              )),
          ),
          h('div', { className: 'dsh-sn-foot' },
            footHints,
            derived.total > derived.rows.length && h('span', { className: 'dsh-sn-more' }, t('footer.more', { n: derived.total - derived.rows.length })),
          ),
        ),
      )
    }

    function popupOpen(store) {
      if (store.getSnapshot().open) return true
      return document.querySelector('[data-menu-popup], [role="menu"], [role="dialog"][aria-modal="true"]') !== null
    }

    function SidebarHoverPeek({ wide, useMediaQuery, toggleSidebar, store }) {
      const anchorRef = React.useRef(null)
      const [hoverOpened, setHoverOpened] = React.useState(false)
      const hoverOpenedRef = React.useRef(false)
      const pendingOpenRef = React.useRef(false)
      const toggleRef = React.useRef(toggleSidebar)
      const enabled = useMediaQuery('(hover: hover) and (pointer: fine) and (min-width: 1024px)')

      React.useEffect(() => {
        hoverOpenedRef.current = hoverOpened
      }, [hoverOpened])

      React.useEffect(() => {
        toggleRef.current = toggleSidebar
      }, [toggleSidebar])

      React.useEffect(() => {
        if (wide) {
          pendingOpenRef.current = false
        } else if (hoverOpened && !pendingOpenRef.current) {
          // A manual collapse arrived after a hover expansion; reset quietly.
          setHoverOpened(false)
        }
      }, [wide, hoverOpened])

      React.useEffect(() => {
        if (!enabled) {
          if (hoverOpened) setHoverOpened(false)
          return undefined
        }
        const anchor = anchorRef.current
        if (anchor === null) return undefined
        let root = anchor
        while (root !== null && !root.querySelector('[data-sidebar-toggle]')) root = root.parentElement
        if (root === null) return undefined

        if (wide) return undefined
        const trigger = root.querySelector('[data-sidebar-toggle]')
        if (trigger === null) return undefined

        let timer
        const onEnter = () => {
          if (popupOpen(store)) return
          window.clearTimeout(timer)
          timer = window.setTimeout(() => {
            if (popupOpen(store)) return
            pendingOpenRef.current = true
            setHoverOpened(true)
            toggleSidebar()
          }, HOVER_OPEN_DELAY)
        }
        const onLeave = () => window.clearTimeout(timer)
        trigger.addEventListener('pointerenter', onEnter)
        trigger.addEventListener('pointerleave', onLeave)
        return () => {
          window.clearTimeout(timer)
          trigger.removeEventListener('pointerenter', onEnter)
          trigger.removeEventListener('pointerleave', onLeave)
        }
      }, [wide, enabled, store, toggleSidebar])

      React.useEffect(() => {
        if (!enabled || !wide || !hoverOpened) return undefined
        const anchor = anchorRef.current
        if (anchor === null) return undefined
        let root = anchor
        while (root !== null && !root.querySelector('[data-sidebar-toggle]')) root = root.parentElement
        if (root === null) return undefined

        let timer
        const cancel = () => {
          window.clearTimeout(timer)
          timer = undefined
        }
        const schedule = () => {
          if (timer !== undefined) return
          timer = window.setTimeout(() => {
            timer = undefined
            if (!hoverOpenedRef.current || popupOpen(store)) return
            setHoverOpened(false)
            toggleSidebar()
          }, HOVER_CLOSE_DELAY)
        }
        const onEnter = () => cancel()
        const onLeave = () => schedule()
        const onMove = event => {
          if (root.contains(event.target)) cancel()
          else if (!popupOpen(store)) schedule()
        }
        root.addEventListener('pointerenter', onEnter)
        root.addEventListener('pointerleave', onLeave)
        document.addEventListener('pointermove', onMove, true)
        return () => {
          cancel()
          root.removeEventListener('pointerenter', onEnter)
          root.removeEventListener('pointerleave', onLeave)
          document.removeEventListener('pointermove', onMove, true)
        }
      }, [wide, enabled, hoverOpened, store, toggleSidebar])

      React.useEffect(() => () => {
        if (hoverOpenedRef.current) toggleRef.current()
      }, [])

      return h('span', { ref: anchorRef, hidden: true, 'aria-hidden': 'true' })
    }

    return {
      inject: ['slots', 'locale', 'shortcuts', 'layout', 'uiWorkspace'],
      apply(ctx) {
        const store = createPaletteStore()
        const hoverMenu = createHoverMenuController()
        const history = createSessionHistory()
        // 冒烟/无界面环境可能只有 slots：缺服务时降级为原样返回 key，不阻断挂载。
        const locale = ctx.locale
        const t = locale !== undefined && typeof locale.bind === 'function'
          ? locale.bind(NS)
          : key => key

        if (locale !== undefined && typeof locale.register === 'function') {
          ctx.effect(() => locale.register(NS, { zh, en }), 'session-navigation: dictionaries')
        }

        if (typeof document !== 'undefined') {
          ctx.effect(() => {
            const style = document.createElement('style')
            style.dataset.dshPlugin = '@forge/session-navigation'
            style.textContent = CSS
            document.head.appendChild(style)
            return () => style.remove()
          }, 'session-navigation: styles')
        }

        ctx.effect(() => () => hoverMenu.dispose(), 'session-navigation: hover menu')
        ctx.effect(() => () => history.dispose(), 'session-navigation: session history')

        if (ctx.shortcuts !== undefined && typeof ctx.shortcuts.register === 'function') ctx.effect(() => ctx.shortcuts.register({
          id: 'session.recentSwitch',
          label: () => t('shortcut.label'),
          aliases: ['switch session', 'recent sessions', 'recent session'],
          defaults: {
            'desktop:macos': { code: 'KeyK', modifiers: ['primary', 'shift'] },
            'desktop:windows': { code: 'KeyK', modifiers: ['primary', 'shift'] },
            'desktop:linux': { code: 'KeyK', modifiers: ['primary', 'shift'] },
            'web:macos': { code: 'KeyK', modifiers: ['primary', 'shift'] },
            'web:windows': { code: 'KeyK', modifiers: ['primary', 'shift'] },
            'web:linux': { code: 'Comma', modifiers: ['primary', 'shift'] },
          },
          regions: ['page', 'editable'],
          modals: ['session-navigation'],
          resolve: () => ({ status: 'handled', run: () => store.toggle() }),
        }), 'session-navigation: shortcut')

        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'recent-sessions',
          order: -20,
          locale: NS,
          inject: () => ({
            hooks: { shortcuts: ctx.shortcuts.catalog },
            hoverMenu,
            openPalette: store.open,
            openSession: sessionId => ctx.uiWorkspace.openSession(sessionId),
          }),
        }, RecentSessionsButton))

        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'session-history-nav',
          order: -30,
          locale: NS,
          inject: () => ({
            history,
            openSession: sessionId => ctx.uiWorkspace.openSession(sessionId),
          }),
        }, SessionHistoryNav))

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'recent-sessions.palette',
          order: 20,
          locale: NS,
          inject: () => ({
            store,
            openSession: sessionId => ctx.uiWorkspace.openSession(sessionId),
          }),
        }, RecentSessionsPalette))

        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action',
          id: 'sidebar-hover-peek',
          order: 1000,
          locale: NS,
          inject: () => ({
            store,
            toggleSidebar: () => ctx.layout.toggleSidebar(),
          }),
        }, SidebarHoverPeek))

        // 每次页面重新打开/刷新：如侧边栏当前是展开的，就收起为默认状态。
        // 等 AppFrame 挂载并恢复完宽度后再判断，避免在布局 store 初始化前 toggle。
        if (COLLAPSE_SIDEBAR_ON_START && ctx.layout !== undefined && typeof window !== 'undefined' && typeof document !== 'undefined') {
          ctx.effect(() => {
            let timer = null
            let attempts = 0
            const settle = () => {
              const overlay = document.querySelector('[data-shell-overlay]')
              const frame = overlay === null ? null : overlay.parentElement
              if (frame === null) {
                if (attempts++ < 40) timer = window.setTimeout(settle, 50)
                return
              }
              if (!frame.hasAttribute('data-sidebar-collapsed')) ctx.layout.toggleSidebar()
            }
            timer = window.setTimeout(settle, 0)
            return () => {
              if (timer !== null) window.clearTimeout(timer)
            }
          }, 'session-navigation: collapse sidebar on start')
        }
      },
    }
  },
})
