import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer, request as httpRequest } from 'node:http'
import { connect } from 'node:net'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { apply } from '../src/index.js'

/** The opt-in end-to-end check may wait for a real Host, so it is generous. */
const TEST_TIMEOUT_MS = 90_000
const STARTUP_TIMEOUT_MS = 10_000
const RPC_TIMEOUT_MS = 30_000
/** A Ping arrives every two seconds by default; this window proves Pongs work. */
const LIVENESS_WINDOW_MS = 7_000
const WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

const CLIENT_KEY = randomBytes(16).toString('base64')
const CLIENT_ACCEPT = createHash('sha1').update(`${CLIENT_KEY}${WEBSOCKET_GUID}`).digest('base64')

const ORIGIN_ENV = 'DSH_PORTAL_E2E_ORIGIN'
const TOKEN_ENV = 'DSH_PORTAL_E2E_TOKEN'
const originVariable = process.env[ORIGIN_ENV]?.trim() ?? ''
const token = process.env[TOKEN_ENV]?.trim() ?? ''

const missingVariables = [
  originVariable === '' ? ORIGIN_ENV : null,
  token === '' ? TOKEN_ENV : null,
].filter((name) => name !== null)

const SKIP_REASON =
  missingVariables.length === 0
    ? null
    : `set ${missingVariables.join(' and ')} to run the end-to-end check against a running DSH web Host`

/**
 * Parse the clean origin from the environment. A path, query or fragment is
 * rejected rather than silently dropped, so a pasted tokenised URL cannot be
 * mistaken for an origin.
 *
 * @returns {string}
 */
function parseOrigin() {
  /** @type {URL} */
  let url
  try {
    url = new URL(originVariable)
  } catch {
    assert.fail(`${ORIGIN_ENV} is not a valid URL`)
  }

  // Use assert.ok with fixed messages rather than assert.equal: a pasted
  // tokenised URL must never be echoed by a failure.
  assert.ok(
    url.protocol === 'http:' || url.protocol === 'https:',
    `${ORIGIN_ENV} must be an http or https origin`,
  )
  assert.ok(url.pathname === '/', `${ORIGIN_ENV} must not contain a path`)
  assert.ok(!url.search, `${ORIGIN_ENV} must not contain a query; do not paste the tokenised URL`)
  assert.ok(!url.hash, `${ORIGIN_ENV} must not contain a fragment`)
  return url.origin
}

/**
 * A fake Host context that supplies the two services activation captures. The
 * real Host's `authenticatedUrl` adds the process launch token; the fake does
 * the same so the cookie exchange exercises the real login path.
 *
 * @param {string} origin
 * @param {string} launchToken
 */
function createFakeContext(origin, launchToken) {
  /** @type {{ name: string | undefined, dispose: () => void }[]} */
  const effects = []

  return {
    effects,
    logger: { warn() {} },
    webServer: {
      getOrigin: () => origin,
    },
    connection: {
      authenticatedUrl: (baseUrl) => `${baseUrl}/?token=${encodeURIComponent(launchToken)}`,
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
  server.closeAllConnections?.()
  return new Promise((resolve) => server.close(() => resolve()))
}

/** Reserve a fresh loopback port, then release it for the listener. */
async function freePort() {
  const probe = createServer()
  try {
    const address = await listen(probe, '127.0.0.1', 0)
    return address.port
  } finally {
    await closeQuietly(probe)
  }
}

/**
 * Send one request to the listener and collect the whole response.
 *
 * @param {number} port
 * @param {{ method?: string, path?: string, headers?: Record<string, string>, body?: string }} [options]
 * @returns {Promise<{ status: number, headers: import('node:http').IncomingHttpHeaders, body: Buffer }>}
 */
function request(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, method, path, headers, agent: false },
      (response) => {
        /** @type {Buffer[]} */
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('error', reject)
        response.on('end', () => {
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          })
        })
      },
    )
    req.setTimeout(RPC_TIMEOUT_MS, () => req.destroy(new Error('the request timed out')))
    req.on('error', reject)
    if (body === undefined) req.end()
    else req.end(body)
  })
}

/**
 * Retry only connection refusals and resets, so a listener that is still
 * binding is tolerated but a real proxy failure is reported immediately.
 *
 * @param {number} port
 * @param {Parameters<typeof request>[1]} [options]
 */
async function requestDuringStartup(port, options) {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS
  /** @type {NodeJS.ErrnoException | undefined} */
  let lastError

  while (Date.now() < deadline) {
    try {
      return await request(port, options)
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined
      if (code !== 'ECONNREFUSED' && code !== 'ECONNRESET') throw error
      lastError = /** @type {NodeJS.ErrnoException} */ (error)
      await delay(50)
    }
  }

  throw lastError ?? new Error('the listener did not start')
}

let rpcCounter = 0

/**
 * Call one unary Host RPC through the proxy with the client-request envelope.
 * The endpoint name is repeated in the path and in the envelope, as the Host's
 * shared RPC handler requires.
 *
 * @param {number} port
 * @param {string} endpoint
 * @param {Record<string, unknown>} args
 * @returns {Promise<any>}
 */
async function callRpc(port, endpoint, args) {
  rpcCounter += 1
  const rpcId = `dsh-portal-e2e-${rpcCounter}`
  const payload = JSON.stringify({
    type: 'client-request',
    rpcId,
    method: endpoint,
    payload: { args },
  })

  const response = await request(port, {
    method: 'POST',
    path: `/api/${endpoint}`,
    headers: {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(payload)),
      // The Host checks Origin against Host. The proxy must rewrite both to
      // the loopback origin for this request to be admitted.
      origin: `http://127.0.0.1:${port}`,
    },
    body: payload,
  })

  assert.equal(response.status, 200, `POST /api/${endpoint} did not reach the Host`)

  /** @type {any} */
  let envelope
  try {
    envelope = JSON.parse(response.body.toString('utf8'))
  } catch {
    assert.fail(`POST /api/${endpoint} did not return JSON`)
  }

  assert.equal(envelope.type, 'server-response', `POST /api/${endpoint} returned the wrong envelope`)
  assert.equal(envelope.rpcId, rpcId, `POST /api/${endpoint} returned the wrong rpcId`)
  assert.equal(
    envelope.result?.ok,
    true,
    `POST /api/${endpoint} failed with ${envelope.result?.error?.code ?? 'an unknown error'}`,
  )
  return envelope.result.value
}

/**
 * Read an HTTP response head from a raw socket and keep the bytes that arrived
 * after it, so no WebSocket frame can be lost between the two reads.
 *
 * @param {import('node:net').Socket} socket
 * @returns {Promise<{ head: string, rest: Buffer }>}
 */
function readHead(socket) {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0)

    const timer = setTimeout(() => {
      cleanup()
      reject(new Error('timed out waiting for the WebSocket handshake'))
    }, STARTUP_TIMEOUT_MS)

    function cleanup() {
      clearTimeout(timer)
      socket.off('data', onData)
      socket.off('error', onError)
      socket.off('close', onClose)
    }

    /** @param {Buffer} chunk */
    function onData(chunk) {
      buffer = Buffer.concat([buffer, chunk])
      const end = buffer.indexOf('\r\n\r\n')
      if (end === -1) return
      cleanup()
      resolve({
        head: buffer.subarray(0, end).toString('latin1'),
        rest: buffer.subarray(end + 4),
      })
    }

    /** @param {Error} error */
    function onError(error) {
      cleanup()
      reject(error)
    }

    function onClose() {
      cleanup()
      reject(new Error('the mux socket closed during the handshake'))
    }

    socket.on('data', onData)
    socket.on('error', onError)
    socket.on('close', onClose)
  })
}

/**
 * @param {string} head
 * @returns {{ status: number, headers: Record<string, string> }}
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

  return { status: Number.parseInt(statusLine.split(' ')[1] ?? '', 10), headers }
}

/**
 * A small incremental WebSocket frame reader. It handles the masked client
 * frames this test sends and the unmasked server frames it receives, including
 * continuation frames and control frames.
 *
 * @param {import('node:net').Socket} socket
 * @param {Buffer} initial Bytes read past the handshake.
 */
function createFrameReader(socket, initial) {
  let buffer = initial
  let closed = false
  /** @type {Error | null} */
  let failure = null
  /** @type {number | null} */
  let fragmentOpcode = null
  /** @type {Buffer[]} */
  let fragments = []
  /** @type {{ opcode: number, payload: Buffer, fin: boolean }[]} */
  const queue = []
  /** @type {{ resolve: (frame: { opcode: number, payload: Buffer, fin: boolean } | null) => void, reject: (error: Error) => void, timer: NodeJS.Timeout }[]} */
  const waiters = []

  /**
   * @param {Error} error
   */
  function fail(error) {
    if (failure !== null) return
    failure = error
    settle()
  }

  function settle() {
    while (waiters.length > 0 && (queue.length > 0 || failure !== null || closed)) {
      const waiter = waiters.shift()
      clearTimeout(waiter.timer)
      if (queue.length > 0) waiter.resolve(queue.shift())
      else waiter.reject(failure ?? new Error('the mux socket closed'))
    }
  }

  /**
   * @param {{ opcode: number, payload: Buffer, fin: boolean }} frame
   */
  function deliver(frame) {
    queue.push(frame)
    settle()
  }

  function parse() {
    while (failure === null) {
      if (buffer.length < 2) return

      const first = buffer[0]
      const second = buffer[1]
      const fin = (first & 0x80) !== 0
      const opcode = first & 0x0f
      const masked = (second & 0x80) !== 0
      let length = second & 0x7f
      let offset = 2

      if (length === 126) {
        if (buffer.length < 4) return
        length = buffer.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (buffer.length < 10) return
        const big = buffer.readBigUInt64BE(2)
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
          fail(new Error('the Host sent a frame that is too large'))
          return
        }
        length = Number(big)
        offset = 10
      }

      /** @type {Buffer | undefined} */
      let mask
      if (masked) {
        if (buffer.length < offset + 4) return
        mask = buffer.subarray(offset, offset + 4)
        offset += 4
      }

      if (buffer.length < offset + length) return

      let payload = Buffer.from(buffer.subarray(offset, offset + length))
      if (mask !== undefined) {
        for (let index = 0; index < payload.length; index += 1) {
          payload[index] ^= mask[index % 4]
        }
      }
      buffer = buffer.subarray(offset + length)

      // Control frames are never fragmented and are delivered immediately.
      if (opcode >= 0x8) {
        deliver({ opcode, payload, fin })
        continue
      }

      if (opcode === 0x0) {
        if (fragmentOpcode === null) {
          fail(new Error('the Host sent an unexpected continuation frame'))
          return
        }
        fragments.push(payload)
        if (fin) {
          const complete = Buffer.concat(fragments)
          deliver({ opcode: fragmentOpcode, payload: complete, fin: true })
          fragmentOpcode = null
          fragments = []
        }
        continue
      }

      if (!fin) {
        fragmentOpcode = opcode
        fragments = [payload]
        continue
      }

      deliver({ opcode, payload, fin })
    }
  }

  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    parse()
  })
  socket.on('error', fail)
  socket.on('close', () => {
    closed = true
    settle()
  })

  parse()

  return {
    get closed() {
      return closed
    },
    /**
     * Resolve the next complete frame, or null when the timeout expires. A
     * closed socket rejects so a liveness check cannot pass by accident.
     *
     * @param {number} timeoutMs
     * @returns {Promise<{ opcode: number, payload: Buffer, fin: boolean } | null>}
     */
    next(timeoutMs) {
      if (queue.length > 0) return Promise.resolve(queue.shift())
      if (failure !== null) return Promise.reject(failure)
      if (closed) return Promise.reject(new Error('the mux socket closed'))
      if (timeoutMs <= 0) return Promise.resolve(null)

      return new Promise((resolve, reject) => {
        const waiter = {
          resolve,
          reject,
          timer: setTimeout(() => {
            const index = waiters.indexOf(waiter)
            if (index !== -1) waiters.splice(index, 1)
            resolve(null)
          }, timeoutMs),
        }
        waiters.push(waiter)
      })
    },
  }
}

/**
 * A masked client frame. The test only sends short text and Pong frames, so a
 * seven-bit length is sufficient.
 *
 * @param {number} opcode
 * @param {Buffer} payload
 * @returns {Buffer}
 */
function maskedFrame(opcode, payload) {
  assert.ok(payload.length < 126, 'a test frame must fit a seven-bit length')
  const mask = randomBytes(4)
  const masked = Buffer.alloc(payload.length)
  for (let index = 0; index < payload.length; index += 1) {
    masked[index] = payload[index] ^ mask[index % 4]
  }
  return Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | payload.length]), mask, masked])
}

/**
 * Open the WebSocket mux through the proxy, open the `$events` stream, wait for
 * its ready item, then keep the socket alive across several Pings. Answering a
 * Ping is the activity the Host's heartbeat requires, so a seven-second window
 * with at least one answered Ping proves the relayed channel stays connected.
 *
 * @param {number} port
 */
async function exerciseMux(port) {
  const socket = connect({ host: '127.0.0.1', port })
  socket.on('error', () => {})

  try {
    await once(socket, 'connect')

    socket.write(
      [
        'GET /api/remote.mux HTTP/1.1',
        `Host: 127.0.0.1:${port}`,
        `Origin: http://127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${CLIENT_KEY}`,
        'Sec-WebSocket-Version: 13',
        'Sec-WebSocket-Protocol: dsh.remote.mux',
        '',
        '',
      ].join('\r\n'),
    )

    const { head, rest } = await readHead(socket)
    const parsed = parseHead(head)
    assert.equal(parsed.status, 101, `the mux upgrade was refused with status ${parsed.status}`)
    assert.equal(parsed.headers['sec-websocket-accept'], CLIENT_ACCEPT)
    assert.equal(parsed.headers['sec-websocket-protocol'], 'dsh.remote.mux')

    const frames = createFrameReader(socket, rest)
    const open = {
      type: 'open',
      streamId: 'events',
      endpoint: '$events',
      payload: { args: {} },
    }
    socket.write(maskedFrame(0x1, Buffer.from(JSON.stringify(open))))

    const readyDeadline = Date.now() + STARTUP_TIMEOUT_MS
    let ready = false

    while (!ready) {
      const remaining = readyDeadline - Date.now()
      if (remaining <= 0) assert.fail('timed out waiting for the $events ready item')

      /** @type {{ opcode: number, payload: Buffer, fin: boolean } | null} */
      let frame
      try {
        frame = await frames.next(remaining)
      } catch {
        assert.fail('the mux socket closed before the $events stream was ready')
      }
      if (frame === null) assert.fail('timed out waiting for the $events ready item')

      if (frame.opcode === 0x9) {
        socket.write(maskedFrame(0xa, frame.payload))
        continue
      }
      if (frame.opcode === 0x8) {
        assert.fail('the mux socket closed before the $events stream was ready')
      }
      if (frame.opcode !== 0x1) continue

      /** @type {any} */
      let message
      try {
        message = JSON.parse(frame.payload.toString('utf8'))
      } catch {
        continue
      }

      if (message.type === 'error' && message.streamId === 'events') {
        assert.fail(`the $events stream failed with ${message.error?.code ?? 'an unknown error'}`)
      }
      if (
        message.type === 'item'
        && message.streamId === 'events'
        && message.value?.type === 'ready'
      ) {
        assert.equal(typeof message.value.clientId, 'string')
        ready = true
      }
    }

    const livenessDeadline = Date.now() + LIVENESS_WINDOW_MS
    let pings = 0

    while (Date.now() < livenessDeadline) {
      /** @type {{ opcode: number, payload: Buffer, fin: boolean } | null} */
      let frame
      try {
        frame = await frames.next(livenessDeadline - Date.now())
      } catch {
        assert.fail('the mux socket closed before the liveness window ended')
      }
      if (frame === null) break

      if (frame.opcode === 0x8) {
        assert.fail('the Host closed the mux socket before the liveness window ended')
      }
      if (frame.opcode === 0x9) {
        pings += 1
        socket.write(maskedFrame(0xa, frame.payload))
      }
    }

    assert.equal(frames.closed, false, 'the mux socket closed during the liveness window')
    assert.ok(
      pings >= 1,
      `the Host sent no Ping within ${LIVENESS_WINDOW_MS} ms, so the liveness check did not run`,
    )
  } finally {
    socket.destroy()
  }
}

test(
  'proxies the real DSH web GUI, unary RPC and event mux',
  { timeout: TEST_TIMEOUT_MS },
  async (t) => {
    if (SKIP_REASON !== null) {
      t.diagnostic(SKIP_REASON)
      t.skip(SKIP_REASON)
      return
    }

    const origin = parseOrigin()
    const port = await freePort()
    const ctx = createFakeContext(origin, token)

    apply(ctx, { listeners: [{ address: '127.0.0.1', port }] })
    t.after(() => {
      for (const effect of ctx.effects.splice(0).reverse()) effect.dispose()
    })

    await t.test('serves the GUI index through the proxy', async () => {
      const response = await requestDuringStartup(port, { path: '/' })

      assert.equal(response.status, 200, 'the GUI index did not load through the proxy')
      assert.match(String(response.headers['content-type']), /text\/html/i)

      const html = response.body.toString('utf8')
      // Use includes with a fixed message so a failure never prints the index,
      // and the promise that no cookie or token is echoed does not depend on
      // what the Host happens to put in its HTML.
      assert.ok(html.includes('<div id="root"'), 'the served HTML has no GUI root element')
      assert.ok(html.includes('__DSH_BOOT__'), 'the served HTML has no DSH boot marker')
    })

    await t.test('opens and confirms a session through the unary RPC channel', async () => {
      const created = await callRpc(port, 'session/create', { request: {} })
      assert.equal(typeof created.sessionId, 'string', 'session/create returned no session id')
      assert.ok(created.sessionId.length > 0, 'session/create returned an empty session id')

      const listed = await callRpc(port, 'session/list', { _request: {} })
      assert.ok(Array.isArray(listed.items), 'session/list returned no items array')
      assert.ok(
        listed.items.some((item) => item.sessionId === created.sessionId),
        'session/list did not confirm the session created over RPC',
      )
    })

    await t.test('keeps the RPC channel and event stream connected over the mux', async () => {
      await exerciseMux(port)
    })
  },
)
