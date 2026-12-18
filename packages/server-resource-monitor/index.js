/**
 * Host half of the server resource monitor bundle.
 *
 * It owns one lazy sampler and one owner-only read route below `/api`.
 * The browser half polls that route; sampling only runs while a page is asking,
 * so an idle profile does no metric collection in the background.
 */
import {
  CLIENT_REFRESH_MS,
  MonitorSampler,
  SAMPLE_INTERVAL_MS,
  TRAFFIC_SAMPLE_MS,
} from './metrics.js'

export const name = 'server-resource-monitor'
export const inject = []

const ROUTE_PATH = '/api/server-resource-monitor/metrics'

/**
 * Expose the local sampler through the owner-only metrics route.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 */
export function apply(ctx) {
  const sampler = new MonitorSampler({ intervalMs: SAMPLE_INTERVAL_MS })

  const register = scope => {
    const connection = scope.connection ?? scope.get?.('connection')
    if (!connection?.fetch?.register) return
    scope.effect(() => {
      let stopped = false
      const tick = () => {
        if (!stopped) sampler.sampleTraffic().catch(() => {})
      }
      tick()
      const timer = setInterval(tick, TRAFFIC_SAMPLE_MS)
      timer.unref?.()
      return () => {
        stopped = true
        clearInterval(timer)
      }
    }, 'server-resource-monitor: daily traffic')
    scope.effect(() => connection.fetch.register({
      path: ROUTE_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => {
        let payload
        try {
          payload = await sampler.read()
        } catch (error) {
          payload = {
            available: false,
            error: error instanceof Error ? error.message : String(error),
          }
        }
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          },
        })
      },
    }), 'server-resource-monitor: metrics route')
  }

  if (typeof ctx.inject === 'function') ctx.inject(['connection'], register)
  else register(ctx)
}

export { CLIENT_REFRESH_MS, SAMPLE_INTERVAL_MS }
