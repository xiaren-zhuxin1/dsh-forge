/**
 * {{title}} —— Host 半区。
 *
 * Host 插件跑在 DSH 主进程里：它注册模型可见的工具、监听事件、影响会话，
 * 但不直接画界面。要画界面就换成 ui 模板（client.js）。
 *
 * 这个骨架注册一个工具；把 execute 里的 TODO 换成真实实现。
 */
export const name = '{{slug}}'

/** 依赖的服务。声明 tools 后，apply 时 ctx.tools 一定可用。 */
export const inject = ['tools']

export function apply(ctx) {
  // ctx.tools.register 返回注销函数；插件卸载时会自动注销，无需手动清理。
  ctx.tools.register({
    name: '{{tool}}',
    description: 'Returns the input unchanged. Replace this description with what the tool does and when a model should call it.',
    parameters: {
      input: {
        type: 'string', required: true,
        description: 'Text returned unchanged. Replace this with the real accepted values and format.',
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          input: { type: 'string', required: true },
        },
      },
      // render 决定模型看到的内容，与 output.schema 一一对应。
      render: (_args, value) => [{ type: 'text', text: value.input }],
    },
    async execute(args) {
      // TODO: 真实实现。参数非法时抛 ToolArgsError，让模型看到可修正的失败。
      return { input: args.input }
    },
  })
}