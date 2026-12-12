import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { connect } from 'node:net'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { ConfigError } from '../src/config.js'
import { apply } from '../src/index.js'

const certFile = fileURLToPath(new URL('./fixtures/test-only-cert.pem', import.meta.url))
const keyFile = fileURLToPath(new URL('./fixtures/test-only-key.pem', import.meta.url))
const missingKeyFile = fileURLToPath(new URL('./fixtures/missing-key.pem', import.meta.url))

const TOKEN = 'known-test-token-4f8c2'
const COOKIE_NAME = 'dsh_portal_session'
const STUB_BODY = 'dsh-portal stub origin\n'

/**
 * A minimal Host context: `effect` runs the callback immediately, stores the
 * disposer and records the effect registration. `webServer` and `connection`
 * are stubbed even though some tests never reach the proxy, because activation
 * always captures them.
 *
 * @param {{ logger?: { warn: (...args: unknown[]) => void }, origin?: string }} [options]
 */
function createFakeContext({ logger, origin = 'http://127.0.0.1:9' } = {}) {
  /** @type {{ name: string | undefined, dispose: () => void }[]} */
  const effects = []

  return {
    effects,
    logger,
    webServer: {
      getOrigin: () => origin,
    },
    connection: {
      authenticatedUrl: (url) => `${url}/?token=${TOKEN}`,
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
}

/**
 * Start a small stub Host origin: the token exchange answers with the owner
 * cookie and every other request is answered only when that cookie is present.
 *
 * @returns {Promise<{ origin: string, server: import('node:http').Server }>}
 */
async function startStubOrigin() {
  /** @type {string | null} */
  let validCookie = null
  let exchanges = 0

  const server = createServer((request, response) => {
    if ((request.url ?? '').startsWith('/?token=')) {
      exchanges += 1
      validCookie = `${COOKIE_NAME}=session-${exchanges}`
      response.writeHead(302, {
        location: './',
        'set-cookie': `${validCookie}; Path=/; HttpOnly; SameSite=Strict`,
      })
      response.end()
      return
    }

    if (request.headers.cookie !== validCookie) {
      response.writeHead(401, { 'content-type': 'text/plain' })
      response.end('unauthorized')
      return
    }

    response.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'content-length': Buffer.byteLength(STUB_BODY),
    })
    response.end(STUB_BODY)
  })

  await listen(server, '127.0.0.1', 0)
  const address = /** @type {import('node:net').AddressInfo} */ (server.address())
  return { origin: `http://127.0.0.1:${address.port}`, server }
}

/**
 * @param {ReturnType<typeof createFakeContext>} ctx
 */
function disposeEffects(ctx) {
  for (const effect of ctx.effects.splice(0).reverse()) effect.dispose()
}

/**
 * @param {import('node:net').Server} server
 * @param {string} host
 * @param {number} port
 * @returns {Promise<import('node:net').AddressInfo>}
 */
function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error)
    server.once('error', onError)
    server.listen({ host, port }, () => {
      server.off('error', onError)
      resolve(/** @type {import('node:net').AddressInfo} */ (server.address()))
    })
  })
}

/**
 * @param {import('node:net').Server} server
 * @returns {Promise<void>}
 */
function closeQuietly(server) {
  return new Promise((resolve) => server.close(() => resolve()))
}

/**
 * Reserve `count` distinct loopback ports by holding all probes open until
 * every port has been assigned, then release them.
 *
 * @param {number} count
 * @returns {Promise<number[]>}
 */
async function freePorts(count) {
  /** @type {import('node:http').Server[]} */
  const probes = []
  try {
    const ports = []
    for (let index = 0; index < count; index += 1) {
      const probe = createServer()
      probes.push(probe)
      const address = await listen(probe, '127.0.0.1', 0)
      ports.push(address.port)
    }
    return ports
  } finally {
    await Promise.all(probes.map(closeQuietly))
  }
}

/**
 * Request `/` from a loopback listener and collect the whole response.
 *
 * @param {number} port
 * @param {{ tls?: boolean }} [options]
 */
function get(port, { tls = false } = {}) {
  const request = tls ? httpsRequest : httpRequest
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path: '/',
        method: 'GET',
        ...(tls ? { rejectUnauthorized: false } : {}),
      },
      (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => {
          body += chunk
        })
        response.on('end', () => {
          resolve({ status: response.statusCode, headers: response.headers, body })
        })
      },
    )
    req.on('error', reject)
    req.end()
  })
}

/**
 * Wait until a connection to `port` is refused.
 *
 * @param {number} port
 * @returns {Promise<NodeJS.ErrnoException>}
 */
async function expectRefused(port) {
  const deadline = Date.now() + 1000
  let lastCode = 'connected'

  while (Date.now() < deadline) {
    try {
      await new Promise((resolve, reject) => {
        const socket = connect({ host: '127.0.0.1', port })
        socket.once('connect', () => {
          socket.destroy()
          resolve(undefined)
        })
        socket.once('error', (error) => {
          socket.destroy()
          reject(error)
        })
      })
      lastCode = 'connected'
    } catch (error) {
      if (error.code === 'ECONNREFUSED') return error
      lastCode = error.code
    }
    await delay(10)
  }

  assert.fail(`expected connections to port ${port} to be refused; last result: ${lastCode}`)
}

/**
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @param {string} message
 * @returns {Promise<T>}
 */
function withTimeout(promise, ms, message) {
  let timer
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}

test('starts every configured listener, proxies to the origin and closes them on disposal', async () => {
  const [firstPort, secondPort] = await freePorts(2)
  const stub = await startStubOrigin()
  const ctx = createFakeContext({ origin: stub.origin })

  apply(ctx, {
    listeners: [
      { address: '127.0.0.1', port: firstPort },
      { address: '127.0.0.1', port: secondPort },
    ],
  })

  assert.equal(ctx.effects.length, 1)
  assert.equal(ctx.effects[0].name, 'dsh-portal.listeners')

  try {
    for (const port of [firstPort, secondPort]) {
      const response = await get(port)
      assert.equal(response.status, 200)
      assert.match(String(response.headers['content-type']), /^text\/plain/)
      assert.equal(response.body, STUB_BODY)
    }
  } finally {
    disposeEffects(ctx)
    await closeQuietly(stub.server)
  }

  assert.deepEqual(ctx.effects, [])
  await expectRefused(firstPort)
  await expectRefused(secondPort)
})

test('an empty configuration registers no effect and starts no server', () => {
  for (const config of [undefined, null, {}]) {
    const ctx = createFakeContext()
    apply(ctx, config)
    assert.deepEqual(ctx.effects, [])
  }
})

test('rejects an invalid configuration before registering an effect', () => {
  const ctx = createFakeContext()
  assert.throws(
    () => apply(ctx, { listeners: [{ address: '0.0.0.0', port: 3088 }] }),
    (error) => {
      assert.equal(error.field, 'listeners[0].address')
      assert.match(error.message, /wildcard/)
      return true
    },
  )
  assert.deepEqual(ctx.effects, [])
})

test('rejects a NUL byte in an IPv6 zone before registering an effect', () => {
  const ctx = createFakeContext()

  assert.throws(
    () => apply(ctx, { listeners: [{ address: 'fe80::1%\u0000', port: 3088 }] }),
    (error) => {
      assert.ok(error instanceof ConfigError)
      assert.equal(error.field, 'listeners[0].address')
      assert.match(error.message, /NUL/)
      return true
    },
  )
  assert.deepEqual(ctx.effects, [])
})

test('serves a TLS listener over HTTPS and never falls back to plain HTTP', async () => {
  const [port] = await freePorts(1)
  const stub = await startStubOrigin()
  const ctx = createFakeContext({ origin: stub.origin })

  apply(ctx, {
    listeners: [{ address: '127.0.0.1', port, tls: { certFile, keyFile } }],
  })

  try {
    const response = await get(port, { tls: true })
    assert.equal(response.status, 200)
    assert.equal(response.body, STUB_BODY)

    // A plain HTTP client cannot complete a request against the same port.
    await assert.rejects(get(port))
  } finally {
    disposeEffects(ctx)
    await closeQuietly(stub.server)
  }
})

test('a missing TLS file fails activation with an error naming the file', () => {
  const ctx = createFakeContext()

  assert.throws(
    () =>
      apply(ctx, {
        listeners: [
          { address: '127.0.0.1', port: 3088, tls: { certFile, keyFile: missingKeyFile } },
        ],
      }),
    (error) => {
      assert.match(error.message, /missing-key\.pem/)
      return true
    },
  )
  assert.deepEqual(ctx.effects, [])
})

test('closes already-started listeners when a later listener fails to activate', async () => {
  const [port] = await freePorts(1)
  const ctx = createFakeContext()

  assert.throws(() =>
    apply(ctx, {
      listeners: [
        { address: '127.0.0.1', port },
        { address: '127.0.0.1', port: 3089, tls: { certFile, keyFile: missingKeyFile } },
      ],
    }),
  )

  assert.deepEqual(ctx.effects, [])
  await expectRefused(port)
})

test('logs a bind failure without crashing the Host', async () => {
  const blocker = createServer()
  const address = await listen(blocker, '127.0.0.1', 0)
  const port = address.port

  const warnings = []
  let resolveWarning
  const warning = new Promise((resolve) => {
    resolveWarning = resolve
  })
  const ctx = createFakeContext({
    logger: {
      warn(...args) {
        warnings.push(args)
        resolveWarning()
      },
    },
  })

  apply(ctx, { listeners: [{ address: '127.0.0.1', port }] })

  try {
    await withTimeout(warning, 2000, 'listener bind failure was not reported')
    assert.equal(warnings.length, 1)
    assert.match(String(warnings[0][0]), new RegExp(`127\\.0\\.0\\.1:${port}`))
    assert.match(String(warnings[0][0]), /EADDRINUSE/)
  } finally {
    disposeEffects(ctx)
    await closeQuietly(blocker)
  }
})
