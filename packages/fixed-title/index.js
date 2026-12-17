/**
 * fixed-title —— Host 半区。
 *
 * 标题固定在浏览器里完成（见 client.js），Host 侧不需要任何能力：
 * 这个入口只为满足 bundle 的运行时入口约定（exports["."]），apply 留空。
 */
export const name = 'fixed-title'

export function apply() {}
