import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer, request as httpRequest } from 'node:http'
import { connect } from 'node:net'
import test from 'node:test'
import { gzipSync } from 'node:zlib'
import { CompatibilityError } from '../src/compat.js'
import { createCookieSession } from '../src/cookie.js'
import { apply } from '../src/index.js'
import { createProxyHandler } from '../src/proxy.js'

/** Per-test timeout, generous enough for a slow machine. */
const TEST_TIMEOUT_MS = 10_000

const TOKEN = 'known-test-token-4f8c2'
const COOKIE_NAME = 'dsh_portal_session'

/**
 * @typedef {object} RequestRecord
 * @property {string} method
 * @property {string} url
 * @property {import('node:http').IncomingHttpHeaders} headers
 */

/**
 * @typedef {object} OriginState
 * @property {RequestRecord[]} requests
 * @property {number} exchangeCount
 * @property {string | null} validCookie
 * @property {boolean} rejectAll
 * @property {boolean} failExchange
 */

/**
 * @typedef {(request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse, record: RequestRecord, state: OriginState) => void} OriginHandler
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

/**
 * Start a real stub Host origin. `/exchange` mimics the token login and sets
 * the owner cookie; every other route is refused with 401 unless the expected
 * cookie is present, then handed to `handler`.
 *
 * @param {import('node:test').TestContext} t
 * @param {OriginHandler} handler
 * @param {{ host?: string, protect?: boolean }} [options]
 * @returns {Promise<{ origin: string, port: number, server: import('node:http').Server, state: OriginState }>}
 */
async function startOrigin(t, handler, { host = '127.0.0.1', protect = true } = {}) {
  /** @type {OriginState} */
  const state = {
    requests: [],
    exchangeCount: 0,
    validCookie: null,
    rejectAll: false,
    failExchange: false,
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://stub.invalid')

    if (url.pathname === '/exchange' && url.searchParams.has('token')) {
      state.exchangeCount += 1
      if (state.failExchange) {
        response.writeHead(500, { 'content-type': 'text/plain' })
        response.end('exchange failed')
        return
      }
      state.validCookie = `${COOKIE_NAME}=session-${state.exchangeCount}`
      response.writeHead(302, {
        location: './',
        'set-cookie': `${state.validCookie}; Path=/; HttpOnly; SameSite=Strict`,
      })
      response.end()
      return
    }

    /** @type {RequestRecord} */
    const record = {
      method: request.method ?? '',
      url: request.url ?? '',
      headers: request.headers,
    }
    state.requests.push(record)

    if (state.rejectAll || (protect && request.headers.cookie !== state.validCookie)) {
      request.resume()
      response.writeHead(401, { 'content-type': 'text/plain' })
      response.end('unauthorized')
      return
    }

    handler(request, response, record, state)
  })

  await listen(server, host)
  t.after(() => closeQuietly(server))

  const address = /** @type {import('node:net').AddressInfo} */ (server.address())
  const authority = host.includes(':') ? `[${host}]` : host
  return {
    origin: `http://${authority}:${address.port}`,
    port: address.port,
    server,
    state,
  }
}

/**
 * Start a proxy listener on a fresh loopback port, wired to a real cookie
 * session for `origin`.
 *
 * @param {import('node:test').TestContext} t
 * @param {string} origin
 * @param {ReturnType<typeof createCookieSession>} [sessionOverride]
 * @returns {Promise<{ port: number, server: import('node:http').Server, session: ReturnType<typeof createCookieSession> }>}
 */
async function startProxy(t, origin, sessionOverride) {
  const session =
    sessionOverride ??
    createCookieSession({
      origin,
      authenticatedUrl: (baseUrl) => `${baseUrl}/exchange?token=${TOKEN}`,
    })
  const server = createServer(createProxyHandler({ origin, session }))
  await listen(server, '127.0.0.1')
  t.after(() => closeQuietly(server))

  const address = /** @type {import('node:net').AddressInfo} */ (server.address())
  return { port: address.port, server, session }
}

/**
 * Start one listener through the plugin entry point, so the source-address
 * guard is wired exactly as the Host wires it, and dispose it after the test.
 *
 * @param {import('node:test').TestContext} t
 * @param {string} origin
 * @param {string[] | undefined} allow
 * @returns {Promise<number>}
 */
async function startGuardedListener(t, origin, allow) {
  const probe = createServer()
  const address = await listen(probe, '127.0.0.1')
  await closeQuietly(probe)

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
    allow === undefined
      ? { address: '127.0.0.1', port: address.port }
      : { address: '127.0.0.1', port: address.port, allow }
  apply(ctx, { listeners: [listener] })

  t.after(() => {
    for (const effect of effects.splice(0).reverse()) effect.dispose()
  })
  return address.port
}

/**
 * Send one buffered request through the proxy.
 *
 * @param {number} port
 * @param {{ method?: string, path?: string, headers?: Record<string, string>, body?: string | Buffer, agent?: boolean }} [options]
 * @returns {Promise<{ status: number | undefined, statusMessage: string | undefined, headers: import('node:http').IncomingHttpHeaders, body: Buffer }>}
 */
function requestProxy(
  port,
  { method = 'GET', path = '/', headers = {}, body, agent = false } = {},
) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      { host: '127.0.0.1', port, method, path, headers, agent },
      (response) => {
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('error', reject)
        response.on('end', () => {
          resolve({
            status: response.statusCode,
            statusMessage: response.statusMessage,
            headers: response.headers,
            body: Buffer.concat(chunks),
          })
        })
      },
    )
    request.on('error', reject)
    if (body === undefined) request.end()
    else request.end(body)
  })
}

/**
 * Write a raw HTTP request over a socket and collect the raw response. Used
 * where the Node client would normalise a request line the test wants to send
 * verbatim.
 *
 * @param {number} port
 * @param {string} text
 * @returns {Promise<{ statusLine: string, raw: string }>}
 */
function rawRequest(port, text) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port })
    /** @type {Buffer[]} */
    const chunks = []
    socket.on('connect', () => socket.write(text))
    socket.on('data', (chunk) => chunks.push(chunk))
    socket.on('error', reject)
    socket.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      resolve({ statusLine: raw.split('\r\n')[0] ?? '', raw })
    })
  })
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
 * Echo the request headers back as JSON.
 *
 * @type {OriginHandler}
 */
function echoHeaders(request, response) {
  const payload = JSON.stringify({
    method: request.method,
    url: request.url,
    headers: request.headers,
  })
  response.writeHead(200, {
    'content-type': 'application/json',
    'content-length': String(Buffer.byteLength(payload)),
  })
  response.end(payload)
}

test('forwards every method with status, path, query and body intact', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const { origin } = await startOrigin(t, (request, response, record) => {
    /** @type {Buffer[]} */
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () => {
      const body = Buffer.concat(chunks)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({
          method: record.method,
          url: record.url,
          body: body.toString('utf8'),
          length: body.length,
        }),
      )
    })
  })
  const proxy = await startProxy(t, origin)

  const cases = [
    { method: 'GET', path: '/one?x=1&y=two' },
    { method: 'HEAD', path: '/head?q=9' },
    { method: 'POST', path: '/post?p=1', body: 'post-body' },
    { method: 'PUT', path: '/put', body: 'put-body' },
    { method: 'PATCH', path: '/patch?z=last', body: 'patch-body' },
    { method: 'DELETE', path: '/delete', body: 'delete-body' },
    { method: 'OPTIONS', path: '/options?a=b' },
  ]

  for (const entry of cases) {
    const headers =
      entry.body === undefined
        ? {}
        : {
            'content-type': 'text/plain; charset=utf-8',
            'content-length': String(Buffer.byteLength(entry.body)),
          }
    const response = await requestProxy(proxy.port, {
      method: entry.method,
      path: entry.path,
      headers,
      body: entry.body,
    })

    assert.equal(response.status, 200, `${entry.method} status`)

    if (entry.method === 'HEAD') {
      assert.equal(response.body.length, 0, 'HEAD must not receive a body')
      assert.equal(response.headers['content-type'], 'application/json')
      continue
    }

    assert.deepEqual(JSON.parse(response.body.toString('utf8')), {
      method: entry.method,
      url: entry.path,
      body: entry.body ?? '',
      length: entry.body === undefined ? 0 : Buffer.byteLength(entry.body),
    })
  }
})

test('rewrites Host and Origin while preserving end-to-end headers', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const { origin } = await startOrigin(t, echoHeaders)
  const proxy = await startProxy(t, origin)

  const response = await requestProxy(proxy.port, {
    path: '/headers?x=1',
    headers: {
      host: 'evil.example',
      origin: 'https://evil.example',
      'x-custom': 'kept',
      accept: 'text/plain',
      'accept-encoding': 'identity',
      'if-none-match': '"etag"',
      range: 'bytes=0-1',
    },
  })

  const seen = JSON.parse(response.body.toString('utf8'))
  assert.equal(seen.method, 'GET')
  assert.equal(seen.url, '/headers?x=1')
  assert.equal(seen.headers.host, new URL(origin).host)
  assert.equal(seen.headers.origin, origin)
  assert.equal(seen.headers['x-custom'], 'kept')
  assert.equal(seen.headers.accept, 'text/plain')
  assert.equal(seen.headers['accept-encoding'], 'identity')
  assert.equal(seen.headers['if-none-match'], '"etag"')
  assert.equal(seen.headers.range, 'bytes=0-1')
  assert.match(String(seen.headers.cookie), /^dsh_portal_session=session-\d+$/)
})

test('drops hop-by-hop headers and headers named by Connection', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const { origin, state } = await startOrigin(t, echoHeaders)
  const proxy = await startProxy(t, origin)

  const response = await rawRequest(
    proxy.port,
    'GET /hop HTTP/1.1\r\n' +
      'Host: evil.example\r\n' +
      'Connection: x-remove-me, close\r\n' +
      'X-Remove-Me: gone\r\n' +
      'Keep-Alive: timeout=5\r\n' +
      'Proxy-Authorization: Basic abc\r\n' +
      'Proxy-Authenticate: Basic\r\n' +
      'TE: trailers\r\n' +
      'Trailer: x-trailer\r\n' +
      'Upgrade: h2c\r\n' +
      'X-Kept: yes\r\n' +
      '\r\n',
  )

  assert.match(response.statusLine, / 200 /)
  const raw = response.raw.slice(response.raw.indexOf('\r\n\r\n') + 4)
  const seen = JSON.parse(raw).headers

  assert.equal(seen['x-kept'], 'yes')
  assert.equal(seen.connection, 'close')
  for (const name of [
    'keep-alive',
    'proxy-authorization',
    'proxy-authenticate',
    'te',
    'trailer',
    'upgrade',
    'x-remove-me',
  ]) {
    assert.equal(seen[name], undefined, `${name} must not be forwarded`)
  }
  assert.equal(state.requests.length, 1)
})

test('drops the de facto Proxy-Connection header on the HTTP request path', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const { origin, state } = await startOrigin(t, echoHeaders)
  const proxy = await startProxy(t, origin)

  const response = await rawRequest(
    proxy.port,
    'GET /proxy-connection HTTP/1.1\r\n' +
      'Host: evil.example\r\n' +
      'Connection: close\r\n' +
      'Proxy-Connection: keep-alive\r\n' +
      'X-End-To-End: kept\r\n' +
      '\r\n',
  )

  assert.match(response.statusLine, / 200 /)
  const raw = response.raw.slice(response.raw.indexOf('\r\n\r\n') + 4)
  const seen = JSON.parse(raw).headers

  assert.equal(seen['proxy-connection'], undefined)
  assert.equal(seen['x-end-to-end'], 'kept')
  assert.equal(state.requests.length, 1)
})

test('an absolute-form request line cannot redirect the dial target', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const { origin } = await startOrigin(t, echoHeaders)
  const proxy = await startProxy(t, origin)

  const response = await rawRequest(
    proxy.port,
    'GET http://evil.example/absolute?x=1 HTTP/1.1\r\n' +
      'Host: evil.example\r\n' +
      'Connection: close\r\n' +
      '\r\n',
  )

  assert.match(response.statusLine, / 200 /)
  const body = response.raw.slice(response.raw.indexOf('\r\n\r\n') + 4)
  const seen = JSON.parse(body.slice(body.indexOf('{')))
  assert.equal(seen.url, '/absolute?x=1')
  assert.equal(seen.headers.host, new URL(origin).host)
})

test('streams the request body without waiting for the client to finish', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const firstChunkArrived = deferred()

  const { origin } = await startOrigin(t, (request, response) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk) => {
      body += chunk
      firstChunkArrived.resolve()
    })
    request.on('end', () => {
      response.writeHead(200, { 'content-type': 'text/plain' })
      response.end(body)
    })
  })
  const proxy = await startProxy(t, origin)

  /** @type {import('node:http').ClientRequest} */
  let clientRequest
  const responsePromise = new Promise((resolve, reject) => {
    clientRequest = httpRequest(
      { host: '127.0.0.1', port: proxy.port, method: 'POST', path: '/upload', agent: false },
      (response) => {
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('error', reject)
        response.on('end', () => resolve(Buffer.concat(chunks)))
      },
    )
    clientRequest.on('error', reject)
    clientRequest.write('first-part')
  })

  await withTimeout(
    firstChunkArrived.promise,
    5000,
    'the origin did not receive the first chunk while the client was still sending',
  )

  // The rest of the body is sent only after the origin proved it saw an
  // earlier chunk, so a buffering proxy could not pass this test.
  clientRequest.end('second-part')

  const body = await responsePromise
  assert.equal(body.toString('utf8'), 'first-partsecond-part')
})

test('streams the response to the client before the origin ends', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const clientSawFirstChunk = deferred()
  const releaseOrigin = deferred()

  const { origin } = await startOrigin(t, async (request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.write('first-part')
    await releaseOrigin.promise
    response.end('second-part')
  })
  const proxy = await startProxy(t, origin)

  let body = ''
  const responsePromise = new Promise((resolve, reject) => {
    const request = httpRequest(
      { host: '127.0.0.1', port: proxy.port, path: '/stream', agent: false },
      (response) => {
        response.setEncoding('utf8')
        response.on('data', (chunk) => {
          body += chunk
          if (body.includes('first-part')) clientSawFirstChunk.resolve()
        })
        response.on('error', reject)
        response.on('end', () => resolve(response.statusCode))
      },
    )
    request.on('error', reject)
    request.end()
  })

  await withTimeout(
    clientSawFirstChunk.promise,
    5000,
    'the client did not receive the first chunk before the origin ended',
  )
  releaseOrigin.resolve()

  assert.equal(await responsePromise, 200)
  assert.equal(body, 'first-partsecond-part')
})

test('delivers text/event-stream events incrementally with no added encoding', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const clientSawFirstEvent = deferred()
  const releaseOrigin = deferred()

  const { origin } = await startOrigin(t, async (request, response) => {
    response.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
    })
    response.write('data: one\n\n')
    await releaseOrigin.promise
    response.write('data: two\n\n')
    response.end()
  })
  const proxy = await startProxy(t, origin)

  let body = ''
  /** @type {import('node:http').IncomingHttpHeaders} */
  let headers = {}
  const responsePromise = new Promise((resolve, reject) => {
    const request = httpRequest(
      { host: '127.0.0.1', port: proxy.port, path: '/events', agent: false },
      (response) => {
        headers = response.headers
        response.setEncoding('utf8')
        response.on('data', (chunk) => {
          body += chunk
          if (body.includes('data: one\n\n')) clientSawFirstEvent.resolve()
        })
        response.on('error', reject)
        response.on('end', () => resolve())
      },
    )
    request.on('error', reject)
    request.end()
  })

  await withTimeout(
    clientSawFirstEvent.promise,
    5000,
    'the first SSE event did not arrive before the origin finished',
  )
  assert.equal(headers['content-type'], 'text/event-stream')
  assert.equal(headers['content-encoding'], undefined)

  releaseOrigin.resolve()
  await responsePromise
  assert.equal(body, 'data: one\n\ndata: two\n\n')
})

test('carries a multi-megabyte upload and a multipart response byte for byte', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const upload = Buffer.alloc(4 * 1024 * 1024)
  for (let index = 0; index < upload.length; index += 1) upload[index] = index % 251

  const multipart = Buffer.concat([
    Buffer.from('--boundary\r\ncontent-type: application/octet-stream\r\n\r\n'),
    Buffer.from(Array.from({ length: 256 }, (_, index) => index)),
    Buffer.from('\r\n--boundary--\r\n'),
  ])

  const { origin } = await startOrigin(t, (request, response) => {
    const hash = createHash('sha256')
    let size = 0
    request.on('data', (chunk) => {
      hash.update(chunk)
      size += chunk.length
    })
    request.on('end', () => {
      response.writeHead(200, {
        'content-type': 'multipart/form-data; boundary=boundary',
        'content-length': String(multipart.length),
        'x-upload-bytes': String(size),
        'x-upload-sha256': hash.digest('hex'),
      })
      response.end(multipart)
    })
  })
  const proxy = await startProxy(t, origin)

  const response = await requestProxy(proxy.port, {
    method: 'POST',
    path: '/big',
    headers: {
      'content-type': 'application/octet-stream',
      'content-length': String(upload.length),
    },
    body: upload,
  })

  assert.equal(response.status, 200)
  assert.equal(response.headers['x-upload-bytes'], String(upload.length))
  assert.equal(
    response.headers['x-upload-sha256'],
    createHash('sha256').update(upload).digest('hex'),
  )
  assert.equal(response.headers['content-type'], 'multipart/form-data; boundary=boundary')
  assert.equal(response.headers['content-length'], String(multipart.length))
  assert.deepEqual(response.body, multipart)
})

test('passes chunked and content-length responses through unchanged', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const { origin } = await startOrigin(t, (request, response) => {
    const path = new URL(request.url ?? '/', 'http://stub.invalid').pathname
    if (path === '/chunked') {
      response.writeHead(200, { 'content-type': 'text/plain' })
      response.write('chunk-one')
      response.write('chunk-two')
      response.end()
      return
    }

    const body = 'fixed-body'
    response.writeHead(200, {
      'content-type': 'text/plain',
      'content-length': String(Buffer.byteLength(body)),
    })
    response.end(body)
  })
  const proxy = await startProxy(t, origin)

  const chunked = await requestProxy(proxy.port, { path: '/chunked' })
  assert.equal(chunked.body.toString('utf8'), 'chunk-onechunk-two')
  assert.equal(chunked.headers['transfer-encoding'], 'chunked')
  assert.equal(chunked.headers['content-length'], undefined)

  const fixed = await requestProxy(proxy.port, { path: '/fixed' })
  assert.equal(fixed.body.toString('utf8'), 'fixed-body')
  assert.equal(fixed.headers['content-length'], String(Buffer.byteLength('fixed-body')))
})

test('forwards a gzip response with its content-encoding and bytes unchanged', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const plain = Buffer.from('compress me '.repeat(500))
  const compressed = gzipSync(plain)

  const { origin } = await startOrigin(t, (request, response) => {
    response.writeHead(200, {
      'content-type': 'text/plain',
      'content-encoding': 'gzip',
      'content-length': String(compressed.length),
    })
    response.end(compressed)
  })
  const proxy = await startProxy(t, origin)

  const response = await requestProxy(proxy.port, {
    path: '/gzip',
    headers: { 'accept-encoding': 'gzip' },
  })

  assert.equal(response.headers['content-encoding'], 'gzip')
  assert.equal(response.headers['content-length'], String(compressed.length))
  assert.deepEqual(response.body, compressed)
})

test('preserves a custom status message and content type', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const { origin } = await startOrigin(t, (request, response) => {
    response.writeHead(418, 'I am a teapot', { 'content-type': 'application/x-teapot' })
    response.end('short and stout')
  })
  const proxy = await startProxy(t, origin)

  const response = await requestProxy(proxy.port, { path: '/teapot' })
  assert.equal(response.status, 418)
  assert.equal(response.statusMessage, 'I am a teapot')
  assert.equal(response.headers['content-type'], 'application/x-teapot')
  assert.equal(response.body.toString('utf8'), 'short and stout')
})

test('passes an array of Set-Cookie response headers through unchanged', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const { origin } = await startOrigin(t, (request, response) => {
    response.writeHead(200, {
      'content-type': 'text/plain',
      'cache-control': 'no-store',
      'set-cookie': ['first=1; Path=/; HttpOnly', 'second=2; Path=/; HttpOnly'],
    })
    response.end('cookies')
  })
  const proxy = await startProxy(t, origin)

  const response = await requestProxy(proxy.port, { path: '/cookies' })
  assert.equal(response.status, 200)
  assert.equal(response.headers['cache-control'], 'no-store')
  assert.deepEqual(response.headers['set-cookie'], [
    'first=1; Path=/; HttpOnly',
    'second=2; Path=/; HttpOnly',
  ])
})

test('answers HEAD, 204 and 304 with no body', { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const { origin } = await startOrigin(t, (request, response) => {
    const path = new URL(request.url ?? '/', 'http://stub.invalid').pathname
    if (path === '/204') {
      response.writeHead(204)
      response.end()
      return
    }
    if (path === '/304') {
      response.writeHead(304, { etag: '"tag"' })
      response.end()
      return
    }

    response.writeHead(200, { 'content-type': 'text/plain', 'content-length': '5' })
    response.end('hello')
  })
  const proxy = await startProxy(t, origin)

  const head = await requestProxy(proxy.port, { method: 'HEAD', path: '/head' })
  assert.equal(head.status, 200)
  assert.equal(head.headers['content-length'], '5')
  assert.equal(head.body.length, 0)

  const noContent = await requestProxy(proxy.port, { path: '/204' })
  assert.equal(noContent.status, 204)
  assert.equal(noContent.body.length, 0)

  const notModified = await requestProxy(proxy.port, { path: '/304' })
  assert.equal(notModified.status, 304)
  assert.equal(notModified.headers.etag, '"tag"')
  assert.equal(notModified.body.length, 0)
})

test('forwards the owner cookie and never a client cookie', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const { origin, state } = await startOrigin(t, (request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('protected')
  })
  const proxy = await startProxy(t, origin)

  const response = await requestProxy(proxy.port, {
    path: '/cookie',
    headers: { cookie: 'client=secret-client-value' },
  })

  assert.equal(response.status, 200)
  assert.equal(response.headers['set-cookie'], undefined)

  const seen = state.requests[0].headers
  assert.match(String(seen.cookie), /^dsh_portal_session=session-\d+$/)
  assert.ok(!String(seen.cookie).includes('client=secret-client-value'))
  assert.ok(!JSON.stringify(seen).includes(TOKEN))
})

test('refreshes once on 401 and retries a request without a body', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const { origin, state } = await startOrigin(t, (request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('protected')
  })
  const proxy = await startProxy(t, origin)

  const warm = await requestProxy(proxy.port, { path: '/warm' })
  assert.equal(warm.status, 200)
  assert.equal(state.exchangeCount, 1)

  state.validCookie = `${COOKIE_NAME}=stale`

  const response = await requestProxy(proxy.port, { path: '/retry' })
  assert.equal(response.status, 200)
  assert.equal(response.body.toString('utf8'), 'protected')
  assert.equal(state.exchangeCount, 2)
  // warm request, the refused attempt and the successful retry
  assert.equal(state.requests.length, 3)
  assert.equal(state.requests[2].headers.cookie, `${COOKIE_NAME}=session-2`)
})

test('passes a second 401 through after exactly one refresh', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const { origin, state } = await startOrigin(t, (request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('protected')
  })
  const proxy = await startProxy(t, origin)

  assert.equal((await requestProxy(proxy.port, { path: '/warm' })).status, 200)
  assert.equal(state.exchangeCount, 1)

  state.rejectAll = true
  const response = await requestProxy(proxy.port, { path: '/refused' })

  assert.equal(response.status, 401)
  assert.equal(response.body.toString('utf8'), 'unauthorized')
  assert.equal(state.exchangeCount, 2)
  // warm request, refused attempt and the refused retry: no third attempt
  assert.equal(state.requests.length, 3)
})

test('does not replay a request with a body and refreshes the cookie for the next one', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const { origin, state } = await startOrigin(t, (request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('accepted')
  })
  const proxy = await startProxy(t, origin)

  assert.equal((await requestProxy(proxy.port, { path: '/warm' })).status, 200)
  assert.equal(state.exchangeCount, 1)

  state.validCookie = `${COOKIE_NAME}=stale`
  const upload = 'x'.repeat(64 * 1024)
  const response = await requestProxy(proxy.port, {
    method: 'POST',
    path: '/upload',
    headers: { 'content-type': 'text/plain', 'content-length': String(upload.length) },
    body: upload,
  })

  assert.equal(response.status, 401)
  assert.equal(response.body.toString('utf8'), 'unauthorized')
  assert.equal(state.exchangeCount, 2)
  assert.equal(state.requests.filter((entry) => entry.method === 'POST').length, 1)

  const after = await requestProxy(proxy.port, { path: '/after' })
  assert.equal(after.status, 200)
  assert.equal(after.body.toString('utf8'), 'accepted')
})

test('answers 503 when the cookie exchange fails and keeps the listener up', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const { origin, state } = await startOrigin(t, (request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('protected')
  })
  const proxy = await startProxy(t, origin)

  state.failExchange = true
  const failed = await requestProxy(proxy.port, { path: '/first' })

  assert.equal(failed.status, 503)
  assert.match(failed.body.toString('utf8'), /owner cookie/)
  assert.ok(!failed.body.toString('utf8').includes(TOKEN))
  assert.ok(!failed.body.toString('utf8').includes('/exchange'))
  assert.equal(state.requests.length, 0)

  state.failExchange = false
  const recovered = await requestProxy(proxy.port, { path: '/second' })
  assert.equal(recovered.status, 200)
  assert.equal(recovered.body.toString('utf8'), 'protected')
  assert.equal(state.exchangeCount, 2)
})

test('answers 503 when the resolver reports a compatibility failure', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const { origin, state } = await startOrigin(t, (request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('protected')
  })
  const session = createCookieSession({
    origin,
    authenticatedUrl: async () => {
      await Promise.resolve()
      throw new CompatibilityError('webserver/entry-url', 'did not provide a non-empty entry URL')
    },
  })
  const proxy = await startProxy(t, origin, session)
  const requests = [
    { path: '/first' },
    {
      method: 'POST',
      path: '/upload',
      headers: { 'content-type': 'text/plain', 'content-length': '4' },
      body: 'data',
    },
  ]

  for (const options of requests) {
    const failed = await requestProxy(proxy.port, options)
    assert.equal(failed.status, 503)
    assert.match(failed.body.toString('utf8'), /owner cookie/)
    assert.ok(!failed.body.toString('utf8').includes(TOKEN))
    assert.ok(!failed.body.toString('utf8').includes('/exchange'))
  }
  assert.equal(state.requests.length, 0)
})

test('answers 502 when the origin is unreachable', { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const { origin, server } = await startOrigin(t, (request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('protected')
  })
  const proxy = await startProxy(t, origin)

  assert.equal((await requestProxy(proxy.port, { path: '/warm' })).status, 200)
  await closeQuietly(server)

  const response = await requestProxy(proxy.port, { path: '/gone' })
  assert.equal(response.status, 502)
  assert.match(response.body.toString('utf8'), /origin is unreachable/)
  assert.ok(!response.body.toString('utf8').includes(TOKEN))
})

test('answers 400 to a malformed request URL', { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const { origin, state } = await startOrigin(t, echoHeaders)
  const proxy = await startProxy(t, origin)

  const response = await rawRequest(
    proxy.port,
    'GET http://%zz/ HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n',
  )

  assert.match(response.statusLine, / 400 /)
  assert.match(response.raw, /malformed request URL/)
  assert.equal(state.requests.length, 0)
})

test('rewrites Host with brackets for an IPv6 loopback origin', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  /** @type {{ origin: string } | null} */
  let started = null
  try {
    started = await startOrigin(t, echoHeaders, { host: '::1' })
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String(error.code) : ''
    if (code === 'EADDRNOTAVAIL' || code === 'EAFNOSUPPORT' || code === 'EPROTONOSUPPORT') {
      t.skip(`IPv6 loopback is unavailable on this machine: ${code}`)
      return
    }
    throw error
  }

  const proxy = await startProxy(t, started.origin)
  const response = await requestProxy(proxy.port, { path: '/v6' })
  const seen = JSON.parse(response.body.toString('utf8')).headers
  const expected = new URL(started.origin).host

  assert.equal(expected, `[::1]:${new URL(started.origin).port}`)
  assert.equal(seen.host, expected)
  assert.equal(seen.origin, undefined)
})

test('enforces the allowlist on the HTTP path before the origin is contacted', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const { origin, state } = await startOrigin(t, echoHeaders)
  const allowedPort = await startGuardedListener(t, origin, ['127.0.0.1'])
  const deniedPort = await startGuardedListener(t, origin, ['127.0.0.2'])

  const allowed = await requestProxy(allowedPort, { path: '/allowed' })
  assert.equal(allowed.status, 200)
  assert.equal(state.exchangeCount, 1)
  assert.equal(state.requests.length, 1)

  const denied = await requestProxy(deniedPort, {
    path: '/denied',
    headers: {
      // The socket address is 127.0.0.1, so the guard must ignore both
      // forwarding headers and deny the request.
      'x-forwarded-for': '127.0.0.1',
      forwarded: 'for=127.0.0.1;proto=http',
    },
  })

  const body = denied.body.toString('utf8')
  assert.equal(denied.status, 403)
  assert.match(body, /address not allowed/)
  assert.ok(!body.includes(TOKEN))
  // Neither the proxy nor the origin saw the denied request, not even a token
  // exchange.
  assert.equal(state.exchangeCount, 1)
  assert.equal(state.requests.length, 1)
})

test('an IPv6-only allowlist does not admit an IPv4 loopback client', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const { origin, state } = await startOrigin(t, echoHeaders)
  const port = await startGuardedListener(t, origin, ['::/0'])

  const response = await requestProxy(port, { path: '/ipv6-only' })

  assert.equal(response.status, 403)
  assert.match(response.body.toString('utf8'), /address not allowed/)
  assert.equal(state.exchangeCount, 0)
  assert.equal(state.requests.length, 0)
})

test('a listener without an allowlist keeps the allow-all default', {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const { origin, state } = await startOrigin(t, echoHeaders)
  const port = await startGuardedListener(t, origin, undefined)

  const response = await requestProxy(port, { path: '/open' })
  assert.equal(response.status, 200)
  assert.equal(state.requests.length, 1)
})
