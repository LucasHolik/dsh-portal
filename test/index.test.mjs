import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { connect } from 'node:net'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { CompatibilityError, TESTED_DSH_RANGE } from '../src/compat.js'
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
 * @param {{
 *   logger?: { warn: (...args: unknown[]) => void },
 *   origin?: string,
 *   seam?: 'legacy' | 'event',
 *   eventEntries?: (baseUrl: string) => { label: string, url: string, open: boolean }[],
 * }} [options]
 */
function createFakeContext({
  logger,
  origin = 'http://127.0.0.1:9',
  seam = 'legacy',
  eventEntries,
} = {}) {
  /** @type {{ name: string | undefined, dispose: () => void | Promise<void> }[]} */
  const effects = []

  const ctx = {
    effects,
    logger,
    webServer: {
      getOrigin: () => origin,
    },
    connection: seam === 'legacy' ? { authenticatedUrl: (url) => `${url}/?token=${TOKEN}` } : {},
    /**
     * @param {() => () => void | Promise<void>} callback
     * @param {string} [name]
     */
    effect(callback, name) {
      const dispose = callback()
      effects.push({ name, dispose })
      return dispose
    },
  }

  if (seam === 'event') {
    ctx.emit = (subject, event, baseUrl, entries) => {
      if (event !== 'webserver/entry-url') return
      const provided = eventEntries?.(baseUrl) ?? [
        { label: 'dsh web', url: `${baseUrl}/?token=${TOKEN}`, open: true },
      ]
      for (const entry of provided) entries.push(entry)
    }
  }

  return ctx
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

test('activates through the webserver/entry-url seam, proxies and disposes', async () => {
  const [port] = await freePorts(1)
  const stub = await startStubOrigin()
  const ctx = createFakeContext({ origin: stub.origin, seam: 'event' })

  apply(ctx, { listeners: [{ address: '127.0.0.1', port }] })

  assert.equal(ctx.effects.length, 1)
  try {
    const response = await get(port)
    assert.equal(response.status, 200)
    assert.equal(response.body, STUB_BODY)
  } finally {
    disposeEffects(ctx)
    await closeQuietly(stub.server)
  }
})

test('resolves webserver/entry-url lazily after the loader settles at the first exchange', async () => {
  const [port] = await freePorts(1)
  const stub = await startStubOrigin()
  let ready = false
  let loaderCalls = 0
  /** @type {() => void} */
  let releaseLoader = () => {}
  /** @type {() => void} */
  let markLoaderCalled = () => {}
  const loaderSettled = new Promise((resolve) => {
    releaseLoader = () => resolve(undefined)
  })
  const loaderCalled = new Promise((resolve) => {
    markLoaderCalled = () => resolve(undefined)
  })
  const ctx = createFakeContext({
    origin: stub.origin,
    seam: 'event',
    eventEntries: (baseUrl) =>
      ready ? [{ label: 'dsh web', url: `${baseUrl}/?token=${TOKEN}`, open: true }] : [],
  })
  ctx.get = (name) => {
    assert.equal(name, 'loader')
    return {
      await() {
        loaderCalls += 1
        markLoaderCalled()
        return loaderSettled.then(() => {
          ready = true
        })
      },
    }
  }

  apply(ctx, { listeners: [{ address: '127.0.0.1', port }] })
  assert.equal(ctx.effects.length, 1)

  try {
    const pending = get(port).then(
      (response) => ({ response }),
      (error) => ({ error }),
    )
    await withTimeout(loaderCalled, 5000, 'the resolver did not wait for the loader')
    assert.equal(loaderCalls, 1)
    releaseLoader()
    const outcome = await withTimeout(
      pending,
      5000,
      'the first exchange did not resolve after the loader settled',
    )
    if ('error' in outcome) throw outcome.error
    assert.equal(outcome.response.status, 200)
    assert.equal(outcome.response.body, STUB_BODY)
  } finally {
    releaseLoader()
    disposeEffects(ctx)
    await closeQuietly(stub.server)
  }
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

test('rejects a listener that targets the captured origin before registering an effect', async () => {
  const [port, otherPort] = await freePorts(2)
  const cases = [
    { origin: `http://127.0.0.1:${port}`, address: '127.0.0.1' },
    { origin: `http://[::1]:${port}`, address: '0:0:0:0:0:0:0:1' },
    { origin: `http://[::ffff:127.0.0.1]:${port}`, address: '127.0.0.1' },
    { origin: `http://localhost:${port}`, address: '127.0.0.1' },
  ]

  for (const { origin, address } of cases) {
    const ctx = createFakeContext({ origin })
    assert.throws(
      () =>
        apply(ctx, {
          listeners: [
            { address: '127.0.0.1', port: otherPort },
            { address, port },
          ],
        }),
      (error) => {
        assert.ok(error instanceof ConfigError)
        assert.equal(error.field, 'listeners[1]')
        assert.match(error.message, /listeners\[1\]/)
        return true
      },
    )
    assert.deepEqual(ctx.effects, [])
  }

  await expectRefused(otherPort)
})

test('fails activation with a named compatibility error when the Host contract is missing', async () => {
  const [port] = await freePorts(1)

  const missingOrigin = createFakeContext()
  missingOrigin.webServer = {}
  assert.throws(
    () => apply(missingOrigin, { listeners: [{ address: '127.0.0.1', port }] }),
    (error) => {
      assert.ok(error instanceof CompatibilityError)
      assert.equal(error.name, 'CompatibilityError')
      assert.match(error.message, /ctx\.webServer\.getOrigin/)
      assert.ok(error.message.includes(TESTED_DSH_RANGE))
      assert.ok(!error.message.includes(TOKEN), 'the compatibility error must not carry the token')
      return true
    },
  )
  assert.deepEqual(missingOrigin.effects, [])

  const missingAuthenticatedUrl = createFakeContext()
  missingAuthenticatedUrl.connection = {}
  assert.throws(
    () => apply(missingAuthenticatedUrl, { listeners: [{ address: '127.0.0.1', port }] }),
    (error) => {
      assert.ok(error instanceof CompatibilityError)
      assert.match(error.message, /ctx\.connection\.authenticatedUrl/)
      return true
    },
  )
  assert.deepEqual(missingAuthenticatedUrl.effects, [])
  await expectRefused(port)
})

test('fails activation before any effect when neither entry-URL seam exists', () => {
  const ctx = createFakeContext()
  ctx.connection = {}

  assert.throws(
    () => apply(ctx, { listeners: [{ address: '127.0.0.1', port: 3088 }] }),
    (error) => {
      assert.ok(error instanceof CompatibilityError)
      assert.equal(error.name, 'CompatibilityError')
      assert.equal(error.contract, 'ctx.connection.authenticatedUrl')
      assert.match(error.message, /ctx\.connection\.authenticatedUrl/)
      assert.match(error.message, /webserver\/entry-url/)
      assert.ok(error.message.includes(TESTED_DSH_RANGE))
      assert.ok(!error.message.includes(TOKEN), 'the compatibility error must not carry the token')
      return true
    },
  )
  assert.deepEqual(ctx.effects, [])
})

test('a configuration error wins over a missing Host contract', () => {
  const ctx = createFakeContext()
  ctx.webServer = {}

  assert.throws(
    () => apply(ctx, { listeners: [{ address: '0.0.0.0', port: 3088 }] }),
    (error) => {
      assert.ok(error instanceof ConfigError)
      assert.equal(error.field, 'listeners[0].address')
      return true
    },
  )
  assert.deepEqual(ctx.effects, [])
})

test('a Host compatibility failure wins over a missing TLS file', () => {
  const ctx = createFakeContext()
  ctx.connection = {}

  assert.throws(
    () =>
      apply(ctx, {
        listeners: [
          { address: '127.0.0.1', port: 3088, tls: { certFile, keyFile: missingKeyFile } },
        ],
      }),
    (error) => {
      assert.ok(error instanceof CompatibilityError)
      assert.match(error.message, /authenticatedUrl/)
      return true
    },
  )
  assert.deepEqual(ctx.effects, [])
})

test('logs a retrying listener, keeps the Host up and recovers without a restart', async () => {
  const [port, otherPort] = await freePorts(2)
  const blocker = createServer()
  await listen(blocker, '127.0.0.1', port)

  const stub = await startStubOrigin()
  /** @type {{ level: string, message: string }[]} */
  const entries = []
  const logger = {
    /** @param {string} message */
    info(message) {
      entries.push({ level: 'info', message })
    },
    /** @param {...unknown} args */
    warn(...args) {
      entries.push({ level: 'warn', message: String(args[0]) })
    },
    /** @param {string} message */
    error(message) {
      entries.push({ level: 'error', message })
    },
  }
  const ctx = createFakeContext({ origin: stub.origin, logger })

  try {
    apply(
      ctx,
      {
        listeners: [
          { address: '127.0.0.1', port },
          { address: '127.0.0.1', port: otherPort },
        ],
      },
      { retryBaseMs: 10, retryMaxMs: 20 },
    )
    assert.equal(ctx.effects.length, 1)

    await waitFor(
      () =>
        entries.some(
          (entry) =>
            entry.level === 'warn' &&
            entry.message.includes('retrying') &&
            entry.message.includes(`127.0.0.1:${port}`) &&
            entry.message.includes('EADDRINUSE'),
        ),
      'the retrying warning',
    )

    // The other listener keeps serving while the first one retries.
    const healthy = await waitForResponse(otherPort, 200)
    assert.equal(healthy.body, STUB_BODY)

    await closeQuietly(blocker)
    const recovered = await waitForResponse(port, 200)
    assert.equal(recovered.body, STUB_BODY)

    assert.ok(
      entries.some(
        (entry) =>
          entry.level === 'info' &&
          entry.message.includes(`127.0.0.1:${port}`) &&
          entry.message.includes('listening'),
      ),
      'reaching listening should be logged',
    )

    const text = entries.map((entry) => entry.message).join('\n')
    assert.ok(!text.includes(TOKEN), 'no log may carry the token')
    assert.ok(!/cookie/i.test(text), 'no log may carry a cookie')
  } finally {
    disposeEffects(ctx)
    await closeQuietly(blocker)
    await closeQuietly(stub.server)
  }
})

test('rejects an invalid allowlist before registering an effect', () => {
  const ctx = createFakeContext()

  for (const allow of [['localhost'], ['10.0.0.0/33'], ['fe80::1%en0'], []]) {
    assert.throws(
      () => apply(ctx, { listeners: [{ address: '127.0.0.1', port: 3088, allow }] }),
      (error) => {
        assert.ok(error instanceof ConfigError)
        assert.match(error.field, /^listeners\[0\]\.allow/)
        return true
      },
    )
  }
  assert.deepEqual(ctx.effects, [])
})

test('starts a listener with an allowlist and leaves a listener without one unrestricted', async () => {
  const [guardedPort, openPort] = await freePorts(2)
  const stub = await startStubOrigin()
  const ctx = createFakeContext({ origin: stub.origin })

  apply(ctx, {
    listeners: [
      { address: '127.0.0.1', port: guardedPort, allow: ['127.0.0.1'] },
      { address: '127.0.0.1', port: openPort },
    ],
  })

  try {
    for (const port of [guardedPort, openPort]) {
      const response = await get(port)
      assert.equal(response.status, 200)
      assert.equal(response.body, STUB_BODY)
    }
  } finally {
    disposeEffects(ctx)
    await closeQuietly(stub.server)
  }
})

test('disposal awaits an asynchronous status route disposer and stays idempotent', async () => {
  const [port] = await freePorts(1)
  const ctx = createFakeContext()
  /** @type {() => void} */
  let releaseRouteDisposal = () => {}
  let routeDisposals = 0
  const pendingRouteDisposal = new Promise((resolve) => {
    releaseRouteDisposal = resolve
  })

  ctx.connection.fetch = {
    register(route) {
      assert.equal(route.path, '/api/dsh-portal/status')
      return () => {
        routeDisposals += 1
        return pendingRouteDisposal
      }
    },
  }

  apply(ctx, { listeners: [{ address: '127.0.0.1', port }] })

  try {
    assert.equal(ctx.effects.length, 1)
    const first = ctx.effects[0].dispose()
    assert.equal(typeof first?.then, 'function', 'disposal should return a promise')
    const second = ctx.effects[0].dispose()
    assert.equal(second, first, 'repeated disposal must reuse the same promise')
    assert.equal(routeDisposals, 1, 'the status route disposer must run once')

    // The listeners must close even while the status route disposer is pending.
    await expectRefused(port)

    releaseRouteDisposal()
    await first
  } finally {
    releaseRouteDisposal()
    disposeEffects(ctx)
  }
})

/**
 * @param {() => boolean} predicate
 * @param {string} description
 * @param {number} [timeoutMs]
 * @returns {Promise<void>}
 */
async function waitFor(predicate, description, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await delay(5)
  }
  assert.fail(`timed out waiting for ${description}`)
}

/**
 * @param {number} port
 * @param {number} status
 * @param {number} [timeoutMs]
 * @returns {Promise<{ status: number | undefined, headers: import('node:http').IncomingHttpHeaders, body: string }>}
 */
async function waitForResponse(port, status, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  /** @type {unknown} */
  let last
  while (Date.now() < deadline) {
    try {
      const response = await get(port)
      if (response.status === status) return response
      last = new Error(`port ${port} answered ${response.status}`)
    } catch (error) {
      last = error
    }
    await delay(10)
  }
  throw last ?? new Error(`no response with status ${status} from port ${port}`)
}
