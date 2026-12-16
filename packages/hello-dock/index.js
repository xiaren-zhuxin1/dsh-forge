/**
 * hello-dock —— Host 半区。
 *
 * 纯展示型 UI 插件不需要任何 Host 能力，这里只保留 bundle 的运行时入口：
 * package.json 的 exports["."] 必须有东西可解析，插件的渲染全在 client.js。
 */
export const name = 'hello-dock'

export function apply() {}