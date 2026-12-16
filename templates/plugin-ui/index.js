/**
 * {{title}} —— Host 半区。
 *
 * UI 插件仍然需要这一半存在（bundle 的运行时入口），但渲染放在 client.js。
 * 需要服务端能力（读文件、调工具、存配置）时在这里注册，通过 ctx 传给客户端。
 */
export const name = '{{slug}}'

export function apply() {
  // 纯展示型插件可以留空；这里注册的 Host 能力应保持最小。
}