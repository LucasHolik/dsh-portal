import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { CompatibilityError } from '../src/compat.js'
import { createCookieSession } from '../src/cookie.js'
import { apply } from '../src/index.js'
import { createUpgradeHandler } from '../src/upgrade.js'

/** Per-test timeout, generous enough for a slow machine. */
const TEST_TIMEOUT_MS = 10_000

const TOKEN = 'known-test-token-4f8c2'
const COOKIE_NAME = 'dsh_portal_session'
const WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const CLIENT_KEY = 'dGhlIHNhbXBsZSBub25jZQ=='
const CLIENT_ACCEPT = createHash('sha1').update(`${CLIENT_KEY}${WEBSOCKET_GUID}`).digest('base64')

/**
 * @typedef {object} UpgradeRecord
 * @property {string} url
 * @property {import('node:http').IncomingHttpHeaders} headers
 */

/**
 * @typedef {(request: import('node:http').IncomingMessage, socket: import('node:net').Socket, head: Buffer, state: OriginState) => void} OriginUpgradeHandler
 */

/**
 * @typedef {object} OriginState
 * @property {number} exchangeCount
 * @property {string | null} validCookie
 * @property {UpgradeRecord[]} upgrades
 * @property {import('node:net').Socket[]} sockets
 * @property {number} originCloses
 */

/**
 * @param {import('node:net').Server} server
 * @returns {Promise<void>}
 */
function closeQuietly(server) {
  server.closeAllConnections?.()
  return new Promise((resolve) => {
    server.close(() => resolve())
  })
}

/**
 * @param {import('node:net').Server} server
 * @param {string} host
 * @returns {Promise<import('node:net').AddressInfo>}
 */
function listen(server, host) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off('error', onError)
      reject(error)
    }
    server.once('error', onError)
    server.listen({ host, port: 0 }, () => {
      server.off('error', onError)
      resolve(/** @type {import('node:net').AddressInfo} */ (server.address()))
    })
  })
}

/** @returns {{ promise: Promise<void>, resolve: () => void }} */
function deferred() {
  /** @type {() => void} */
  let resolve
  const promise = new Promise((settle) => {
    resolve = /** @type {() => void} */ (settle)
  })
  return { promise, resolve }
}

/**
 * Accumulate every byte a socket receives and let a test wait for a pattern.
 * The handshake head is part of the accumulated bytes, so no data can be lost
 * between reading the response head and reading the first frames.
 *
 * @param {import('node:net').Socket} socket
 */
function trackBytes(socket) {
  let bytes = Buffer.alloc(0)
  /** @type {{ test: (buffer: Buffer) => boolean, settle: (buffer: Buffer) => void }[]} */
  const waiters = []

  socket.on('data', (chunk) => {
    bytes = Buffer.concat([bytes, chunk])
    for (let index = waiters.length - 1; index >= 0; index -= 1) {
      const waiter = waiters[index]
      if (!waiter.test(bytes)) continue
      waiters.splice(index, 1)
      waiter.settle(bytes)
    }
  })

  return {
    get bytes() {
      return bytes
    },
    /**
     * @param {(buffer: Buffer) => boolean} predicate
     * @param {number} [timeoutMs]
     * @returns {Promise<Buffer>}
     */
    waitFor(predicate, timeoutMs = 5000) {
      if (predicate(bytes)) return Promise.resolve(bytes)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const index = waiters.indexOf(waiter)
          if (index !== -1) waiters.splice(index, 1)
          reject(new Error('timed out waiting for bytes from the proxy'))
        }, timeoutMs)
        const waiter = {
          test: predicate,
          settle(buffer) {
            clearTimeout(timer)
            resolve(buffer)
          },
        }
        waiters.push(waiter)
      })
    },
  }
}

/**
 * @param {string} head
 * @returns {{ statusLine: string, status: number, headers: Record<string, string> }}
 */
function parseHead(head) {
  const [statusLine = '', ...lines] = head.split('\r\n')
  /** @type {Record<string, string>} */
  const headers = {}

  for (const line of lines) {
    const separator = line.indexOf(':')
    if (separator === -1) continue
    const name = line.slice(0, separator).trim().toLowerCase()
    const value = line.slice(separator + 1).trim()
    headers[name] = headers[name] === undefined ? value : `${headers[name]}, ${value}`
  }

  return { statusLine, status: Number.parseInt(statusLine.split(' ')[1] ?? '', 10), headers }
}

/**
 * Build a raw WebSocket handshake request, optionally with trailing bytes that
 * the client sends in the same write.
 *
 * @param {{ path?: string, headers?: Record<string, string>, trailing?: Buffer }} [options]
 * @returns {Buffer}
 */
function upgradeRequest({ path = '/rpc', headers = {}, trailing } = {}) {
  const lines = [
    `GET ${path} HTTP/1.1`,
    'Host: portal.test',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Key: ${CLIENT_KEY}`,
    'Sec-WebSocket-Version: 13',
    'Sec-WebSocket-Protocol: chat',
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
    '',
    '',
  ]
  const request = Buffer.from(lines.join('\r\n'))
  return trailing === undefined ? request : Buffer.concat([request, trailing])
}

/**
 * Open a WebSocket handshake through the proxy listener and return the parsed
 * response head plus the byte tracker for everything that follows.
 *
 * @param {number} port
 * @param {{ path?: string, headers?: Record<string, string>, trailing?: Buffer }} [options]
 */
async function openUpgrade(port, { path = '/rpc', headers = {}, trailing } = {}) {
  const socket = connect({ host: '127.0.0.1', port })
  const tracked = trackBytes(socket)
  const closed = new Promise((resolve) => socket.once('close', resolve))

  await once(socket, 'connect')

  socket.write(upgradeRequest({ path, headers, trailing }))

  const received = await tracked.waitFor((buffer) => buffer.includes('\r\n\r\n'))
  const headEnd = received.indexOf('\r\n\r\n')
  const head = parseHead(received.subarray(0, headEnd).toString('latin1'))
  const rest = received.subarray(headEnd + 4)

  return { socket, tracked, head, rest, closed }
}

/**
 * A small frame with a short payload. The relay never parses frames, so the
 * bytes only need to be distinguishable, but masking and opcode are kept
 * realistic.
 *
 * @param {string} text
 * @returns {Buffer}
 */
function clientFrame(text) {
  const payload = Buffer.from(text)
  const mask = Buffer.from([0x11, 0x22, 0x33, 0x44])
  const masked = Buffer.from(payload.map((byte, index) => byte ^ mask[index % 4]))
  return Buffer.concat([Buffer.from([0x81, 0x80 | payload.length]), mask, masked])
}

/**
 * @param {string} text
 * @returns {Buffer}
 */
function serverFrame(text) {
  const payload = Buffer.from(text)
  return Buffer.concat([Buffer.from([0x81, payload.length]), payload])
}

/**
 * Write a complete HTTP response on a raw socket, used by the origin stub to
 * refuse a handshake.
 *
 * @param {import('node:net').Socket} socket
 * @param {number} status
 * @param {string} reason
 * @param {Record<string, string | string[]>} headers
 * @param {string} body
 */
function writeRawResponse(socket, status, reason, headers, body) {
  const lines = [`HTTP/1.1 ${status} ${reason}`]
  for (const [name, value] of Object.entries(headers)) {
    for (const entry of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${entry}`)
  }
  lines.push(`content-length: ${Buffer.byteLength(body)}`, 'connection: close', '', body)
  socket.end(lines.join('\r\n'))
}

/**
 * Accept a handshake on the origin with the subprotocol the client offered.
 *
 * @param {import('node:net').Socket} socket
 * @param {import('node:http').IncomingMessage} request
 * @param {{ headers?: Record<string, string>, frame?: Buffer }} [options]
 */
function acceptUpgrade(socket, request, { headers = {}, frame } = {}) {
  const key = String(request.headers['sec-websocket-key'] ?? '')
  const accept = createHash('sha1').update(`${key}${WEBSOCKET_GUID}`).digest('base64')
  const offered = String(request.headers['sec-websocket-protocol'] ?? '')
  const protocol = offered.split(',')[0]?.trim()

  const lines = [
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${accept}`,
  ]
  if (protocol !== undefined && protocol.length > 0) {
    lines.push(`Sec-WebSocket-Protocol: ${protocol}`)
  }
  for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`)

  const head = `${lines.join('\r\n')}\r\n\r\n`
  socket.write(frame === undefined ? head : Buffer.concat([Buffer.from(head), frame]))
}

/**
 * Start a stub Host origin that answers the token exchange and delegates
 * upgrades to `onUpgrade`.
 *
 * @param {import('node:test').TestContext} t
 * @param {OriginUpgradeHandler} onUpgrade
 * @returns {Promise<{ origin: string, server: import('node:http').Server, state: OriginState }>}
 */
async function startOrigin(t, onUpgrade) {
  /** @type {OriginState} */
  const state = {
    exchangeCount: 0,
    validCookie: null,
    upgrades: [],
    sockets: [],
    originCloses: 0,
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://stub.invalid')

    if (url.pathname === '/exchange' && url.searchParams.has('token')) {
      state.exchangeCount += 1
      state.validCookie = `${COOKIE_NAME}=session-${state.exchangeCount}`
      response.writeHead(302, {
        location: './',
        'set-cookie': `${state.validCookie}; Path=/; HttpOnly; SameSite=Strict`,
      })
      response.end()
      return
    }

    request.resume()
    response.writeHead(426, { 'content-type': 'text/plain' })
    response.end('upgrade required')
  })

  server.on('upgrade', (request, socket, head) => {
    state.upgrades.push({ url: request.url ?? '', headers: request.headers })
    state.sockets.push(socket)
    // A real WebSocket server closes its side when the peer ends, so the stub
    // does the same rather than waiting half-open forever.
    socket.once('end', () => socket.end())
    socket.once('close', () => {
      state.originCloses += 1
    })
    onUpgrade(request, socket, head, state)
  })

  await listen(server, '127.0.0.1')
  t.after(async () => {
    for (const socket of state.sockets) socket.destroy()
    await closeQuietly(server)
  })

  const address = /** @type {import('node:net').AddressInfo} */ (server.address())
  return { origin: `http://127.0.0.1:${address.port}`, server, state }
}

/**
 * Start a listener that only relays upgrades, wired to a real cookie session
 * for `origin` unless a test supplies its own.
 *
 * @param {import('node:test').TestContext} t
 * @param {string} origin
 * @param {{ authorize: (headers: Record<string, string | string[] | undefined>) => Promise<Record<string, string | string[] | undefined>> }} [sessionOverride]
 */
async function startProxy(t, origin, sessionOverride) {
  const session =
    sessionOverride ??
    createCookieSession({
      origin,
      authenticatedUrl: (baseUrl) => `${baseUrl}/exchange?token=${TOKEN}`,
    })
  /** @type {import('node:net').Socket[]} */
  const connections = []
  /** @type {{ clientCloses: number }} */
  const stats = { clientCloses: 0 }
  const server = createServer((request, response) => {
    request.resume()
    response.writeHead(426, { 'content-type': 'text/plain' })
    response.end('upgrade required')
  })
  server.on('connection', (socket) => {
    connections.push(socket)
  })
  const relay = createUpgradeHandler({ origin, session })
  server.on('upgrade', (request, socket, head) => {
    socket.once('close', () => {
      stats.clientCloses += 1
    })
    relay.handler(request, socket, head)
  })
  await listen(server, '127.0.0.1')
  t.after(async () => {
    relay.close()
    await closeQuietly(server)
  })

  const address = /** @type {import('node:net').AddressInfo} */ (server.address())
  return { port: address.port, server, session, connections, stats }
}

/**
 * Start one listener through the plugin entry point and hand back its port and
 * an idempotent disposer, so a test can dispose it while a client is still
 * connected.
 *
 * @param {string} origin
 * @param {string[] | undefined} allow
 * @returns {Promise<{ port: number, dispose: () => void }>}
 */
async function startDisposableGuardedListener(origin, allow) {
  const [port] = await freePorts(1)

  /** @type {{ dispose: () => void }[]} */
  const effects = []
  const ctx = {
    webServer: { getOrigin: () => origin },
    connection: { authenticatedUrl: (baseUrl) => `${baseUrl}/exchange?token=${TOKEN}` },
    /**
     * @param {() => () => void} callback
     * @returns {() => void}
     */
    effect(callback) {
      const dispose = callback()
      effects.push({ dispose })
      return dispose
    },
  }

  const listener =
    allow === undefined ? { address: '127.0.0.1', port } : { address: '127.0.0.1', port, allow }
  apply(ctx, { listeners: [listener] })

  return {
    port,
    dispose() {
      for (const effect of effects.splice(0).reverse()) effect.dispose()
    },
  }
}

/**
 * Start one listener through the plugin entry point, so the per-listener
 * allowlist guard wraps the upgrade relay exactly as it does in the Host.
 * Disposal is registered with the test, which must finish before it runs.
 *
 * @param {import('node:test').TestContext} t
 * @param {string} origin
 * @param {string[] | undefined} allow
 * @returns {Promise<number>}
 */
async function startGuardedListener(t, origin, allow) {
  const listener = await startDisposableGuardedListener(origin, allow)
  t.after(listener.dispose)
  return listener.port
}

/**
 * @param {import('node:net').Server} server
 * @returns {Promise<number>}
 */
function connectionCount(server) {
  return new Promise((resolve, reject) => {
    server.getConnections((error, count) => {
      if (error) reject(error)
      else resolve(count)
    })
  })
}

/**
 * Wait for a server to stop counting connections, so a leaked upgraded socket
 * cannot hide behind a timing window.
 *
 * @param {import('node:net').Server} server
 */
async function waitForNoConnections(server) {
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    if ((await connectionCount(server)) === 0) return
    await delay(10)
  }
  assert.equal(await connectionCount(server), 0)
}

/**
 * Assert that a torn-down relay released both sockets exactly once, left the
 * listener registrations alone and removed its piping listeners.
 *
 * @param {{ state: OriginState, server: import('node:http').Server }} started
 * @param {{ server: import('node:http').Server, connections: import('node:net').Socket[], stats: { clientCloses: number } }} proxy
 */
async function assertTornDownExactlyOnce(started, proxy) {
  // A late second close signal would land inside this window.
  await delay(50)
  assert.equal(started.state.originCloses, 1, 'the origin socket was not closed exactly once')
  assert.equal(proxy.stats.clientCloses, 1, 'the client socket was not closed exactly once')
  assert.equal(proxy.server.listenerCount('upgrade'), 1)
  assert.equal(started.server.listenerCount('upgrade'), 1)
  for (const socket of proxy.connections) {
    assert.equal(socket.listenerCount('data'), 0, 'the relay left a data listener behind')
  }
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

/**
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
      const address = await listen(probe, '127.0.0.1')
      ports.push(address.port)
    }
    return ports
  } finally {
    await Promise.all(probes.map(closeQuietly))
  }
}

test('completes an upgrade with 101, rewrites the handshake and injects the owner cookie', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const started = await startOrigin(t, (request, socket) => {
    acceptUpgrade(socket, request, {
      headers: { 'sec-websocket-extensions': 'permessage-deflate' },
    })
  })
  const proxy = await startProxy(t, started.origin)

  const client = await openUpgrade(proxy.port, {
    path: '/rpc?channel=one',
    headers: {
      Origin: 'https://phone.example',
      Cookie: 'client=secret-client-value',
      'X-Custom': 'kept',
      'Keep-Alive': 'timeout=5',
      'Proxy-Connection': 'keep-alive',
      'Sec-WebSocket-Extensions': 'permessage-deflate',
    },
  })

  try {
    assert.equal(client.head.status, 101, client.head.statusLine)
    assert.equal(client.head.headers.upgrade, 'websocket')
    assert.match(client.head.headers.connection ?? '', /upgrade/i)
    assert.equal(client.head.headers['sec-websocket-accept'], CLIENT_ACCEPT)
    assert.equal(client.head.headers['sec-websocket-protocol'], 'chat')
    assert.equal(client.head.headers['sec-websocket-extensions'], 'permessage-deflate')

    assert.equal(started.state.upgrades.length, 1)
    const record = started.state.upgrades[0]
    assert.equal(record.url, '/rpc?channel=one')
    assert.equal(record.headers.host, new URL(started.origin).host)
    assert.equal(record.headers.origin, started.origin)
    assert.match(String(record.headers.cookie), /^dsh_portal_session=session-\d+$/)
    assert.ok(!String(record.headers.cookie).includes('client=secret-client-value'))
    assert.match(String(record.headers.connection), /upgrade/i)
    assert.equal(record.headers.upgrade, 'websocket')
    assert.equal(record.headers['sec-websocket-key'], CLIENT_KEY)
    assert.equal(record.headers['sec-websocket-version'], '13')
    assert.equal(record.headers['sec-websocket-protocol'], 'chat')
    assert.equal(record.headers['sec-websocket-extensions'], 'permessage-deflate')
    assert.equal(record.headers['x-custom'], 'kept')
    assert.equal(record.headers['keep-alive'], undefined)
    assert.equal(record.headers['proxy-connection'], undefined)

    const seen = JSON.stringify(record)
    assert.ok(!seen.includes(TOKEN))
    assert.ok(!seen.includes('secret-client-value'))
    assert.equal(started.state.exchangeCount, 1)
  } finally {
    client.socket.destroy()
    await client.closed
  }
})

test('relays frames in both directions without parsing them', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const outgoing = serverFrame('hello-from-origin')
  const incoming = clientFrame('hello-from-client')
  const originSawFrame = deferred()

  const started = await startOrigin(t, (request, socket, _head, state) => {
    let received = Buffer.alloc(0)
    socket.on('data', (chunk) => {
      received = Buffer.concat([received, chunk])
      if (received.includes(incoming)) originSawFrame.resolve()
    })
    acceptUpgrade(socket, request, { frame: outgoing })
  })
  const proxy = await startProxy(t, started.origin)
  const client = await openUpgrade(proxy.port)

  try {
    await withTimeout(
      client.tracked.waitFor((buffer) => buffer.includes(outgoing)),
      5000,
      'the client did not receive the origin frame',
    )
    client.socket.write(incoming)
    await withTimeout(originSawFrame.promise, 5000, 'the origin did not receive the client frame')
    assert.ok(client.tracked.bytes.includes(outgoing))
  } finally {
    client.socket.destroy()
    await client.closed
  }
})

test('passes bytes that arrive with the handshake in both directions', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const outgoing = serverFrame('origin-head-frame')
  const incoming = clientFrame('client-head-frame')
  const originSawFrame = deferred()

  const started = await startOrigin(t, (request, socket) => {
    let received = Buffer.alloc(0)
    socket.on('data', (chunk) => {
      received = Buffer.concat([received, chunk])
      if (received.includes(incoming)) originSawFrame.resolve()
    })
    acceptUpgrade(socket, request, { frame: outgoing })
  })
  const proxy = await startProxy(t, started.origin)

  // The frame follows the request headers in the same write, so Node delivers
  // it in the server's `head` buffer rather than as socket data.
  const client = await openUpgrade(proxy.port, { trailing: incoming })

  try {
    await withTimeout(
      client.tracked.waitFor((buffer) => buffer.includes(outgoing)),
      5000,
      'the client did not receive the frame buffered with the 101',
    )
    await withTimeout(
      originSawFrame.promise,
      5000,
      'the origin did not receive the frame buffered with the handshake',
    )
  } finally {
    client.socket.destroy()
    await client.closed
  }
})

test('tears both sockets down when the client closes', { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const originClosed = deferred()
  const started = await startOrigin(t, (request, socket) => {
    socket.once('close', () => originClosed.resolve())
    acceptUpgrade(socket, request)
  })
  const proxy = await startProxy(t, started.origin)
  const client = await openUpgrade(proxy.port)

  client.socket.destroy()

  await withTimeout(client.closed, 5000, 'the client socket did not close')
  await withTimeout(originClosed.promise, 5000, 'the origin socket did not close')
  await waitForNoConnections(proxy.server)
  await waitForNoConnections(started.server)

  // Teardown is guarded: a second close signal must not tear anything down
  // again or leave a listener behind on the listener server.
  await assertTornDownExactlyOnce(started, proxy)
})

test('tears both sockets down when the origin closes', { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const originClosed = deferred()
  const started = await startOrigin(t, (request, socket) => {
    socket.once('close', () => originClosed.resolve())
    acceptUpgrade(socket, request)
    socket.end()
  })
  const proxy = await startProxy(t, started.origin)
  const client = await openUpgrade(proxy.port)

  await withTimeout(client.closed, 5000, 'the client socket did not close')
  await withTimeout(originClosed.promise, 5000, 'the origin socket did not close')
  await waitForNoConnections(proxy.server)
  await waitForNoConnections(started.server)
  await assertTornDownExactlyOnce(started, proxy)
})

test('tears both sockets down when the origin resets the connection', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const originReset = deferred()
  const started = await startOrigin(t, (request, socket) => {
    socket.on('data', () => {
      if (socket.destroyed) return
      socket.resetAndDestroy()
      originReset.resolve()
    })
    acceptUpgrade(socket, request)
  })
  const proxy = await startProxy(t, started.origin)
  const client = await openUpgrade(proxy.port)

  client.socket.write(clientFrame('trigger-a-reset'))

  await withTimeout(originReset.promise, 5000, 'the origin did not reset the connection')
  await withTimeout(client.closed, 5000, 'the client socket did not close after the reset')
  await waitForNoConnections(proxy.server)
  await waitForNoConnections(started.server)
  await assertTornDownExactlyOnce(started, proxy)
})

test('tears both sockets down when the client resets the connection', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const originClosed = deferred()
  const started = await startOrigin(t, (request, socket) => {
    socket.once('close', () => originClosed.resolve())
    acceptUpgrade(socket, request)
  })
  const proxy = await startProxy(t, started.origin)
  const client = await openUpgrade(proxy.port)

  client.socket.resetAndDestroy()

  await withTimeout(client.closed, 5000, 'the client socket did not close after the reset')
  await withTimeout(originClosed.promise, 5000, 'the origin socket did not close after the reset')
  await waitForNoConnections(proxy.server)
  await waitForNoConnections(started.server)
  await assertTornDownExactlyOnce(started, proxy)
})

test('passes a refused handshake back to the client and closes the socket', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const started = await startOrigin(t, (_request, socket) => {
    writeRawResponse(
      socket,
      404,
      'Not Found',
      { 'content-type': 'text/plain', 'x-refusal': 'no-such-channel' },
      'not found',
    )
  })
  const proxy = await startProxy(t, started.origin)

  const client = await openUpgrade(proxy.port, { path: '/missing' })

  await client.tracked.waitFor((buffer) => buffer.includes('not found'))
  assert.equal(client.head.status, 404, client.head.statusLine)
  assert.equal(client.head.headers['content-type'], 'text/plain')
  assert.equal(client.head.headers['x-refusal'], 'no-such-channel')

  await withTimeout(client.closed, 5000, 'the client socket did not close after the refusal')
  await waitForNoConnections(proxy.server)
  await waitForNoConnections(started.server)
})

test('does not leave a client reset after a refused handshake unhandled', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const started = await startOrigin(t, (_request, socket) => {
    writeRawResponse(socket, 404, 'Not Found', { 'content-type': 'text/plain' }, 'not found')
  })
  const proxy = await startProxy(t, started.origin)

  const client = await openUpgrade(proxy.port, { path: '/missing' })
  await client.tracked.waitFor((buffer) => buffer.includes('not found'))
  assert.equal(client.head.status, 404, client.head.statusLine)

  // Node removes its own socket error listener when it emits `upgrade`, so the
  // relay must keep one attached after the refusal has been relayed.
  client.socket.resetAndDestroy()

  await withTimeout(client.closed, 5000, 'the client socket did not close after the reset')
  await waitForNoConnections(proxy.server)
  await waitForNoConnections(started.server)
  // Give a late unhandled error the chance to surface before the test ends.
  await delay(50)
  assert.equal(proxy.stats.clientCloses, 1)
  assert.equal(started.state.originCloses, 1)
})

test('answers 503 when the resolver reports a compatibility failure', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const started = await startOrigin(t, (request, socket) => {
    acceptUpgrade(socket, request)
  })
  const session = createCookieSession({
    origin: started.origin,
    authenticatedUrl: async () => {
      await Promise.resolve()
      throw new CompatibilityError('webserver/entry-url', 'did not provide a non-empty entry URL')
    },
  })
  const proxy = await startProxy(t, started.origin, session)

  const client = await openUpgrade(proxy.port)

  await client.tracked.waitFor((buffer) => buffer.includes('owner cookie is unavailable'))
  assert.equal(client.head.status, 503, client.head.statusLine)
  assert.ok(!client.head.statusLine.includes(TOKEN))
  assert.ok(!client.tracked.bytes.toString('latin1').includes(TOKEN))

  await withTimeout(client.closed, 5000, 'the client socket did not close after the cookie failure')
  await waitForNoConnections(proxy.server)
  assert.equal(started.state.upgrades.length, 0)
})

test('answers 502 when the origin is unreachable', { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const started = await startOrigin(t, (request, socket) => {
    acceptUpgrade(socket, request)
  })
  const proxy = await startProxy(t, started.origin)

  // Warm the owner cookie before the origin disappears, so the failure is the
  // dial and not the token exchange.
  await proxy.session.getCookieHeader()
  await closeQuietly(started.server)

  const client = await openUpgrade(proxy.port)

  await client.tracked.waitFor((buffer) => buffer.includes('origin is unreachable'))
  assert.equal(client.head.status, 502, client.head.statusLine)
  assert.ok(!client.head.statusLine.includes(TOKEN))
  assert.ok(!client.tracked.bytes.toString('latin1').includes(TOKEN))

  await withTimeout(client.closed, 5000, 'the client socket did not close after the dial failure')
  await waitForNoConnections(proxy.server)
})

test('does not leave a client reset after a dial failure unhandled', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const started = await startOrigin(t, (request, socket) => {
    acceptUpgrade(socket, request)
  })
  const proxy = await startProxy(t, started.origin)

  // Warm the owner cookie before the origin disappears, so the failure is the
  // dial and not the token exchange.
  await proxy.session.getCookieHeader()
  await closeQuietly(started.server)

  const client = await openUpgrade(proxy.port)
  await client.tracked.waitFor((buffer) => buffer.includes('origin is unreachable'))
  assert.equal(client.head.status, 502, client.head.statusLine)

  client.socket.resetAndDestroy()

  await withTimeout(client.closed, 5000, 'the client socket did not close after the reset')
  await waitForNoConnections(proxy.server)
  await delay(50)
  assert.equal(proxy.stats.clientCloses, 1)
})

test('never dials the origin when the client half-closes while the session is pending', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const authorizeStarted = deferred()
  const releaseAuthorize = deferred()
  const session = {
    async authorize(headers) {
      authorizeStarted.resolve()
      await releaseAuthorize.promise
      return headers
    },
  }
  const started = await startOrigin(t, (request, socket) => {
    acceptUpgrade(socket, request)
  })
  const proxy = await startProxy(t, started.origin, session)

  const socket = connect({ host: '127.0.0.1', port: proxy.port })
  const closed = new Promise((resolve) => socket.once('close', resolve))
  await once(socket, 'connect')
  socket.write(upgradeRequest())

  await withTimeout(authorizeStarted.promise, 5000, 'the session was not consulted')
  const proxySocket = proxy.connections.at(-1)
  assert.ok(proxySocket, 'the proxy did not accept the connection')

  // Half-close while `authorize` is still pending, so the abort lands before
  // the socket has any not-yet-created outbound request to destroy.
  socket.end()
  await withTimeout(once(proxySocket, 'end'), 5000, 'the proxy did not see the client end')

  releaseAuthorize.resolve()

  await withTimeout(closed, 5000, 'the client socket was not released')
  await delay(50)
  assert.equal(started.state.upgrades.length, 0, 'the proxied handshake was dialled')
  await waitForNoConnections(proxy.server)
  await waitForNoConnections(started.server)
  assert.equal(proxy.stats.clientCloses, 1)
})

test('releases the origin socket when the client aborts during the dial', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const originSawHandshake = deferred()
  const originClosed = deferred()
  const started = await startOrigin(t, (request, socket) => {
    socket.once('close', () => originClosed.resolve())
    originSawHandshake.resolve()
  })
  const proxy = await startProxy(t, started.origin)

  const socket = connect({ host: '127.0.0.1', port: proxy.port })
  const closed = new Promise((resolve) => socket.once('close', resolve))
  await once(socket, 'connect')
  socket.write(upgradeRequest())

  await withTimeout(originSawHandshake.promise, 5000, 'the origin was not dialled')
  socket.end()

  await withTimeout(closed, 5000, 'the client socket was not released')
  await withTimeout(originClosed.promise, 5000, 'the origin socket was left open')
  await waitForNoConnections(proxy.server)
  await waitForNoConnections(started.server)
  assert.equal(proxy.stats.clientCloses, 1)
  assert.equal(started.state.originCloses, 1)
})

test('wires the relay onto each configured listener', { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const started = await startOrigin(t, (request, socket) => {
    acceptUpgrade(socket, request)
  })
  const [port] = await freePorts(1)

  /** @type {{ name: string | undefined, dispose: () => void }[]} */
  const effects = []
  const ctx = {
    webServer: { getOrigin: () => started.origin },
    connection: { authenticatedUrl: (url) => `${url}/exchange?token=${TOKEN}` },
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

  apply(ctx, { listeners: [{ address: '127.0.0.1', port }] })
  assert.equal(effects.length, 1)
  assert.equal(effects[0].name, 'dsh-portal.listeners')

  const client = await openUpgrade(port)
  try {
    assert.equal(client.head.status, 101, client.head.statusLine)
    assert.equal(started.state.upgrades.length, 1)

    // Disposing the plugin must release an upgrade that is still live, since
    // the HTTP server no longer tracks that socket.
    for (const effect of effects.splice(0).reverse()) effect.dispose()
    await withTimeout(client.closed, 5000, 'disposal did not close the upgrade')
  } finally {
    client.socket.destroy()
    for (const effect of effects.splice(0).reverse()) effect.dispose()
  }
})

test('denies an upgrade outside the allowlist with a raw 403 and no origin handshake', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const started = await startOrigin(t, (request, socket) => {
    acceptUpgrade(socket, request)
  })
  const port = await startGuardedListener(t, started.origin, ['127.0.0.2'])

  const client = await openUpgrade(port)
  await client.tracked.waitFor((buffer) => buffer.includes('address not allowed'))

  assert.equal(client.head.status, 403, client.head.statusLine)
  assert.match(client.head.headers['content-type'] ?? '', /^text\/plain/)
  assert.ok(!client.tracked.bytes.toString('latin1').includes(TOKEN))

  await withTimeout(client.closed, 5000, 'the client socket did not close after the 403')
  await delay(50)
  assert.equal(started.state.upgrades.length, 0, 'the origin handshake was dialled')
  assert.equal(started.state.exchangeCount, 0, 'the denied handshake started a token exchange')
  await waitForNoConnections(started.server)
})

test('answers a denied half-open upgrade with a raw 403 and closes the server side', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const started = await startOrigin(t, (request, socket) => {
    acceptUpgrade(socket, request)
  })
  const port = await startGuardedListener(t, started.origin, ['127.0.0.2'])

  // The client keeps its own writable end open after the refusal, which is the
  // shape that made the denial hold a server-side handle for the rest of the
  // process. The deterministic signal that the listener released its side is
  // the FIN: `end` arrives without writing a probe byte, which a destroyed
  // socket may answer with either a reset or a normal FIN.
  const socket = connect({ host: '127.0.0.1', port, allowHalfOpen: true })
  const tracked = trackBytes(socket)
  socket.on('error', () => {})
  const ended = once(socket, 'end')
  t.after(() => socket.destroy())
  await once(socket, 'connect')

  socket.write(upgradeRequest())
  const received = await tracked.waitFor((buffer) => buffer.includes('address not allowed'))
  assert.match(received.toString('latin1'), /^HTTP\/1\.1 403 Forbidden/)
  assert.equal(socket.destroyed, false, 'the half-open client should still be connected')

  await withTimeout(ended, 2000, 'the listener did not close its side of the denied upgrade')
  assert.equal(socket.destroyed, false, 'a half-open client stays connected after the server FIN')

  await delay(50)
  assert.equal(started.state.upgrades.length, 0, 'the origin handshake was dialled')
  assert.equal(started.state.exchangeCount, 0, 'the denied handshake started a token exchange')
})

test('does not leave a client reset after a denied upgrade unhandled', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const started = await startOrigin(t, (request, socket) => {
    acceptUpgrade(socket, request)
  })
  const port = await startGuardedListener(t, started.origin, ['127.0.0.2'])

  const client = await openUpgrade(port)
  await client.tracked.waitFor((buffer) => buffer.includes('address not allowed'))
  assert.equal(client.head.status, 403, client.head.statusLine)

  // Node removes its own socket error listener when it emits `upgrade`, so the
  // guard must keep one attached until the socket closes.
  client.socket.resetAndDestroy()

  await withTimeout(client.closed, 5000, 'the client socket did not close after the reset')
  // Give a late unhandled error the chance to surface before the test ends.
  await delay(50)
  assert.equal(started.state.upgrades.length, 0, 'the origin handshake was dialled')
})

test('allows an upgrade from a loopback client inside the allowlist', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const started = await startOrigin(t, (request, socket) => {
    acceptUpgrade(socket, request)
  })
  const port = await startGuardedListener(t, started.origin, ['127.0.0.1'])

  const client = await openUpgrade(port)
  try {
    assert.equal(client.head.status, 101, client.head.statusLine)
    assert.equal(started.state.upgrades.length, 1)
  } finally {
    client.socket.destroy()
    await client.closed
  }
})
