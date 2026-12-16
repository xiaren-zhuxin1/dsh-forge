/**
 * {{title}} —— Web 客户端半区。
 *
 * 客户端代码不走构建：DSH 的模块加载器在浏览器里按下面的形状加载本文件，
 * 所以这里必须是自包含的 JS（React 用 factory 的 require 取）。
 * factory 返回的 { inject, apply } 是标准 Cordis 客户端插件形态。
 */
window.__ModuleLoader__.load({
  id: '{{package}}',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    function Badge() {
      return h('div', {
        title: '{{title}}',
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          gap: '6px',
          padding: '2px 8px',
          borderRadius: '999px',
          border: '1px solid currentColor',
          fontSize: '11px',
          opacity: 0.75,
          userSelect: 'none',
        },
      }, '{{title}}')
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // inject 只是等插槽服务就绪；register 才是真正的挂载点。
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: '{{slug}}',
          order: 5,
        }, Badge))
      },
    }
  },
})