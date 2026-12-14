import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createServer as createHttpServer, request as httpRequest } from 'node:http'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createListenerSupervisor } from '../src/listener.js'

const BODY = 'supervised listener stub\n'

/**
 * @param {string} code
 * @param {string} message
 * @returns {NodeJS.ErrnoException}
 */
function errno(code, message) {
  return Object.assign(new Error(message), { code })
}

/**
 * Collect state-transition logs with their level, so a test can assert both
 * that a transition was logged and that it stayed informational or a warning.
 */
function createLogger() {
  /** @type {{ level: string, message: string }[]} */
  const entries = []
  return {
    entries,
    /** @param {string} message */
    info(message) {
      entries.push({ level: 'info', message })
    },
    /** @param {string} message */
    warn(message) {
      entries.push({ level: 'warn', message })
    },
    /** @param {string} message */
    error(message) {
      entries.push({ level: 'error', message })
    },
  }
}

/**
 * @returns {import('node:http').Server}
 */
function createStubServer() {
  return createHttpServer((request, response) => {
    response.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'content-length': Buffer.byteLength(BODY),
    })
    response.end(BODY)
  })
}

/**
 * A server that reports a scripted failure through the `error` event, so the
 * supervisor's failure paths can be exercised without a real socket.
 *
 * @param {NodeJS.ErrnoException} error
 * @returns {import('node:http').Server}
 */
function createFailingServer(error) {
  const server = new EventEmitter()
  // The supervisor only needs the server surface it actually calls.
  Object.assign(server, {
    listen() {
      queueMicrotask(() => server.emit('error', error))
    },
    close() {},
    closeAllConnections() {},
  })
  return /** @type {import('node:http').Server} */ (server)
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
 * Reserve `count` distinct loopback ports and release them.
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
      const probe = createHttpServer()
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
 * @param {number} port
 * @returns {Promise<string>}
 */
function get(port) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      { host: '127.0.0.1', port, path: '/', method: 'GET' },
      (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => {
          body += chunk
        })
        response.on('end', () => resolve(body))
      },
    )
    request.on('error', reject)
    request.end()
  })
}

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

test('retries a held port and reaches listening once it is released', async (t) => {
  const blocker = createHttpServer()
  const address = await listen(blocker, '127.0.0.1', 0)
  const port = address.port
  const logger = createLogger()

  const supervisor = createListenerSupervisor({
    listeners: [{ address: '127.0.0.1', port }],
    createServer: createStubServer,
    logger,
    retryBaseMs: 10,
    retryMaxMs: 20,
  })
  t.after(() => supervisor.close())
  t.after(() => closeQuietly(blocker))

  await waitFor(() => supervisor.status()[0].state === 'retrying', 'the retrying state')

  const snapshot = supervisor.status()[0]
  assert.equal(snapshot.address, '127.0.0.1')
  assert.equal(snapshot.port, port)
  assert.equal(snapshot.state, 'retrying')
  assert.equal(snapshot.lastError?.code, 'EADDRINUSE')
  assert.match(String(snapshot.lastError?.message), /EADDRINUSE/)

  assert.ok(
    logger.entries.some(
      (entry) =>
        entry.level === 'warn' &&
        entry.message.includes(`127.0.0.1:${port}`) &&
        entry.message.includes('EADDRINUSE') &&
        entry.message.includes('retrying'),
    ),
    'the first failure should log exactly the retrying transition',
  )

  await closeQuietly(blocker)
  await waitFor(() => supervisor.status()[0].state === 'listening', 'the listening state')

  assert.equal(await get(port), BODY)
  assert.equal(supervisor.status()[0].lastError?.code, 'EADDRINUSE')

  assert.ok(
    logger.entries.some(
      (entry) =>
        entry.level === 'info' &&
        entry.message.includes(`127.0.0.1:${port}`) &&
        entry.message.includes('listening'),
    ),
    'reaching listening should be logged',
  )
})

test('a non-retryable failure marks only that listener as failed', async (t) => {
  const [healthyPort] = await freePorts(1)
  const logger = createLogger()
  let attempts = 0

  const supervisor = createListenerSupervisor({
    listeners: [
      { address: '127.0.0.1', port: 1 },
      { address: '127.0.0.1', port: healthyPort },
    ],
    createServer: (listener) => {
      attempts += 1
      if (listener.port === 1) return createFailingServer(errno('EINVAL', 'invalid argument'))
      return createStubServer()
    },
    logger,
    retryBaseMs: 10,
    retryMaxMs: 20,
  })
  t.after(() => supervisor.close())

  await waitFor(() => supervisor.status()[0].state === 'failed', 'the failed state')
  await waitFor(() => supervisor.status()[1].state === 'listening', 'the healthy listener')

  const failed = supervisor.status()[0]
  assert.equal(failed.lastError?.code, 'EINVAL')
  assert.equal(attempts, 2, 'each listener should have had exactly one attempt')

  await delay(50)
  assert.equal(attempts, 2, 'a non-retryable failure must not schedule another attempt')
  assert.equal(await get(healthyPort), BODY)

  assert.ok(
    logger.entries.some(
      (entry) =>
        entry.level === 'error' &&
        entry.message.includes('127.0.0.1:1') &&
        entry.message.includes('EINVAL') &&
        entry.message.includes('failed'),
    ),
    'the failed transition should be logged with the error code',
  )
})

test('disposal during a retry clears the timer and closes the listener', async (t) => {
  const blocker = createHttpServer()
  const address = await listen(blocker, '127.0.0.1', 0)
  const port = address.port
  let attempts = 0

  const supervisor = createListenerSupervisor({
    listeners: [{ address: '127.0.0.1', port }],
    createServer: () => {
      attempts += 1
      return createStubServer()
    },
    retryBaseMs: 10,
    retryMaxMs: 20,
  })
  t.after(() => closeQuietly(blocker))

  await waitFor(() => supervisor.status()[0].state === 'retrying', 'the retrying state')
  assert.equal(attempts, 1)

  supervisor.close()
  assert.equal(supervisor.status()[0].state, 'closed')
  assert.equal(supervisor.status()[0].lastError?.code, 'EADDRINUSE')

  await delay(60)
  assert.equal(attempts, 1, 'closing must cancel the pending retry timer')

  // Disposal is idempotent.
  supervisor.close()
  assert.equal(supervisor.status()[0].state, 'closed')
})

test('backs off exponentially, caps the delay and resets after a success', async (t) => {
  const logger = createLogger()
  let attempt = 0

  const supervisor = createListenerSupervisor({
    listeners: [{ address: '127.0.0.1', port: 3088 }],
    createServer: () => {
      attempt += 1
      const current = attempt
      const server = new EventEmitter()
      Object.assign(server, {
        listen() {
          if (current === 2) {
            queueMicrotask(() => {
              server.emit('listening')
              setTimeout(() => server.emit('error', errno('EADDRINUSE', 'in use')), 5)
            })
            return
          }
          queueMicrotask(() => server.emit('error', errno('EADDRINUSE', 'in use')))
        },
        close() {},
        closeAllConnections() {},
      })
      return /** @type {import('node:http').Server} */ (server)
    },
    logger,
    retryBaseMs: 5,
    retryMaxMs: 12,
  })
  t.after(() => supervisor.close())

  const retries = () => logger.entries.filter((entry) => entry.message.includes('is retrying'))
  await waitFor(() => retries().length >= 4, 'four retry transitions')

  const delays = retries()
    .slice(0, 4)
    .map((entry) => Number.parseInt(/next attempt in (\d+) ms/.exec(entry.message)?.[1] ?? '', 10))
  assert.deepEqual(delays, [5, 5, 10, 12])
  assert.ok(
    logger.entries.some(
      (entry) => entry.level === 'info' && entry.message.includes('is listening'),
    ),
    'the successful attempt should log the listening state',
  )
})

test('the status snapshot exposes only the configured endpoint and last error', async () => {
  const supervisor = createListenerSupervisor({
    listeners: [{ address: '127.0.0.1', port: 3088, tls: { material: 'not exposed' } }],
    createServer: () => createFailingServer(errno('EINVAL', 'invalid argument')),
    retryBaseMs: 10,
    retryMaxMs: 20,
  })

  try {
    await waitFor(() => supervisor.status()[0].state === 'failed', 'the failed state')

    const snapshot = supervisor.status()
    assert.equal(snapshot.length, 1)
    assert.deepEqual(Object.keys(snapshot[0]).sort(), ['address', 'lastError', 'port', 'state'])
    assert.ok(!JSON.stringify(snapshot).includes('not exposed'))

    // A reader gets a copy and cannot mutate the supervisor's state.
    snapshot[0].state = 'listening'
    if (snapshot[0].lastError !== null) snapshot[0].lastError.message = 'mutated'
    assert.equal(supervisor.status()[0].state, 'failed')
    assert.notEqual(supervisor.status()[0].lastError?.message, 'mutated')
  } finally {
    supervisor.close()
  }

  assert.equal(supervisor.status()[0].state, 'closed')
})

test('the status snapshot copies each configured allowlist', async () => {
  const allow = ['127.0.0.1', 'fd7a:115c:a1e0::/48']
  const supervisor = createListenerSupervisor({
    listeners: [{ address: '127.0.0.1', port: 3088, allow }],
    createServer: () => createFailingServer(errno('EINVAL', 'invalid argument')),
    retryBaseMs: 10,
    retryMaxMs: 20,
  })

  try {
    await waitFor(() => supervisor.status()[0].state === 'failed', 'the failed state')

    const snapshot = supervisor.status()
    assert.deepEqual(snapshot[0].allow, allow)

    // The snapshot owns its array, so a reader cannot change the configuration
    // the supervisor will report next time.
    const copy = snapshot[0].allow
    assert.ok(copy)
    assert.notEqual(copy, allow)
    copy.push('10.0.0.0/8')
    assert.deepEqual(supervisor.status()[0].allow, allow)
    assert.ok(!JSON.stringify(supervisor.status()).includes('10.0.0.0/8'))
  } finally {
    supervisor.close()
  }
})
