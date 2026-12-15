import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { apply } from '../src/index.js'

const TOKEN = 'known-status-test-token-1a2b3c'

/**
 * A Host context whose Connection service records exact Fetch routes. The
 * `withFetch` flag models a Host that predates the seam, like the merged fake
 * contexts that stub only `authenticatedUrl`.
 *
 * @param {{ withFetch?: boolean, origin?: string, asyncDispose?: boolean }} [options]
 */
function createFakeContext({
  withFetch = true,
  origin = 'http://127.0.0.1:9',
  asyncDispose = false,
} = {}) {
  /** @type {{ name: string | undefined, dispose: () => void | Promise<void> }[]} */
  const effects = []
  /** @type {Record<string, unknown>[]} */
  const routes = []
  /** @type {Record<string, unknown>[]} */
  const disposedRoutes = []

  /** @type {Record<string, unknown>} */
  const ctx = {
    effects,
    routes,
    disposedRoutes,
    webServer: {
      getOrigin: () => origin,
    },
    connection: {
      authenticatedUrl: (url) => `${url}/?token=${TOKEN}`,
    },
    /**
     * Model the Host service lookup. This fake provides no configuration
     * editor, so the configuration route reports editing as unavailable.
     *
     * @param {string} name
     */
    get(name) {
      return undefined
    },
    /**
     * @param {() => () => void} callback
     * @param {string} [name]
     */
    effect(callback, name) {
      const dispose = callback()
      effects.push({ name, dispose })
      return dispose
    },
  }

  if (withFetch) {
    ctx.connection = {
      .../** @type {object} */ (ctx.connection),
      fetch: {
        /** @param {Record<string, unknown>} route */
        register(route) {
          routes.push(route)
          return () => {
            if (asyncDispose) {
              return Promise.resolve().then(() => {
                disposedRoutes.push(route)
              })
            }
            disposedRoutes.push(route)
            return undefined
          }
        },
      },
    }
  }

  return ctx
}

/**
 * Reserve one loopback port and release it for the plugin to bind.
 *
 * @returns {Promise<number>}
 */
async function freePort() {
  const probe = createServer()
  await new Promise((resolve, reject) => {
    probe.once('error', reject)
    probe.listen({ host: '127.0.0.1', port: 0 }, resolve)
  })
  const address = /** @type {import('node:net').AddressInfo} */ (probe.address())
  await new Promise((resolve) => probe.close(resolve))
  return address.port
}

/**
 * @param {{ effects: { dispose: () => void | Promise<void> }[] }} ctx
 */
function disposeEffects(ctx) {
  for (const effect of ctx.effects.splice(0).reverse()) effect.dispose()
}

test('registers a read-only status route with the allowlist and removes it on disposal', async () => {
  const port = await freePort()
  const ctx = createFakeContext()
  const allow = ['127.0.0.1', '100.64.0.0/10']

  apply(ctx, { listeners: [{ address: '127.0.0.1', port, allow }] })

  try {
    assert.equal(ctx.effects.length, 1)
    assert.deepEqual(
      ctx.routes.map((route) => route.path),
      ['/api/dsh-portal/status', '/api/dsh-portal/config'],
    )

    const [route] = ctx.routes
    assert.equal(route.path, '/api/dsh-portal/status')
    assert.deepEqual(route.methods, ['GET'])
    assert.equal(route.requestBody, 'buffered')
    assert.equal(typeof route.fetch, 'function')

    const response = await route.fetch(
      new Request('http://127.0.0.1/api/dsh-portal/status', { method: 'GET' }),
    )
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')

    const body = await response.json()
    assert.deepEqual(Object.keys(body), ['listeners'])
    assert.equal(body.listeners.length, 1)

    const [listener] = body.listeners
    assert.equal(listener.address, '127.0.0.1')
    assert.equal(listener.port, port)
    assert.ok(
      listener.state === 'starting' || listener.state === 'listening',
      `unexpected listener state ${String(listener.state)}`,
    )
    assert.equal(listener.lastError, null)
    assert.deepEqual(listener.allow, allow)

    const text = JSON.stringify(body)
    assert.ok(!text.includes(TOKEN), 'the status body must not carry the token')
    assert.ok(!/cookie/i.test(text), 'the status body must not carry a cookie')
    assert.ok(!/\.pem/.test(text), 'the status body must not carry a file path')
  } finally {
    disposeEffects(ctx)
  }

  assert.deepEqual(ctx.disposedRoutes, ctx.routes)
})

test('awaits both asynchronous route disposers and calls them once', async () => {
  const port = await freePort()
  const ctx = createFakeContext({ asyncDispose: true })

  apply(ctx, { listeners: [{ address: '127.0.0.1', port }] })

  try {
    assert.equal(ctx.effects.length, 1)
    assert.equal(ctx.routes.length, 2)

    const disposal = ctx.effects[0].dispose()
    assert.equal(typeof disposal?.then, 'function', 'disposal should return a promise')
    assert.deepEqual(
      ctx.disposedRoutes,
      [],
      'the route must not be reported disposed before the promise settles',
    )

    const repeated = ctx.effects[0].dispose()
    assert.equal(repeated, disposal, 'repeated disposal must reuse the same promise')

    await disposal
    assert.deepEqual(ctx.disposedRoutes, ctx.routes)
  } finally {
    disposeEffects(ctx)
  }
})

test('does not register a status route when the Host has no exact Fetch seam', async () => {
  const port = await freePort()
  const ctx = createFakeContext({ withFetch: false })

  apply(ctx, { listeners: [{ address: '127.0.0.1', port }] })

  try {
    assert.equal(ctx.effects.length, 1)
    assert.equal(ctx.routes.length, 0)
  } finally {
    disposeEffects(ctx)
  }

  assert.deepEqual(ctx.disposedRoutes, [])
})

test('an empty configuration registers the status and configuration routes when the Fetch seam exists', async () => {
  for (const config of [undefined, null, {}]) {
    const ctx = createFakeContext()
    // An empty activation must not probe the Host contract; a probe would call
    // one of these and fail the test.
    ctx.webServer.getOrigin = () => {
      throw new Error('an empty activation must not probe the origin')
    }
    ctx.connection.authenticatedUrl = () => {
      throw new Error('an empty activation must not probe the entry URL')
    }

    apply(ctx, config)

    try {
      assert.equal(ctx.effects.length, 1)
      assert.equal(ctx.effects[0].name, 'dsh-portal.listeners')
      assert.deepEqual(
        ctx.routes.map((route) => route.path),
        ['/api/dsh-portal/status', '/api/dsh-portal/config'],
      )

      const statusRoute = ctx.routes.find((route) => route.path === '/api/dsh-portal/status')
      const response = await statusRoute.fetch(
        new Request('http://127.0.0.1/api/dsh-portal/status', { method: 'GET' }),
      )
      assert.deepEqual(await response.json(), { listeners: [] })
    } finally {
      disposeEffects(ctx)
    }
  }
})
