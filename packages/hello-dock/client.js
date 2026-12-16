/**
 * hello-dock —— Web 客户端半区。
 *
 * 最小可用的 UI 插件：往 conversation.composer.dock 插槽里挂一个纯展示组件。
 * 目的是用最短链路验证「bundle 装上 → 客户端模块加载 → 插槽注册 → 元素出现」。
 */
window.__ModuleLoader__.load({
  id: '@forge/hello-dock',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    function ForgeBadge() {
      return h('div', {
        title: 'dsh-forge · UI 插件链路已连通',
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          gap: '6px',
          padding: '2px 9px 2px 7px',
          borderRadius: '999px',
          border: '1px solid rgba(245, 182, 66, 0.45)',
          background: 'rgba(245, 182, 66, 0.10)',
          color: 'inherit',
          fontSize: '11px',
          lineHeight: '18px',
          letterSpacing: '0.02em',
          opacity: 0.8,
          userSelect: 'none',
        },
      }, h('svg', {
        viewBox: '0 0 12 12', width: 10, height: 10, 'aria-hidden': true,
      }, h('path', {
        d: 'M2 8.5 6 2l4 6.5',
        fill: 'none', stroke: '#f5b642', strokeWidth: 1.5,
        strokeLinejoin: 'round', strokeLinecap: 'round',
      })), 'dsh-forge')
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'hello-dock',
          order: 90,
        }, ForgeBadge))
      },
    }
  },
})