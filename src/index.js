import { createServer as createHttpServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { createAllowGuard } from './allowlist.js'
import { probeCompatibility } from './compat.js'
import { resolveConfig } from './config.js'
import { createCookieSession } from './cookie.js'
import { createDeniedSocketTracker } from './denied-sockets.js'
import { createConfigurationEditor, EditorError } from './editor.js'
import { createListenerSupervisor } from './listener.js'
import { createProxyHandler } from './proxy.js'
import { createUpgradeHandler } from './upgrade.js'
import { validateListeners } from './validate.js'

export const inject = ['webServer', 'connection']

/** The body of every allowlist refusal; it names no rule, token or cookie. */
const DENIED_BODY = 'dsh-portal: address not allowed\n'

/** The exact path of the read-only status route on the Host's `/api` bridge. */
const STATUS_PATH = '/api/dsh-portal/status'

/** The exact path of the listener configuration route on the same bridge. */
const CONFIG_PATH = '/api/dsh-portal/config'

/** The largest JSON body the configuration route accepts. */
const MAX_CONFIG_BODY_BYTES = 64 * 1024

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
 * @property {(name: string) => unknown} [get] Host service lookup.
 * @property {{ entry?: object }} [fiber] Current plugin fiber.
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
 * listener list starts nothing; when the exact Fetch seam exists it still
 * registers the effect and the status and configuration routes so the owner can
 * add the first listener from Settings (D-025).
 *
 * @param {PortalContext} ctx
 * @param {unknown} config
 * @param {ActivationTuning} [tuning] Internal retry delays for tests only.
 */
export function apply(ctx, config, tuning = {}) {
  const { listeners } = resolveConfig(config)
  const hasFetchSeam = typeof ctx.connection?.fetch?.register === 'function'

  if (listeners.length === 0) {
    // Without the Fetch seam an empty configuration stays a no-effect
    // registration. With it, both routes exist so the first listener can be
    // added later, but no listener, proxy, session or TLS read is prepared and
    // the entry-URL seam is not probed until a save actually needs it.
    if (!hasFetchSeam) return

    const editor = createConfigurationEditor({ ctx, origin: null, listeners })
    ctx.effect(() => {
      const disposeRoutes = registerRoutes(ctx, {
        status: () => [],
        editor,
        configRoute: exposesConfigSurface(ctx),
      })
      /** @type {Promise<void> | null} */
      let disposal = null

      return () => {
        if (disposal !== null) return disposal
        let routesDisposal
        try {
          routesDisposal = disposeRoutes?.()
        } catch {
          routesDisposal = undefined
        }
        disposal = Promise.resolve(routesDisposal).then(
          () => undefined,
          () => undefined,
        )
        return disposal
      }
    }, 'dsh-portal.listeners')
    return
  }

  // The probe captures the origin and its resolver once, so every later step
  // and every retry uses the same values even if the Host changes its mind in
  // the meantime.
  const { origin, resolveEntryUrl } = probeCompatibility(ctx)

  // Read and validate the TLS pair once per listener, before the first server
  // exists. Every attempt then builds its server from the same buffers, so a
  // retry never touches the files (E-023).
  const tlsMaterial = validateListeners(listeners, origin)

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

    // The panel reads the status route from a browser on the same origin. The
    // body is the supervisor's token-free snapshot and is never cached. The
    // configuration route sits beside it on the same authenticated bridge.
    const disposeRoutes = registerRoutes(ctx, {
      status: () => supervisor.status(),
      editor: createConfigurationEditor({ ctx, origin, listeners }),
      configRoute: exposesConfigSurface(ctx),
    })
    /** @type {Promise<void> | null} */
    let disposal = null

    return () => {
      if (disposal !== null) return disposal

      // Upgraded sockets are no longer tracked by the HTTP server, so the
      // relay and the denial tracker must release them before the listeners
      // close. A route disposer may return a promise on 0.3; start both now,
      // close the listeners synchronously, then await them without letting a
      // rejection interrupt the rest of the disposal.
      upgrade.close()
      deniedUpgrades.close()
      let routesDisposal
      try {
        routesDisposal = disposeRoutes?.()
      } catch {
        routesDisposal = undefined
      }
      supervisor.close()

      disposal = Promise.resolve(routesDisposal).then(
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
 * Register the owner-authenticated listener configuration route on the same
 * `/api` bridge as the status route. It exists only when the exact Fetch seam
 * exists, so a Host without it stays active with the old surface.
 *
 * @param {PortalContext} ctx
 * @param {ReturnType<typeof createConfigurationEditor>} editor
 * @returns {(() => void | Promise<void>) | null} Route disposer, or null when the seam is absent.
 */
function registerConfigRoute(ctx, editor) {
  if (typeof ctx.connection?.fetch?.register !== 'function') return null

  return ctx.connection.fetch.register({
    path: CONFIG_PATH,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: (request) => handleConfigRequest(request, editor),
  })
}

/**
 * Whether a context exposes the seams that can carry configuration editing.
 * A context with neither a service lookup nor a plugin fiber cannot offer an
 * editor or an entry, so the status route stays its only registration.
 *
 * @param {PortalContext} ctx
 * @returns {boolean}
 */
function exposesConfigSurface(ctx) {
  if (typeof ctx?.get === 'function') return true
  try {
    return ctx?.fiber !== undefined && ctx?.fiber !== null
  } catch {
    return false
  }
}

/**
 * Register the status route and, when the context can carry it, the
 * configuration route in one effect. Their disposers are started together and
 * awaited together, and repeated disposal reuses the same promise.
 *
 * @param {PortalContext} ctx
 * @param {{
 *   status: () => import('./listener.js').ListenerStatus[],
 *   editor: ReturnType<typeof createConfigurationEditor>,
 *   configRoute: boolean,
 * }} options
 * @returns {(() => Promise<void>) | null} Combined asynchronous disposer.
 */
function registerRoutes(ctx, { status, editor, configRoute }) {
  if (typeof ctx.connection?.fetch?.register !== 'function') return null

  /** @type {(() => void | Promise<void>)[]} */
  const disposers = []
  const statusDisposer = registerStatusRoute(ctx, status)
  if (statusDisposer !== null && statusDisposer !== undefined) disposers.push(statusDisposer)
  if (configRoute) {
    const configDisposer = registerConfigRoute(ctx, editor)
    if (configDisposer !== null && configDisposer !== undefined) disposers.push(configDisposer)
  }
  if (disposers.length === 0) return null

  let disposal = null
  return () => {
    if (disposal !== null) return disposal

    const pending = []
    for (const dispose of disposers) {
      try {
        pending.push(Promise.resolve(dispose()))
      } catch {
        // One route's synchronous failure must not skip the other route.
      }
    }
    disposal = Promise.allSettled(pending).then(() => undefined)
    return disposal
  }
}

/**
 * Answer one request on the configuration route. GET reads the current
 * listeners and editability; POST validates the body, saves through the editor
 * adapter and returns the saved listeners. Every response is uncached, and an
 * error is a safe code and message without a token, cookie, PEM content or
 * stack trace.
 *
 * @param {Request} request
 * @param {ReturnType<typeof createConfigurationEditor>} editor
 * @returns {Promise<Response>}
 */
async function handleConfigRequest(request, editor) {
  try {
    if (request.method === 'GET') return jsonResponse(200, editor.read())
    if (request.method !== 'POST') {
      throw new RouteError(405, 'method-not-allowed', 'Only GET and POST are supported.', {
        headers: { allow: 'GET, POST' },
      })
    }

    const body = await readConfigBody(request)
    if (!isPlainObject(body)) {
      throw new RouteError(400, 'invalid-request', 'The request body must be a JSON object.')
    }
    if (!Array.isArray(body.listeners)) {
      throw new RouteError(
        400,
        'invalid-config',
        'listeners must be an array of listener objects',
        {
          fields: { listeners: 'listeners must be an array of listener objects' },
        },
      )
    }
    if (!Array.isArray(body.base)) {
      throw new RouteError(400, 'invalid-request', 'base must be an array of listeners.', {
        fields: { base: 'base must be an array of listeners.' },
      })
    }

    const saved = await editor.save({ listeners: body.listeners, base: body.base })
    return jsonResponse(200, { saved: true, listeners: saved.listeners })
  } catch (error) {
    if (error instanceof RouteError) {
      return errorResponse(error.status, error.code, error.message, error.fields, error.headers)
    }
    if (error instanceof EditorError) {
      return errorResponse(statusForEditorCode(error.code), error.code, error.message, error.fields)
    }
    return errorResponse(500, 'internal', 'The request could not be completed.')
  }
}

/**
 * Read and parse a bounded JSON request body. A wrong content type is refused
 * before the body is read, and an oversized body is refused before it can be
 * parsed into memory.
 *
 * @param {Request} request
 * @returns {Promise<unknown>}
 */
async function readConfigBody(request) {
  const contentType = request.headers.get('content-type')
  if (mediaType(contentType) !== 'application/json') {
    throw new RouteError(
      415,
      'unsupported-media-type',
      'Requests must use the application/json content type.',
    )
  }

  const declaredLength = request.headers.get('content-length')
  if (declaredLength !== null) {
    const length = Number(declaredLength)
    if (Number.isFinite(length) && length > MAX_CONFIG_BODY_BYTES) {
      throw new RouteError(413, 'payload-too-large', 'The request body is too large.')
    }
  }

  /** @type {string} */
  let text
  try {
    text = await request.text()
  } catch {
    throw new RouteError(400, 'invalid-request', 'The request body could not be read.')
  }
  if (Buffer.byteLength(text) > MAX_CONFIG_BODY_BYTES) {
    throw new RouteError(413, 'payload-too-large', 'The request body is too large.')
  }

  try {
    return JSON.parse(text)
  } catch {
    throw new RouteError(400, 'invalid-json', 'The request body must be valid JSON.')
  }
}

/**
 * @param {string | null} value
 * @returns {string}
 */
function mediaType(value) {
  return value === null ? '' : value.split(';', 1)[0].trim().toLowerCase()
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * @param {string} code
 * @returns {number}
 */
function statusForEditorCode(code) {
  switch (code) {
    case 'invalid-config':
      return 400
    case 'conflict':
    case 'overridden':
      return 409
    case 'unavailable':
      return 503
    case 'activation-failed':
      return 422
    default:
      return 500
  }
}

/**
 * @param {number} status
 * @param {unknown} body
 * @param {Record<string, string>} [headers]
 * @returns {Response}
 */
function jsonResponse(status, body, headers = {}) {
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store', ...headers },
  })
}

/**
 * @param {number} status
 * @param {string} code
 * @param {string} message
 * @param {Record<string, string>} [fields]
 * @param {Record<string, string>} [headers]
 * @returns {Response}
 */
function errorResponse(status, code, message, fields, headers) {
  /** @type {{ code: string, message: string, fields?: Record<string, string> }} */
  const error = { code, message }
  if (fields !== undefined) error.fields = fields
  return jsonResponse(status, { error }, headers)
}

/**
 * A request-level refusal on the configuration route.
 */
class RouteError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   * @param {{ fields?: Record<string, string>, headers?: Record<string, string> }} [options]
   */
  constructor(status, code, message, options = {}) {
    super(message)
    this.name = 'RouteError'
    this.status = status
    this.code = code
    if (options.fields !== undefined) this.fields = options.fields
    if (options.headers !== undefined) this.headers = options.headers
  }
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
