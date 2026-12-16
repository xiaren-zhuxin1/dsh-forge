/**
 * echo-tool —— Host 半区：注册一个模型可见的工具。
 *
 * 这个包示范 Host 工具插件的最小完整形态，刻意零依赖：
 *   - 不 import @deepseek-ai/dsh-tools 的 defineTool，直接交一个满足
 *     ToolDefinition 形状的对象（name / description / parameters / output / execute）；
 *   - 只用 node: 内置模块，所以不需要安装依赖、不需要构建。
 *
 * 换成 defineTool({...}) 只是多了参数与返回值的 TypeScript 推断，运行期形状一致。
 * 需要 Config schema 时再引入 @deepseek-ai/schemastery，见 docs/01-plugin-anatomy.md。
 */
import { createHash } from 'node:crypto'

export const name = 'echo-tool'

/** 声明依赖 tools 服务：apply 执行时 ctx.tools 必然可用，否则插件不激活。 */
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register({
    name: 'forge_echo',
    description: 'Echo text back with its length and sha256. '
      + 'Use it to prove a Host tool plugin is installed and reachable; '
      + 'it has no side effects and touches no files.',
    parameters: {
      text: {
        type: 'string', required: true,
        description: 'Text to echo. Any UTF-8 string; the original is preserved.',
      },
      uppercase: {
        type: 'boolean',
        description: 'Return the echoed text in upper case. The hash is always computed on the returned text.',
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          text: { type: 'string', required: true },
          length: { type: 'integer', required: true },
          sha256: { type: 'string', required: true },
        },
      },
      // render 是模型看到的那一行；schema 与 render 必须同步演进。
      render: (_args, value) => [{
        type: 'text',
        text: `forge_echo → ${value.text} (${value.length} chars, sha256 ${value.sha256.slice(0, 12)}…)`,
      }],
    },
    async execute(args) {
      const text = args.uppercase === true ? args.text.toUpperCase() : args.text
      return {
        text,
        length: [...text].length,
        sha256: createHash('sha256').update(text).digest('hex'),
      }
    },
  })
}