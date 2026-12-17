/**
 * fixed-title —— Web 客户端半区。
 *
 * 官方 AppFrame 渲染一个 DocumentTitle 子组件：会话标题变化时写
 *   document.title = `${会话标题} — DeepSeek Harness`
 * 无会话时写回产品名。`root` 是 single 槽位，直接占位会把整个界面换掉，
 * 所以本插件不碰 AppFrame，而是往 root 作用域的 `shell.overlay` 列表槽位
 * 挂一个不渲染任何 DOM 的组件：
 *
 *   1. 挂载时把 document.title 写成 FIXED_TITLE；
 *   2. MutationObserver 盯住 <head>（含 <title> 的文本节点）：官方组件或
 *      其他插件再写标题时，在同一次任务结束前改回 FIXED_TITLE，不会闪一下；
 *   3. 卸载时断开观察者，原生「跟随会话标题」行为恢复。
 *
 * 客户端代码不过构建：React 从 factory 的 require 取，不能写 import。
 */
window.__ModuleLoader__.load({
  id: '@forge/fixed-title',
  factory(require) {
    const React = require('react')

    /** 标签页固定显示的名字。换名改这一行；空串回退到 PRODUCT_TITLE。 */
    const FIXED_TITLE = 'DeeSeek Harness'

    /** 兜底产品名，与官方 AppFrame 的 productTitle 一致。 */
    const PRODUCT_TITLE = 'DeepSeek Harness'

    /** 实际要钉住的标题：去首尾空白，空串时回退产品名。 */
    function pinnedTitle() {
      const value = FIXED_TITLE.trim()
      return value === '' ? PRODUCT_TITLE : value
    }

    /** 不渲染任何东西；它的全部作用是把 document.title 钉住。 */
    function FixedTitlePin() {
      React.useEffect(() => {
        const pinned = pinnedTitle()
        const enforce = () => {
          if (document.title !== pinned) document.title = pinned
        }
        // 先写一次；之后任何写入（切换会话、打开面板、其他插件）都会被观察者改回。
        enforce()
        const observer = new MutationObserver(enforce)
        observer.observe(document.head, { subtree: true, childList: true, characterData: true })
        return () => {
          observer.disconnect()
        }
        // 只挂一次：重新运行会叠第二个观察者。
      }, [])
      return null
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // shell.overlay 是 root 作用域的 list 槽位，AppFrame 任何面板下都渲染；
        // 组件返回 null，所以叠层里不会出现可见元素。
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'fixed-title',
          order: 100,
        }, FixedTitlePin))
      },
    }
  },
})
