import { createPrivateKey, X509Certificate } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { createAllowGuard } from './allowlist.js'
import { probeCompatibility } from './compat.js'
import { ConfigError, resolveConfig } from './config.js'
import { createCookieSession } from './cookie.js'
import { createDeniedSocketTracker } from './denied-sockets.js'
import { createListenerSupervisor } from './listener.js'
import { createProxyHandler } from './proxy.js'
import { createUpgradeHandler } from './upgrade.js'

export const inject = ['webServer', 'connection']

/** The body of every allowlist refusal; it names no rule, token or cookie. */
const DENIED_BODY = 'dsh-portal: address not allowed\n'

/** The exact path of the read-only status route on the Host's `/api` bridge. */
const STATUS_PATH = '/api/dsh-portal/status'

/**
 * @typedef {object} PortalLogger
 * @property {(message: string) => void} [info]
 * @property {(message: string) => void} [warn]
 * @property {(message: string) => void} [error]
 */

/**
 * The exact Fetch-route seam on the Host Connection service. It is optional so
 * a Host that lacks it, or a test context that stubs only `authenticatedUrl`,
 * still activates.
 *
 * @typedef {object} PortalFetchRoute
 * @property {string} path Exact path below `/api`.
 * @property {string[]} methods Methods this route owns.
 * @property {'buffered' | 'streaming'} requestBody How the bridge presents the body.
 * @property {() => Promise<Response>} fetch Token-free handler.
 */

/**
 * @typedef {object} PortalFetchRegistry
 * @property {(route: PortalFetchRoute) => (() => void | Promise<void>)} register
 *   Registers one route and returns its disposer, which may be asynchronous.
 */

/**
 * @typedef {object} PortalContext
 * @property {(callback: () => (() => void | Promise<void>), name?: string) => unknown} effect
 * @property {PortalLogger} [logger]
 * @property {{ getOrigin: () => string }} webServer Host web server service.
 * @property {{ authenticatedUrl?: (url: string) => string, fetch?: PortalFetchRegistry }} connection Host connection service.
 * @property {(thisArg: unknown, event: string, ...args: unknown[]) => void} [emit] Host event emitter.
 */

/**
 * @typedef {object} ListenerConfig
 * @property {string} address Concrete IPv4 or IPv6 literal to bind.
 * @property {number} port Port to bind, 1 through 65535.
 * @property {{ certFile: string, keyFile: string }} [tls] Present to serve HTTPS.
 * @property {string[]} [allow] Source addresses and CIDRs allowed to reach the listener.
 */

/**
 * Internal retry tuning for tests. These values are not plugin configuration
 * and are never read from a profile.
 *
 * @typedef {object} ActivationTuning
 * @property {number} [retryBaseMs] First retry delay.
 * @property {number} [retryMaxMs] Retry delay cap.
 */

/**
 * @typedef {(request: import('node:http').IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => void} UpgradeHandler
 */

/**
 * Cordis Host plugin entry point.
 *
 * The configuration is validated synchronously, then the Host contract is
 * probed and the self-proxy check runs, all before any effect is registered.
 * A listener that cannot bind is supervised by `src/listener.js`, so the Host
 * stays up and a retryable failure recovers without a restart. An empty
 * listener list starts nothing and registers nothing.
 *
 * @param {PortalContext} ctx
 * @param {unknown} config
 * @param {ActivationTuning} [tuning] Internal retry delays for tests only.
 */
export function apply(ctx, config, tuning = {}) {
  const { listeners } = resolveConfig(config)
  if (listeners.length === 0) return

  // The probe captures the origin and its resolver once, so every later step
  // and every retry uses the same values even if the Host changes its mind in
  // the meantime.
  const { origin, resolveEntryUrl } = probeCompatibility(ctx)
  rejectSelfProxy(listeners, origin)

  // Read and validate the TLS pair once per listener, before the first server
  // exists. Every attempt then builds its server from the same buffers, so a
  // retry never touches the files (E-023).
  /** @type {Map<ListenerConfig, { cert: Buffer, key: Buffer }>} */
  const tlsMaterial = new Map()
  for (const listener of listeners) {
    if (listener.tls !== undefined) tlsMaterial.set(listener, readTlsPair(listener.tls))
  }

  const session = createCookieSession({
    origin,
    authenticatedUrl: resolveEntryUrl,
  })
  const proxyHandler = createProxyHandler({ origin, session })
  const upgrade = createUpgradeHandler({ origin, session })

  // Build one guard per listener before the effect exists. An omitted list
  // returns the shared allow-all guard, so a listener without `allow` behaves
  // exactly as before.
  /** @type {Map<ListenerConfig, import('./allowlist.js').AllowGuard>} */
  const allowGuards = new Map()
  for (const listener of listeners) {
    allowGuards.set(listener, createAllowGuard(listener.allow))
  }

  // A denied upgrade socket leaves the HTTP server's connection tracking, so
  // `server.closeAllConnections()` cannot reach it. The tracker holds those
  // sockets until they close and destroys any that are still live on disposal.
  const deniedUpgrades = createDeniedSocketTracker()

  ctx.effect(() => {
    const supervisor = createListenerSupervisor({
      listeners,
      logger: ctx.logger,
      retryBaseMs: tuning?.retryBaseMs,
      retryMaxMs: tuning?.retryMaxMs,
      createServer: (listener) =>
        createListenerServer(
          listener,
          tlsMaterial.get(listener),
          guardHttpHandler(proxyHandler, allowGuards.get(listener)),
          guardUpgradeHandler(upgrade.handler, allowGuards.get(listener), deniedUpgrades),
        ),
    })

    // The panel reads this route from a browser on the same origin. The body is
    // the supervisor's token-free snapshot and is never cached.
    const unregisterStatus = registerStatusRoute(ctx, () => supervisor.status())
    /** @type {Promise<void> | null} */
    let disposal = null

    return () => {
      if (disposal !== null) return disposal

      // Upgraded sockets are no longer tracked by the HTTP server, so the
      // relay and the denial tracker must release them before the listeners
      // close. The status disposer may return a promise on 0.3; start it now,
      // close the listeners synchronously, then await it without letting a
      // rejection interrupt the rest of the disposal.
      upgrade.close()
      deniedUpgrades.close()
      let statusDisposal
      try {
        statusDisposal = unregisterStatus?.()
      } catch {
        statusDisposal = undefined
      }
      supervisor.close()

      disposal = Promise.resolve(statusDisposal).then(
        () => undefined,
        () => undefined,
      )
      return disposal
    }
  }, 'dsh-portal.listeners')
}

/**
 * Register the read-only status route on the Host's existing `/api` bridge.
 * Registration is optional: a Host or test context without the exact Fetch
 * seam keeps activating, and the panel then reports the portal as unavailable.
 *
 * @param {PortalContext} ctx
 * @param {() => import('./listener.js').ListenerStatus[]} status
 * @returns {(() => void | Promise<void>) | null} Route disposer, or null when the seam is absent.
 */
function registerStatusRoute(ctx, status) {
  if (typeof ctx.connection?.fetch?.register !== 'function') return null

  return ctx.connection.fetch.register({
    path: STATUS_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: () =>
      Promise.resolve(
        Response.json({ listeners: status() }, { headers: { 'cache-control': 'no-store' } }),
      ),
  })
}

/**
 * Reject a listener that would bind the same endpoint the proxy dials.
 * Addresses are compared in their canonical forms, including IPv4-mapped IPv6
 * and the `localhost` spelling, so an equivalent spelling cannot slip past.
 *
 * @param {ListenerConfig[]} listeners
 * @param {string} origin Captured, validated Host origin.
 * @throws {ConfigError} When `listeners[n]` targets the origin itself.
 */
function rejectSelfProxy(listeners, origin) {
  /** @type {URL} */
  let originUrl
  try {
    originUrl = new URL(origin)
  } catch {
    // The compatibility probe already rejected an unparseable origin.
    return
  }

  const originPort =
    originUrl.port === '' ? (originUrl.protocol === 'https:' ? 443 : 80) : Number(originUrl.port)

  listeners.forEach((listener, index) => {
    if (listener.port !== originPort) return
    if (!addressesMatch(listener.address, originUrl.hostname)) return

    const field = `listeners[${index}]`
    throw new ConfigError(
      field,
      `${field} targets the Host origin ${originUrl.host}; the proxy cannot forward to itself`,
    )
  })
}

/**
 * @param {string} bound Configured listener address.
 * @param {string} hostname Origin hostname as returned by `URL`.
 * @returns {boolean}
 */
function addressesMatch(bound, hostname) {
  const listenerAddresses = unambiguousAddresses(stripZone(bound))
  const originAddresses = unambiguousAddresses(stripBrackets(stripZone(hostname)))

  return listenerAddresses.some((listenerAddress) =>
    originAddresses.some((originAddress) => sameAddress(listenerAddress, originAddress)),
  )
}

/**
 * Expand the one hostname that may stand for either loopback address.
 *
 * @param {string} address
 * @returns {string[]}
 */
function unambiguousAddresses(address) {
  return address.toLowerCase() === 'localhost' ? ['127.0.0.1', '::1'] : [address]
}

/**
 * Compare two literal addresses in one family. `BlockList` normalises IPv6
 * spelling and treats an IPv4-mapped IPv6 address as its IPv4 counterpart.
 *
 * @param {string} left
 * @param {string} right
 * @returns {boolean}
 */
function sameAddress(left, right) {
  const leftFamily = isIP(left)
  const rightFamily = isIP(right)
  if (leftFamily === 0 || rightFamily === 0) return left.toLowerCase() === right.toLowerCase()

  try {
    const block = new BlockList()
    block.addAddress(left, leftFamily === 4 ? 'ipv4' : 'ipv6')
    return block.check(right, rightFamily === 4 ? 'ipv4' : 'ipv6')
  } catch {
    return false
  }
}

/**
 * @param {string} address
 * @returns {string}
 */
function stripZone(address) {
  const index = address.indexOf('%')
  return index === -1 ? address : address.slice(0, index)
}

/**
 * @param {string} hostname
 * @returns {string}
 */
function stripBrackets(hostname) {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
}

/**
 * Wrap the HTTP proxy so a request outside the listener's allowlist is answered
 * with a short, token-free `403` before the proxy sees it. The allow-all guard
 * makes this a pass-through for a listener that omits `allow`.
 *
 * @param {(request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse) => void} handler
 * @param {import('./allowlist.js').AllowGuard} guard
 * @returns {(request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse) => void}
 */
function guardHttpHandler(handler, guard) {
  return function guardedHttp(request, response) {
    if (guard.allows(request.socket.remoteAddress)) {
      handler(request, response)
      return
    }
    denyHttp(request, response)
  }
}

/**
 * Wrap the upgrade relay so a handshake outside the listener's allowlist gets a
 * raw `403` and the socket closes, without dialling the origin or leaving an
 * unhandled error behind (B-004, E-021). The denied socket is tracked so
 * disposal can destroy it even when the peer keeps its end open.
 *
 * @param {UpgradeHandler} handler
 * @param {import('./allowlist.js').AllowGuard} guard
 * @param {ReturnType<typeof createDeniedSocketTracker>} denied
 * @returns {UpgradeHandler}
 */
function guardUpgradeHandler(handler, guard, denied) {
  return function guardedUpgrade(request, socket, head) {
    if (guard.allows(socket.remoteAddress)) {
      handler(request, socket, head)
      return
    }
    denied.track(socket)
    denyUpgrade(socket)
  }
}

/**
 * Answer a denied HTTP request. The body names no rule, token or cookie, and
 * the request is drained so its socket is not held open. Error absorbers keep a
 * client abort from becoming an unhandled event on either stream.
 *
 * @param {import('node:http').IncomingMessage} request
 * @param {import('node:http').ServerResponse} response
 */
function denyHttp(request, response) {
  request.on('error', absorbError)
  response.on('error', absorbError)
  request.resume()

  if (response.headersSent || response.writableEnded || response.destroyed) {
    if (!response.writableEnded) response.destroy()
    return
  }

  try {
    response.writeHead(403, {
      'content-type': 'text/plain; charset=utf-8',
      'content-length': Buffer.byteLength(DENIED_BODY),
      'cache-control': 'no-store',
    })
    response.end(DENIED_BODY)
  } catch {
    response.destroy()
  }
}

/**
 * Answer a denied upgrade with a raw `403` and release the socket. Node removes
 * its own socket error listener when it emits `upgrade`, so one is kept until
 * the socket closes: a reset after this refusal must never exit the Host. The
 * refusal is flushed and then the socket is destroyed, because an upgraded
 * socket is no longer tracked by the HTTP server and a peer that keeps its end
 * open would otherwise hold a server-side handle until it chooses to leave.
 *
 * @param {import('node:stream').Duplex} socket
 */
function denyUpgrade(socket) {
  if (socket.destroyed) return

  socket.on('error', absorbError)
  socket.once('close', () => socket.off('error', absorbError))

  const head =
    'HTTP/1.1 403 Forbidden\r\n' +
    'content-type: text/plain; charset=utf-8\r\n' +
    `content-length: ${Buffer.byteLength(DENIED_BODY)}\r\n` +
    'cache-control: no-store\r\n' +
    'connection: close\r\n' +
    '\r\n'

  try {
    // The callback runs once the refusal has been flushed, so destroying here
    // cannot truncate it. A client that never closes its own end still gets a
    // finished response and a closed connection.
    socket.end(`${head}${DENIED_BODY}`, () => destroyQuietly(socket))
  } catch {
    destroyQuietly(socket)
  }
}

/**
 * Build one server for one attempt. The HTTPS server is constructed from the
 * already validated in-memory material, never from the file paths. The upgrade
 * relay is attached per listener because each listener has its own allowlist
 * guard.
 *
 * @param {ListenerConfig} listener
 * @param {{ cert: Buffer, key: Buffer } | undefined} material
 * @param {(request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse) => void} handler
 * @param {UpgradeHandler} upgradeHandler
 * @returns {import('node:http').Server}
 */
function createListenerServer(listener, material, handler, upgradeHandler) {
  /** @type {import('node:http').Server} */
  let server
  if (material === undefined) {
    server = createHttpServer(handler)
  } else {
    try {
      server = createHttpsServer(material, handler)
    } catch (cause) {
      throw new Error(
        `dsh-portal: cannot create an HTTPS listener from TLS certificate file ${listener.tls?.certFile} and TLS key file ${listener.tls?.keyFile}: ${describeError(cause)}`,
        { cause },
      )
    }
  }

  server.on('upgrade', upgradeHandler)
  return server
}

/**
 * Read the PEM material once, at activation, and prove the key belongs to the
 * certificate. The buffers are handed to every server attempt, which never
 * re-reads the files. A missing or unreadable file names that file; empty
 * content and a mismatched pair name both, because either could be the culprit.
 *
 * @param {{ certFile: string, keyFile: string }} tls
 * @returns {{ cert: Buffer, key: Buffer }}
 */
function readTlsPair(tls) {
  const cert = readTlsFile(tls.certFile, 'TLS certificate')
  const key = readTlsFile(tls.keyFile, 'TLS key')

  if (cert.length === 0 || key.length === 0) {
    const empty = cert.length === 0 ? tls.certFile : tls.keyFile
    throw new Error(
      `dsh-portal: TLS certificate file ${tls.certFile} and TLS key file ${tls.keyFile} must both contain PEM material; ${empty} is empty`,
    )
  }

  const certificate = parseTlsCertificate(cert, tls.certFile)
  const privateKey = parseTlsKey(key, tls.keyFile)
  if (!certificate.checkPrivateKey(privateKey)) {
    throw new Error(
      `dsh-portal: TLS key file ${tls.keyFile} does not match TLS certificate file ${tls.certFile}`,
    )
  }

  return { cert, key }
}

/**
 * @param {Buffer} cert
 * @param {string} certFile
 * @returns {X509Certificate}
 */
function parseTlsCertificate(cert, certFile) {
  try {
    return new X509Certificate(cert)
  } catch (cause) {
    throw new Error(
      `dsh-portal: cannot parse TLS certificate file ${certFile}: ${describeError(cause)}`,
      { cause },
    )
  }
}

/**
 * @param {Buffer} key
 * @param {string} keyFile
 * @returns {import('node:crypto').KeyObject}
 */
function parseTlsKey(key, keyFile) {
  try {
    return createPrivateKey(key)
  } catch (cause) {
    throw new Error(`dsh-portal: cannot parse TLS key file ${keyFile}: ${describeError(cause)}`, {
      cause,
    })
  }
}

/**
 * @param {string} file
 * @param {string} label
 * @returns {Buffer}
 */
function readTlsFile(file, label) {
  try {
    return readFileSync(file)
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause)
    throw new Error(`dsh-portal: cannot read ${label} file ${file}: ${reason}`, { cause })
  }
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function describeError(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Swallow an error that a denial path has already handled, so a late client
 * reset cannot become an unhandled event.
 */
function absorbError() {}

/**
 * Destroy a stream without letting teardown raise an error.
 *
 * @param {{ destroy?: () => void } | null | undefined} stream
 */
function destroyQuietly(stream) {
  if (stream === null || stream === undefined) return
  try {
    stream.destroy?.()
  } catch {
    // The stream is already gone; there is nothing left to release.
  }
}
