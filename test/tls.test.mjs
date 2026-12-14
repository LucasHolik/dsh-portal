import assert from 'node:assert/strict'
import { X509Certificate } from 'node:crypto'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { apply } from '../src/index.js'

const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url))
const certFile = join(fixtures, 'test-only-cert.pem')
const keyFile = join(fixtures, 'test-only-key.pem')
const rotatedCertFile = join(fixtures, 'test-only-rotated-cert.pem')
const rotatedKeyFile = join(fixtures, 'test-only-rotated-key.pem')

const EXPECTED_FINGERPRINT = new X509Certificate(readFileSync(certFile)).fingerprint256
const ROTATED_FINGERPRINT = new X509Certificate(readFileSync(rotatedCertFile)).fingerprint256

const TOKEN = 'known-test-token-4f8c2'
const COOKIE_NAME = 'dsh_portal_session'
const STUB_BODY = 'dsh-portal stub origin\n'

/**
 * A minimal Host context: `effect` runs the callback immediately, stores the
 * disposer and records the effect registration. `webServer` and `connection`
 * are stubbed even when a test never reaches the proxy, because activation
 * always captures them.
 *
 * @param {{ origin?: string }} [options]
 */
function createFakeContext({ origin = 'http://127.0.0.1:9' } = {}) {
  /** @type {{ name: string | undefined, dispose: () => void }[]} */
  const effects = []

  return {
    effects,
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
 * @param {import('node:test').TestContext} t
 */
async function startStubOrigin(t) {
  /** @type {string | null} */
  let validCookie = null
  let exchanges = 0
  let requests = 0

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

    requests += 1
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
  t.after(() => closeQuietly(server))

  const address = /** @type {import('node:net').AddressInfo} */ (server.address())
  return {
    origin: `http://127.0.0.1:${address.port}`,
    server,
    get requests() {
      return requests
    },
  }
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
 * Request `/` from a loopback listener and collect the whole response. A fresh
 * connection is used every time, so an HTTPS request always performs a new
 * handshake rather than reusing an earlier TLS session.
 *
 * @param {number} port
 * @param {{ tls?: boolean }} [options]
 * @returns {Promise<{ status: number | undefined, headers: import('node:http').IncomingHttpHeaders, body: string, fingerprint: string | undefined }>}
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
        agent: false,
        ...(tls ? { rejectUnauthorized: false } : {}),
      },
      (response) => {
        const socket = /** @type {import('node:tls').TLSSocket} */ (response.socket)
        const fingerprint = tls ? socket.getPeerCertificate().fingerprint256 : undefined
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => {
          body += chunk
        })
        response.on('end', () => {
          resolve({ status: response.statusCode, headers: response.headers, body, fingerprint })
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
 * Activate a single failing TLS listener and prove it left nothing behind: the
 * effect was not registered, the port is not bound and the error is thrown
 * rather than swallowed.
 *
 * @param {ReturnType<typeof createFakeContext>} ctx
 * @param {number} port
 * @param {{ certFile: string, keyFile: string }} tls
 * @returns {Promise<Error>}
 */
async function activateExpectingFailure(ctx, port, tls) {
  let thrown
  try {
    apply(ctx, { listeners: [{ address: '127.0.0.1', port, tls }] })
  } catch (error) {
    thrown = error
  }

  assert.ok(thrown instanceof Error, 'expected activation to fail with an Error')
  assert.deepEqual(ctx.effects, [], 'a failed activation must not register an effect')
  await expectRefused(port)
  return thrown
}

test('completes an HTTPS handshake and proxies the request to the origin', async (t) => {
  const [port] = await freePorts(1)
  const stub = await startStubOrigin(t)
  const ctx = createFakeContext({ origin: stub.origin })

  apply(ctx, {
    listeners: [{ address: '127.0.0.1', port, tls: { certFile, keyFile } }],
  })

  try {
    const response = await get(port, { tls: true })
    assert.equal(response.status, 200)
    assert.equal(response.body, STUB_BODY)
    assert.equal(response.fingerprint, EXPECTED_FINGERPRINT)
    assert.equal(stub.requests, 1)
  } finally {
    disposeEffects(ctx)
    await expectRefused(port)
  }
})

test('runs an HTTP listener and an HTTPS listener at the same time', async (t) => {
  const [plainPort, securePort] = await freePorts(2)
  const stub = await startStubOrigin(t)
  const ctx = createFakeContext({ origin: stub.origin })

  apply(ctx, {
    listeners: [
      { address: '127.0.0.1', port: plainPort },
      { address: '127.0.0.1', port: securePort, tls: { certFile, keyFile } },
    ],
  })

  try {
    const plain = await get(plainPort)
    assert.equal(plain.status, 200)
    assert.equal(plain.body, STUB_BODY)
    assert.equal(plain.fingerprint, undefined)

    const secure = await get(securePort, { tls: true })
    assert.equal(secure.status, 200)
    assert.equal(secure.body, STUB_BODY)
    assert.equal(secure.fingerprint, EXPECTED_FINGERPRINT)
  } finally {
    disposeEffects(ctx)
    await Promise.all([expectRefused(plainPort), expectRefused(securePort)])
  }
})

test('refuses a plain HTTP client on a TLS listener and keeps serving HTTPS', async (t) => {
  const [port] = await freePorts(1)
  const stub = await startStubOrigin(t)
  const ctx = createFakeContext({ origin: stub.origin })

  apply(ctx, {
    listeners: [{ address: '127.0.0.1', port, tls: { certFile, keyFile } }],
  })

  try {
    await assert.rejects(
      get(port),
      Error,
      'no listener silently serves plain HTTP when TLS is configured',
    )

    // The same listener still answers a real handshake afterwards.
    const response = await get(port, { tls: true })
    assert.equal(response.status, 200)
    assert.equal(response.body, STUB_BODY)
    assert.equal(response.fingerprint, EXPECTED_FINGERPRINT)
  } finally {
    disposeEffects(ctx)
    await expectRefused(port)
  }
})

test('rejects a missing certificate or key file, naming it, and binds nothing', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-portal-tls-'))
  try {
    const missingCert = join(directory, 'absent-cert.pem')
    const missingKey = join(directory, 'absent-key.pem')

    const missingCertPort = (await freePorts(1))[0]
    const certError = await activateExpectingFailure(createFakeContext(), missingCertPort, {
      certFile: missingCert,
      keyFile,
    })
    assert.ok(
      certError.message.includes(missingCert),
      `message "${certError.message}" should name ${missingCert}`,
    )

    const missingKeyPort = (await freePorts(1))[0]
    const keyError = await activateExpectingFailure(createFakeContext(), missingKeyPort, {
      certFile,
      keyFile: missingKey,
    })
    assert.ok(
      keyError.message.includes(missingKey),
      `message "${keyError.message}" should name ${missingKey}`,
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('rejects an empty certificate or key file, naming both files, and binds nothing', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-portal-tls-'))
  try {
    const emptyCert = join(directory, 'empty-cert.pem')
    const emptyKey = join(directory, 'empty-key.pem')
    writeFileSync(emptyCert, '')
    writeFileSync(emptyKey, '')

    const cases = [
      { tls: { certFile: emptyCert, keyFile }, named: [emptyCert, keyFile] },
      { tls: { certFile, keyFile: emptyKey }, named: [certFile, emptyKey] },
    ]

    for (const { tls, named } of cases) {
      const port = (await freePorts(1))[0]
      const error = await activateExpectingFailure(createFakeContext(), port, tls)
      for (const file of named) {
        assert.ok(error.message.includes(file), `message "${error.message}" should name ${file}`)
      }
      assert.match(error.message, /empty/)
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('rejects an unreadable certificate file, naming it, and binds nothing', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-portal-tls-'))
  try {
    // A directory cannot be read as a file, which makes the file unreadable
    // even when the tests run as a user who could read a 0o000 file.
    const unreadableCert = join(directory, 'unreadable-cert.pem')
    mkdirSync(unreadableCert)

    const port = (await freePorts(1))[0]
    const error = await activateExpectingFailure(createFakeContext(), port, {
      certFile: unreadableCert,
      keyFile,
    })

    assert.ok(
      error.message.includes(unreadableCert),
      `message "${error.message}" should name ${unreadableCert}`,
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('rejects malformed PEM material, naming the offending file, and binds nothing', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-portal-tls-'))
  try {
    const malformedCert = join(directory, 'malformed-cert.pem')
    const malformedKey = join(directory, 'malformed-key.pem')
    writeFileSync(malformedCert, 'this is not a certificate\n')
    writeFileSync(malformedKey, 'this is not a key\n')

    const certPort = (await freePorts(1))[0]
    const certError = await activateExpectingFailure(createFakeContext(), certPort, {
      certFile: malformedCert,
      keyFile,
    })
    assert.match(certError.message, /cannot parse TLS certificate/)
    assert.ok(
      certError.message.includes(malformedCert),
      `message "${certError.message}" should name ${malformedCert}`,
    )

    const keyPort = (await freePorts(1))[0]
    const keyError = await activateExpectingFailure(createFakeContext(), keyPort, {
      certFile,
      keyFile: malformedKey,
    })
    assert.match(keyError.message, /cannot parse TLS key/)
    assert.ok(
      keyError.message.includes(malformedKey),
      `message "${keyError.message}" should name ${malformedKey}`,
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('rejects a key that does not match the certificate, naming both files, and binds nothing', async () => {
  assert.notEqual(
    ROTATED_FINGERPRINT,
    EXPECTED_FINGERPRINT,
    'the rotated fixture must be a different certificate for this test to mean anything',
  )

  const [port] = await freePorts(1)
  const error = await activateExpectingFailure(createFakeContext(), port, {
    certFile,
    keyFile: rotatedKeyFile,
  })

  assert.match(error.message, /does not match/)
  assert.ok(error.message.includes(certFile), `message "${error.message}" should name ${certFile}`)
  assert.ok(
    error.message.includes(rotatedKeyFile),
    `message "${error.message}" should name ${rotatedKeyFile}`,
  )
})

test('closes an earlier listener when a later TLS listener fails to activate', async () => {
  const [plainPort, securePort] = await freePorts(2)
  const ctx = createFakeContext()

  assert.throws(
    () =>
      apply(ctx, {
        listeners: [
          { address: '127.0.0.1', port: plainPort },
          { address: '127.0.0.1', port: securePort, tls: { certFile, keyFile: rotatedKeyFile } },
        ],
      }),
    /does not match/,
  )

  assert.deepEqual(ctx.effects, [])
  await expectRefused(plainPort)
  await expectRefused(securePort)
})

test('serves the activated certificate after the files are rotated and removed', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-portal-tls-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))

  const liveCert = join(directory, 'live-cert.pem')
  const liveKey = join(directory, 'live-key.pem')
  copyFileSync(certFile, liveCert)
  copyFileSync(keyFile, liveKey)

  const [port] = await freePorts(1)
  const stub = await startStubOrigin(t)
  const ctx = createFakeContext({ origin: stub.origin })

  apply(ctx, {
    listeners: [{ address: '127.0.0.1', port, tls: { certFile: liveCert, keyFile: liveKey } }],
  })

  try {
    const initial = await get(port, { tls: true })
    assert.equal(initial.status, 200)
    assert.equal(initial.fingerprint, EXPECTED_FINGERPRINT)

    // Rotate both files. A listener that re-read them on handshake would now
    // present the rotated certificate.
    copyFileSync(rotatedCertFile, liveCert)
    copyFileSync(rotatedKeyFile, liveKey)

    const rotated = await get(port, { tls: true })
    assert.equal(rotated.status, 200)
    assert.equal(rotated.body, STUB_BODY)
    assert.equal(rotated.fingerprint, EXPECTED_FINGERPRINT)

    // Remove the files entirely: a re-read would fail the handshake.
    unlinkSync(liveCert)
    unlinkSync(liveKey)

    const removed = await get(port, { tls: true })
    assert.equal(removed.status, 200)
    assert.equal(removed.body, STUB_BODY)
    assert.equal(removed.fingerprint, EXPECTED_FINGERPRINT)
  } finally {
    disposeEffects(ctx)
    await expectRefused(port)
  }
})

test('reads TLS material once at activation and reuses it across a retry', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-portal-tls-retry-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))

  const liveCert = join(directory, 'live-cert.pem')
  const liveKey = join(directory, 'live-key.pem')
  copyFileSync(certFile, liveCert)
  copyFileSync(keyFile, liveKey)

  const blocker = createServer()
  const address = await listen(blocker, '127.0.0.1', 0)
  const port = address.port
  t.after(() => closeQuietly(blocker))

  const stub = await startStubOrigin(t)
  /** @type {string[]} */
  const entries = []
  /** @type {{ name: string | undefined, dispose: () => void }[]} */
  const effects = []
  const ctx = {
    effects,
    logger: {
      /** @param {string} message */
      info(message) {
        entries.push(message)
      },
      /** @param {string} message */
      warn(message) {
        entries.push(message)
      },
      /** @param {string} message */
      error(message) {
        entries.push(message)
      },
    },
    webServer: { getOrigin: () => stub.origin },
    connection: { authenticatedUrl: (url) => `${url}/?token=${TOKEN}` },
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

  apply(
    ctx,
    {
      listeners: [{ address: '127.0.0.1', port, tls: { certFile: liveCert, keyFile: liveKey } }],
    },
    { retryBaseMs: 10, retryMaxMs: 20 },
  )

  try {
    await waitFor(
      () =>
        entries.some((entry) => entry.includes('retrying') && entry.includes(`127.0.0.1:${port}`)),
      'the retrying warning',
    )

    // The material was read at activation. Removing it before the retry means
    // any attempt that re-read the files would fail instead of serving the
    // original certificate.
    unlinkSync(liveCert)
    unlinkSync(liveKey)

    await closeQuietly(blocker)
    const response = await waitForHttps(port)
    assert.equal(response.status, 200)
    assert.equal(response.body, STUB_BODY)
    assert.equal(response.fingerprint, EXPECTED_FINGERPRINT)
  } finally {
    disposeEffects(ctx)
    await closeQuietly(blocker)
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
 * @param {number} [timeoutMs]
 * @returns {Promise<{ status: number | undefined, headers: import('node:http').IncomingHttpHeaders, body: string, fingerprint: string | undefined }>}
 */
async function waitForHttps(port, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  /** @type {unknown} */
  let last
  while (Date.now() < deadline) {
    try {
      const response = await get(port, { tls: true })
      if (response.status === 200) return response
      last = new Error(`port ${port} answered ${response.status}`)
    } catch (error) {
      last = error
    }
    await delay(10)
  }
  throw last ?? new Error(`no HTTPS response from port ${port}`)
}
