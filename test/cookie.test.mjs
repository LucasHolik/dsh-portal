import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { CompatibilityError } from '../src/compat.js'
import { CookieExchangeError, createCookieSession } from '../src/cookie.js'

const TOKEN = 'known-test-token-4f8c2'
const COOKIE_NAME = 'dsh_portal_session'

/**
 * @param {import('node:http').Server} server
 * @returns {Promise<void>}
 */
function closeQuietly(server) {
  server.closeAllConnections()
  return new Promise((resolve) => {
    server.close(() => resolve())
  })
}

/**
 * @param {import('node:http').Server} server
 * @param {number} port Zero asks the OS for an ephemeral port.
 * @returns {Promise<void>}
 */
function listenOn(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error)
    server.once('error', onError)
    server.listen({ host: '127.0.0.1', port }, () => {
      server.off('error', onError)
      resolve()
    })
  })
}

/**
 * @typedef {object} StubOrigin
 * @property {string} origin
 * @property {number} port
 * @property {import('node:http').Server} server
 * @property {Array<{ url: string, headers: import('node:http').IncomingHttpHeaders }>} requests
 */

/**
 * @callback StubHandler
 * @param {import('node:http').ServerResponse} response
 * @param {number} exchange 1-based index of this exchange.
 * @returns {void}
 */

/**
 * Start a real HTTP stub for the Host origin on an ephemeral loopback port.
 *
 * @param {import('node:test').TestContext} t
 * @param {StubHandler} handler
 * @returns {Promise<StubOrigin>}
 */
async function startOrigin(t, handler) {
  /** @type {StubOrigin['requests']} */
  const requests = []
  const server = createServer((request, response) => {
    requests.push({ url: request.url ?? '', headers: request.headers })
    handler(response, requests.length)
  })

  await listenOn(server, 0)
  t.after(() => closeQuietly(server))

  const address = /** @type {import('node:net').AddressInfo} */ (server.address())
  return {
    origin: `http://127.0.0.1:${address.port}`,
    port: address.port,
    server,
    requests,
  }
}

/**
 * Answer the login endpoint the way the Host does: a redirect that carries the
 * owner cookie.
 *
 * @param {import('node:http').ServerResponse} response
 * @param {number} exchange
 * @param {string} [value]
 */
function respondWithCookie(response, exchange, value = `session-${exchange}`) {
  response.writeHead(302, {
    location: './',
    'set-cookie': `${COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Strict`,
  })
  response.end()
}

/**
 * @typedef {object} SocketOrigin
 * @property {string} origin
 * @property {number} port
 * @property {import('node:http').Server} server
 * @property {Set<import('node:net').Socket>} openSockets
 */

/**
 * Start a stub origin that tracks its live sockets. A test can then prove that
 * a response body which never ends releases its socket at the drain deadline.
 *
 * @param {import('node:test').TestContext} t
 * @param {(request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse) => void} handler
 * @returns {Promise<SocketOrigin>}
 */
async function startSocketOrigin(t, handler) {
  /** @type {Set<import('node:net').Socket>} */
  const openSockets = new Set()
  const server = createServer(handler)
  server.on('connection', (socket) => {
    openSockets.add(socket)
    socket.once('close', () => openSockets.delete(socket))
  })

  await listenOn(server, 0)
  t.after(() => closeQuietly(server))

  const address = /** @type {import('node:net').AddressInfo} */ (server.address())
  return {
    origin: `http://127.0.0.1:${address.port}`,
    port: address.port,
    server,
    openSockets,
  }
}

/**
 * Wait until every socket the stub origin accepted has closed.
 *
 * @param {Set<unknown>} openSockets
 * @param {number} ms
 * @returns {Promise<void>}
 */
async function waitForNoOpenSockets(openSockets, ms) {
  const deadline = Date.now() + ms
  while (openSockets.size > 0 && Date.now() < deadline) await delay(10)
  assert.equal(openSockets.size, 0, `origin socket stayed open ${ms} ms after the drain deadline`)
}

/**
 * Wait until one specific socket the stub origin accepted has closed.
 *
 * @param {Set<unknown>} openSockets
 * @param {unknown} socket
 * @param {number} ms
 * @returns {Promise<void>}
 */
async function waitForSocketClosed(openSockets, socket, ms) {
  const deadline = Date.now() + ms
  while (openSockets.has(socket) && Date.now() < deadline) await delay(10)
  assert.equal(
    openSockets.has(socket),
    false,
    `origin socket stayed open ${ms} ms after the drain deadline`,
  )
}

/**
 * Send one request to the stub origin without a client cookie, as `execute`
 * does for its first attempt.
 *
 * @param {number} port
 * @param {string} path
 * @param {Record<string, string | undefined>} headers
 * @returns {Promise<import('node:http').IncomingMessage>}
 */
function sendToOrigin(port, path, headers) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      { host: '127.0.0.1', port, path, method: 'GET', headers, agent: false },
      resolve,
    )
    request.once('error', reject)
    request.end()
  })
}

/**
 * Consume a response body so its socket closes.
 *
 * @param {import('node:http').IncomingMessage} response
 * @returns {Promise<void>}
 */
function consume(response) {
  return new Promise((resolve, reject) => {
    response.once('error', reject)
    response.once('end', () => resolve())
    response.resume()
  })
}

/**
 * @param {StubHandler} handler
 * @param {number} [ms]
 * @returns {StubHandler}
 */
function delayed(handler, ms = 15) {
  return (response, exchange) => {
    setTimeout(() => handler(response, exchange), ms)
  }
}

/**
 * @param {string} origin
 * @param {number} [timeoutMs]
 */
function createSession(origin, timeoutMs) {
  return createCookieSession({
    origin,
    authenticatedUrl: (baseUrl) => `${baseUrl}/?token=${TOKEN}`,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  })
}

test('requests the tokenised URL once and reuses the cookie while it is valid', async (t) => {
  const origin = await startOrigin(t, (response, exchange) => respondWithCookie(response, exchange))
  const session = createSession(origin.origin)

  const first = await session.getCookieHeader()
  const second = await session.getCookieHeader()
  const third = await session.getCookieHeader()

  assert.equal(origin.requests.length, 1)
  assert.equal(origin.requests[0].url, `/?token=${TOKEN}`)
  assert.equal(first, `${COOKIE_NAME}=session-1`)
  assert.equal(second, first)
  assert.equal(third, first)
})

test('resolves a fresh tokenised URL for each exchange', async (t) => {
  const origin = await startOrigin(t, (response, exchange) => respondWithCookie(response, exchange))
  let calls = 0
  const session = createCookieSession({
    origin: origin.origin,
    authenticatedUrl: (baseUrl) => {
      calls += 1
      return `${baseUrl}/?token=${TOKEN}-${calls}`
    },
  })

  assert.equal(await session.getCookieHeader(), `${COOKIE_NAME}=session-1`)
  await session.refresh()

  assert.equal(calls, 2)
  assert.deepEqual(
    origin.requests.map((request) => request.url),
    [`/?token=${TOKEN}-1`, `/?token=${TOKEN}-2`],
  )
})

test('a compatibility failure from the resolver rejects and the session can retry', async (t) => {
  const origin = await startOrigin(t, (response, exchange) => respondWithCookie(response, exchange))
  let fail = true
  const session = createCookieSession({
    origin: origin.origin,
    authenticatedUrl: (baseUrl) => {
      if (fail) {
        fail = false
        throw new CompatibilityError('webserver/entry-url', 'did not provide a non-empty entry URL')
      }
      return `${baseUrl}/?token=${TOKEN}`
    },
  })

  await assert.rejects(session.getCookieHeader(), (error) => {
    assert.ok(error instanceof CompatibilityError)
    assert.equal(error.name, 'CompatibilityError')
    assert.equal(error.contract, 'webserver/entry-url')
    assert.ok(!error.message.includes(TOKEN))
    return true
  })
  assert.equal(origin.requests.length, 0)

  assert.equal(await session.getCookieHeader(), `${COOKIE_NAME}=session-1`)
  assert.equal(origin.requests.length, 1)
})

test('awaits an asynchronous resolver for each exchange', async (t) => {
  const origin = await startOrigin(t, (response, exchange) => respondWithCookie(response, exchange))
  let calls = 0
  const session = createCookieSession({
    origin: origin.origin,
    authenticatedUrl: async (baseUrl) => {
      calls += 1
      await Promise.resolve()
      return `${baseUrl}/?token=${TOKEN}-${calls}`
    },
  })

  assert.equal(await session.getCookieHeader(), `${COOKIE_NAME}=session-1`)
  await session.refresh()

  assert.equal(calls, 2)
  assert.deepEqual(
    origin.requests.map((request) => request.url),
    [`/?token=${TOKEN}-1`, `/?token=${TOKEN}-2`],
  )
})

test('an asynchronous compatibility failure rejects and the session can retry', async (t) => {
  const origin = await startOrigin(t, (response, exchange) => respondWithCookie(response, exchange))
  let fail = true
  const session = createCookieSession({
    origin: origin.origin,
    authenticatedUrl: async (baseUrl) => {
      if (fail) {
        fail = false
        await Promise.resolve()
        throw new CompatibilityError('webserver/entry-url', 'did not provide a non-empty entry URL')
      }
      return `${baseUrl}/?token=${TOKEN}`
    },
  })

  await assert.rejects(session.getCookieHeader(), (error) => {
    assert.ok(error instanceof CompatibilityError)
    assert.equal(error.name, 'CompatibilityError')
    assert.equal(error.contract, 'webserver/entry-url')
    assert.ok(!error.message.includes(TOKEN))
    return true
  })
  assert.equal(origin.requests.length, 0)

  assert.equal(await session.getCookieHeader(), `${COOKIE_NAME}=session-1`)
  assert.equal(origin.requests.length, 1)
})

test('an asynchronous resolver failure other than compatibility stays a CookieExchangeError', async (t) => {
  const origin = await startOrigin(t, (response, exchange) => respondWithCookie(response, exchange))
  const session = createCookieSession({
    origin: origin.origin,
    authenticatedUrl: async () => {
      await Promise.resolve()
      throw new Error(`resolver failed with ${TOKEN}`)
    },
  })

  await assert.rejects(session.getCookieHeader(), (error) => {
    assert.ok(error instanceof CookieExchangeError)
    assert.ok(!(error instanceof CompatibilityError))
    assert.match(error.message, /authenticated URL could not be built/)
    assert.ok(!error.message.includes(TOKEN))
    return true
  })
  assert.equal(origin.requests.length, 0)
})

test('the exchange deadline bounds a pending resolver and starts no late exchange', async (t) => {
  const origin = await startOrigin(t, (response, exchange) => respondWithCookie(response, exchange))
  /** @type {(url: string) => void} */
  let resolveResolver = () => {}
  let resolverCalls = 0
  const session = createCookieSession({
    origin: origin.origin,
    timeoutMs: 50,
    authenticatedUrl: () => {
      resolverCalls += 1
      return new Promise((resolve) => {
        resolveResolver = resolve
      })
    },
  })

  await assert.rejects(session.getCookieHeader(), (error) => {
    assert.ok(error instanceof CookieExchangeError)
    assert.match(error.message, /timed out after 50 ms/)
    assert.ok(error.message.includes(origin.origin))
    assert.ok(!error.message.includes(TOKEN))
    return true
  })
  assert.equal(origin.requests.length, 0)
  assert.equal(resolverCalls, 1)

  resolveResolver(`${origin.origin}/?token=${TOKEN}`)
  await delay(20)
  assert.equal(origin.requests.length, 0, 'the timed-out resolver must not start a late request')
})

test('concurrent first calls share exactly one exchange', async (t) => {
  const origin = await startOrigin(
    t,
    delayed((response, exchange) => respondWithCookie(response, exchange), 20),
  )
  const session = createSession(origin.origin)

  const headers = await Promise.all(Array.from({ length: 5 }, () => session.getCookieHeader()))

  assert.equal(origin.requests.length, 1)
  for (const header of headers) assert.equal(header, `${COOKIE_NAME}=session-1`)
})

test('the token reaches only the exchange request', async (t) => {
  const origin = await startOrigin(t, (response, exchange) => respondWithCookie(response, exchange))
  const session = createSession(origin.origin)

  const cookieHeader = await session.getCookieHeader()
  const authorized = await session.authorize({
    host: 'portal.example',
    cookie: 'client=secret-client-value',
  })

  assert.ok(origin.requests[0].url.includes(TOKEN))
  assert.equal(origin.requests[0].headers.cookie, undefined)
  assert.ok(!cookieHeader.includes(TOKEN))
  assert.ok(!String(authorized.cookie).includes(TOKEN))
  assert.ok(!JSON.stringify(authorized).includes(TOKEN))
  assert.ok(!JSON.stringify(authorized).includes('secret-client-value'))
  assert.equal(authorized.cookie, cookieHeader)
})

test('authorize replaces every cookie header variant and preserves the rest', async (t) => {
  const origin = await startOrigin(t, (response, exchange) => respondWithCookie(response, exchange))
  const session = createSession(origin.origin)

  const base = {
    host: 'portal.example',
    'user-agent': 'cookie-test',
    cookie: 'client=first',
    Cookie: 'client=second',
    COOKIE: 'client=third',
    accept: 'text/html',
  }

  const authorized = await session.authorize(base)

  assert.notEqual(authorized, base)
  assert.deepEqual(Object.keys(authorized).sort(), ['accept', 'cookie', 'host', 'user-agent'])
  assert.equal(authorized.cookie, `${COOKIE_NAME}=session-1`)
  assert.equal(authorized.host, base.host)
  assert.equal(authorized['user-agent'], base['user-agent'])
  assert.equal(authorized.accept, base.accept)
  assert.ok(!JSON.stringify(authorized).includes('client=first'))
  assert.ok(!JSON.stringify(authorized).includes('client=second'))
  assert.ok(!JSON.stringify(authorized).includes('client=third'))
})

test('refresh exchanges again and concurrent refreshes share one exchange', async (t) => {
  const origin = await startOrigin(
    t,
    delayed((response, exchange) => respondWithCookie(response, exchange)),
  )
  const session = createSession(origin.origin)

  const first = await session.getCookieHeader()
  assert.equal(first, `${COOKIE_NAME}=session-1`)

  const refreshed = await Promise.all([session.refresh(), session.refresh(), session.refresh()])

  assert.equal(origin.requests.length, 2)
  for (const header of refreshed) assert.equal(header, `${COOKIE_NAME}=session-2`)
  assert.equal(await session.getCookieHeader(), `${COOKIE_NAME}=session-2`)
})

test('refresh joins a bootstrap that is already in flight', async (t) => {
  const origin = await startOrigin(
    t,
    delayed((response, exchange) => respondWithCookie(response, exchange), 20),
  )
  const session = createSession(origin.origin)

  const [fromBootstrap, fromRefresh] = await Promise.all([
    session.getCookieHeader(),
    session.refresh(),
  ])

  assert.equal(origin.requests.length, 1)
  assert.equal(fromBootstrap, `${COOKIE_NAME}=session-1`)
  assert.equal(fromRefresh, fromBootstrap)
})

test('execute returns a non-401 response untouched and does not refresh', async (t) => {
  const origin = await startOrigin(t, (response, exchange) => respondWithCookie(response, exchange))
  const session = createSession(origin.origin)

  /** @type {Record<string, unknown>[]} */
  const sent = []
  const response = {
    statusCode: 200,
    body: 'ok',
    resume() {
      assert.fail('the body of a non-401 response must not be discarded')
    },
  }

  const result = await session.execute({ host: 'portal.example' }, async (headers) => {
    sent.push({ ...headers })
    return response
  })

  assert.equal(result, response)
  assert.equal(sent.length, 1)
  assert.equal(origin.requests.length, 1)
  assert.equal(sent[0].cookie, `${COOKIE_NAME}=session-1`)
})

test('execute refreshes once on 401 and retries with the new cookie', async (t) => {
  const origin = await startOrigin(t, (response, exchange) => respondWithCookie(response, exchange))
  const session = createSession(origin.origin)

  /** @type {Record<string, unknown>[]} */
  const sent = []
  let resumed = 0
  const first = {
    statusCode: 401,
    resume() {
      resumed += 1
    },
  }
  const second = { statusCode: 200 }

  const result = await session.execute(
    { cookie: 'client=secret-client-value', accept: 'text/html' },
    async (headers) => {
      sent.push({ ...headers })
      return sent.length === 1 ? first : second
    },
  )

  assert.equal(result, second)
  assert.equal(sent.length, 2)
  assert.equal(resumed, 1)
  assert.equal(origin.requests.length, 2)
  assert.equal(sent[0].cookie, `${COOKIE_NAME}=session-1`)
  assert.equal(sent[1].cookie, `${COOKIE_NAME}=session-2`)
  assert.equal(sent[0].accept, 'text/html')
  assert.equal(sent[1].accept, 'text/html')
  assert.ok(!JSON.stringify(sent).includes('client=secret-client-value'))
  assert.ok(!JSON.stringify(sent).includes(TOKEN))
})

test('a second 401 is returned after exactly two sends and one refresh', async (t) => {
  const origin = await startOrigin(t, (response, exchange) => respondWithCookie(response, exchange))
  const session = createSession(origin.origin)

  /** @type {Record<string, unknown>[]} */
  const sent = []
  let firstResumed = 0
  let secondResumed = 0
  const responses = [
    {
      statusCode: 401,
      resume() {
        firstResumed += 1
      },
    },
    {
      statusCode: 401,
      resume() {
        secondResumed += 1
      },
    },
  ]

  const result = await session.execute({}, async (headers) => {
    sent.push({ ...headers })
    return responses[sent.length - 1]
  })

  assert.equal(result, responses[1])
  assert.equal(sent.length, 2)
  assert.equal(origin.requests.length, 2)
  assert.equal(firstResumed, 1)
  assert.equal(secondResumed, 0)
})

test('a 500 exchange rejects clearly and the session can retry', async (t) => {
  let failNext = true
  const origin = await startOrigin(t, (response, exchange) => {
    if (failNext) {
      failNext = false
      response.writeHead(500)
      response.end('exchange failed')
      return
    }
    respondWithCookie(response, exchange)
  })
  const session = createSession(origin.origin)

  await assert.rejects(session.getCookieHeader(), (error) => {
    assert.ok(error instanceof CookieExchangeError)
    assert.ok(error.message.includes(origin.origin))
    assert.ok(!error.message.includes(TOKEN))
    return true
  })

  assert.equal(await session.getCookieHeader(), `${COOKIE_NAME}=session-2`)
  assert.equal(origin.requests.length, 2)
})

test('a failed refresh clears the cached cookie so the next call exchanges again', async (t) => {
  let failing = false
  const origin = await startOrigin(t, (response, exchange) => {
    if (failing) {
      response.writeHead(500)
      response.end('refresh failed')
      return
    }
    respondWithCookie(response, exchange)
  })
  const session = createSession(origin.origin)

  assert.equal(await session.getCookieHeader(), `${COOKIE_NAME}=session-1`)

  failing = true
  await assert.rejects(session.refresh(), CookieExchangeError)

  failing = false
  assert.equal(await session.getCookieHeader(), `${COOKIE_NAME}=session-3`)
  assert.equal(origin.requests.length, 3)
})

test('a missing Set-Cookie rejects clearly and the session can retry', async (t) => {
  let failNext = true
  const origin = await startOrigin(t, (response, exchange) => {
    if (failNext) {
      failNext = false
      response.writeHead(302, { location: './' })
      response.end()
      return
    }
    respondWithCookie(response, exchange)
  })
  const session = createSession(origin.origin)

  await assert.rejects(session.getCookieHeader(), (error) => {
    assert.ok(error instanceof CookieExchangeError)
    assert.ok(error.message.includes(origin.origin))
    assert.ok(!error.message.includes(TOKEN))
    return true
  })

  assert.equal(await session.getCookieHeader(), `${COOKIE_NAME}=session-2`)
  assert.equal(origin.requests.length, 2)
})

test('a timed-out exchange rejects clearly and the session can retry', async (t) => {
  let responding = false
  const origin = await startOrigin(t, (response, exchange) => {
    if (!responding) return
    respondWithCookie(response, exchange)
  })
  const session = createSession(origin.origin, 50)

  await assert.rejects(session.getCookieHeader(), (error) => {
    assert.ok(error instanceof CookieExchangeError)
    assert.match(error.message, /timed out after 50 ms/)
    assert.ok(error.message.includes(origin.origin))
    assert.ok(!error.message.includes(TOKEN))
    return true
  })

  responding = true
  assert.equal(await session.getCookieHeader(), `${COOKIE_NAME}=session-2`)
  assert.equal(origin.requests.length, 2)
})

test('an unreachable origin rejects clearly and the session can retry', async (t) => {
  const first = await startOrigin(t, (response, exchange) => respondWithCookie(response, exchange))
  const origin = first.origin
  const port = first.port
  await closeQuietly(first.server)

  const session = createSession(origin)

  await assert.rejects(session.getCookieHeader(), (error) => {
    assert.ok(error instanceof CookieExchangeError)
    assert.ok(error.message.includes(origin))
    assert.ok(!error.message.includes(TOKEN))
    return true
  })

  const replacement = createServer((request, response) => {
    respondWithCookie(response, 1, 'recovered')
  })
  await listenOn(replacement, port)
  t.after(() => closeQuietly(replacement))

  assert.equal(await session.getCookieHeader(), `${COOKIE_NAME}=recovered`)
})

test('sends back only the name=value pairs, with attributes stripped', async (t) => {
  const origin = await startOrigin(t, (response) => {
    response.writeHead(302, {
      location: './',
      'set-cookie': [
        `${COOKIE_NAME}=abc123; Path=/; HttpOnly; Secure; SameSite=Strict`,
        'companion=xyz; Path=/; HttpOnly',
      ],
    })
    response.end()
  })
  const session = createSession(origin.origin)

  assert.equal(await session.getCookieHeader(), `${COOKIE_NAME}=abc123; companion=xyz`)
})

test('bounds the exchange body drain and closes the origin socket', async (t) => {
  let exchanges = 0
  const origin = await startSocketOrigin(t, (request, response) => {
    exchanges += 1
    response.writeHead(302, {
      location: './',
      'set-cookie': `${COOKIE_NAME}=session-${exchanges}; Path=/; HttpOnly; SameSite=Strict`,
    })
    response.write('redirect body that never ends')
  })

  const session = createSession(origin.origin, 100)

  assert.equal(await session.getCookieHeader(), `${COOKIE_NAME}=session-1`)
  await waitForNoOpenSockets(origin.openSockets, 1000)

  // A drain timeout releases the socket without discarding the cached cookie.
  assert.equal(await session.getCookieHeader(), `${COOKIE_NAME}=session-1`)
  assert.equal(exchanges, 1)
})

test('bounds the 401 body discard and closes the origin socket', async (t) => {
  let exchanges = 0
  let protectedRequests = 0
  /** @type {unknown} */
  let refusedSocket = null

  const origin = await startSocketOrigin(t, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://stub.invalid')
    if (url.pathname === '/' && url.searchParams.has('token')) {
      exchanges += 1
      respondWithCookie(response, exchanges)
      return
    }

    protectedRequests += 1
    if (protectedRequests === 1) {
      refusedSocket = request.socket
      response.writeHead(401, { 'content-type': 'text/plain' })
      response.write('unauthorized body that never ends')
      return
    }

    response.writeHead(200, { 'content-type': 'text/plain', 'content-length': '2' })
    response.end('ok')
  })

  const session = createSession(origin.origin, 100)
  const result = await session.execute({ host: 'portal.example' }, (headers) =>
    sendToOrigin(origin.port, '/protected', headers),
  )

  assert.equal(result.statusCode, 200)
  await consume(result)

  assert.ok(refusedSocket, 'the 401 response socket must have been recorded')
  await waitForSocketClosed(origin.openSockets, refusedSocket, 1000)
  assert.equal(exchanges, 2)
  assert.equal(protectedRequests, 2)
})
