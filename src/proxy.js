import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { CompatibilityError } from './compat.js'
import { CookieExchangeError } from './cookie.js'

/**
 * Headers that belong to one connection and must never be forwarded by a
 * proxy. Names listed in the peer's `Connection` header are dropped as well,
 * because they are hop-by-hop too.
 */
const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

/** @typedef {Record<string, string | string[] | undefined>} HeaderRecord */

/**
 * The subset of the Part 2 cookie session the proxy uses.
 *
 * @typedef {object} CookieSession
 * @property {() => Promise<string>} getCookieHeader
 * @property {() => Promise<string>} refresh
 * @property {(headers: HeaderRecord) => Promise<HeaderRecord>} authorize
 * @property {(headers: HeaderRecord, send: (headers: HeaderRecord) => Promise<import('node:http').IncomingMessage>) => Promise<import('node:http').IncomingMessage>} execute
 */

/**
 * @typedef {object} ProxyOptions
 * @property {string} origin Loopback origin of the Host web server.
 * @property {CookieSession} session Owner-cookie session used to authorize
 *   forwarded requests.
 */

/**
 * Create the HTTP proxy handler for one fixed loopback origin.
 *
 * The dial target is parsed once, so no request header, absolute-form request
 * line or `Host` value from the client can change where the proxy connects.
 * Bodies are piped in both directions without buffering, and the response owns
 * its full lifecycle.
 *
 * @param {ProxyOptions} options
 * @returns {(request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse) => void}
 */
export function createProxyHandler({ origin, session }) {
  const target = new URL(origin)
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new Error(`dsh-portal: unsupported origin protocol ${target.protocol}`)
  }

  const transport = target.protocol === 'https:' ? httpsRequest : httpRequest
  // Node's URL keeps IPv6 brackets, but the socket host option must not.
  const dialHost = target.hostname.startsWith('[') ? target.hostname.slice(1, -1) : target.hostname
  const dialPort = target.port === '' ? undefined : Number(target.port)
  const authority = target.host
  const rewrittenOrigin = target.origin

  /**
   * Never throw synchronously, and never leave a rejected promise behind: a
   * client abort or origin abort must not crash the Host.
   *
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   */
  return function proxyHandler(request, response) {
    handleRequest(request, response).catch(() => {
      request.resume()
      respond(response, 502, 'the origin is unreachable')
    })
  }

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   */
  async function handleRequest(request, response) {
    /** @type {{ outbound: import('node:http').ClientRequest | null, originResponse: import('node:http').IncomingMessage | null }} */
    const state = { outbound: null, originResponse: null }

    request.on('error', () => {
      destroyQuietly(state.outbound)
      destroyQuietly(state.originResponse)
    })
    response.on('error', () => {
      destroyQuietly(state.outbound)
      destroyQuietly(state.originResponse)
    })
    response.once('close', () => {
      if (response.writableEnded) return
      if (state.outbound !== null) request.unpipe(state.outbound)
      destroyQuietly(state.originResponse)
      destroyQuietly(state.outbound)
    })

    /** @type {URL} */
    let requestUrl
    try {
      // Only the pathname and query are used, so an absolute-form request line
      // can never move the dial target.
      requestUrl = new URL(request.url ?? '/', origin)
    } catch {
      request.resume()
      respond(response, 400, 'malformed request URL')
      return
    }

    const outboundPath = `${requestUrl.pathname}${requestUrl.search}`
    const baseHeaders = rewriteRequestHeaders(request.headers, authority, rewrittenOrigin)

    if (hasRequestBody(request.headers)) {
      await forwardWithBody(request, response, outboundPath, baseHeaders, state)
    } else {
      await forwardWithoutBody(request, response, outboundPath, baseHeaders, state)
    }
  }

  /**
   * Forward a request that can safely be replayed: the session's `execute`
   * refreshes the owner cookie once on `401` and retries once.
   *
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   * @param {string} path
   * @param {HeaderRecord} baseHeaders
   * @param {{ outbound: import('node:http').ClientRequest | null, originResponse: import('node:http').IncomingMessage | null }} state
   */
  async function forwardWithoutBody(request, response, path, baseHeaders, state) {
    /**
     * @param {HeaderRecord} headers
     * @returns {Promise<import('node:http').IncomingMessage>}
     */
    const send = (headers) =>
      new Promise((resolve, reject) => {
        /** @type {import('node:http').ClientRequest} */
        let outbound
        try {
          outbound = createOutbound(request.method, path, headers)
        } catch (error) {
          reject(error)
          return
        }
        state.outbound = outbound

        outbound.once('response', (originResponse) => {
          state.originResponse = originResponse
          // The session may discard this response when it retries a 401, so it
          // needs its own guard even before the caller pipes it.
          originResponse.once('error', () => {})
          resolve(originResponse)
        })
        // Kept for the whole attempt: a late transport error must not surface
        // as an unhandled 'error'. After the response, origin errors are
        // handled where the response is piped.
        outbound.once('error', reject)
        outbound.end()
      })

    /** @type {import('node:http').IncomingMessage} */
    let originResponse
    try {
      originResponse = await session.execute(baseHeaders, send)
    } catch (error) {
      respondForFailure(request, response, error)
      return
    }

    if (response.destroyed || response.writableEnded) {
      destroyQuietly(originResponse)
      return
    }

    pipeResponse(originResponse, response, state)
  }

  /**
   * Forward a request with a body. A body cannot be replayed, so `execute` is
   * not used: the request is sent once with the cached cookie. If the origin
   * answers `401`, the client body stops flowing and is drained, the cookie is
   * refreshed so the next client request works, and that `401` is passed
   * through untouched instead of retrying a non-replayable upload.
   *
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   * @param {string} path
   * @param {HeaderRecord} baseHeaders
   * @param {{ outbound: import('node:http').ClientRequest | null, originResponse: import('node:http').IncomingMessage | null }} state
   */
  async function forwardWithBody(request, response, path, baseHeaders, state) {
    /** @type {HeaderRecord} */
    let headers
    try {
      headers = await session.authorize(baseHeaders)
    } catch (error) {
      respondForFailure(request, response, error)
      return
    }

    if (response.destroyed || response.writableEnded) {
      request.resume()
      return
    }

    /** @type {import('node:http').ClientRequest | undefined} */
    let outbound
    const originResponse = await new Promise((resolve, reject) => {
      try {
        outbound = createOutbound(request.method, path, headers)
      } catch (error) {
        reject(error)
        return
      }
      state.outbound = outbound

      outbound.once('response', (incoming) => {
        state.originResponse = incoming
        incoming.once('error', () => {})
        resolve(incoming)
      })
      outbound.once('error', reject)
      request.pipe(outbound)
    }).catch((error) => {
      if (outbound !== undefined) request.unpipe(outbound)
      destroyQuietly(outbound)
      respondForFailure(request, response, error)
      return null
    })

    if (originResponse === null) return

    if (originResponse.statusCode === 401) {
      // Stop streaming the upload, drain what the client has already sent so
      // the listener socket is not held open, and refresh once. A failed
      // refresh is not turned into a 503 here: the origin's 401 is still the
      // honest answer to this request.
      if (outbound !== undefined) request.unpipe(outbound)
      request.resume()
      try {
        await session.refresh()
      } catch {
        // The next client request will try a fresh exchange.
      }
    }

    if (response.destroyed || response.writableEnded) {
      destroyQuietly(outbound)
      destroyQuietly(originResponse)
      return
    }

    pipeResponse(originResponse, response, state)
  }

  /**
   * Copy the origin status, status message and end-to-end headers, then stream
   * the body through without buffering or re-encoding.
   *
   * @param {import('node:http').IncomingMessage} originResponse
   * @param {import('node:http').ServerResponse} response
   * @param {{ outbound: import('node:http').ClientRequest | null, originResponse: import('node:http').IncomingMessage | null }} state
   */
  function pipeResponse(originResponse, response, state) {
    if (response.destroyed || response.writableEnded || originResponse.destroyed) {
      destroyQuietly(originResponse)
      if (originResponse.destroyed && !response.writableEnded) response.destroy()
      return
    }

    const status = originResponse.statusCode ?? 502
    const headers = dropHopByHopHeaders(originResponse.headers)

    try {
      if (typeof originResponse.statusMessage === 'string' && originResponse.statusMessage !== '') {
        response.writeHead(status, originResponse.statusMessage, headers)
      } else {
        response.writeHead(status, headers)
      }
    } catch {
      destroyQuietly(originResponse)
      response.destroy()
      return
    }

    originResponse.once('error', () => {
      response.destroy()
    })
    originResponse.once('end', () => {
      destroyQuietly(state.outbound)
    })
    originResponse.pipe(response)
  }

  /**
   * @param {string} method
   * @param {string} path
   * @param {HeaderRecord} headers
   * @returns {import('node:http').ClientRequest}
   */
  function createOutbound(method, path, headers) {
    return transport({
      protocol: target.protocol,
      hostname: dialHost,
      port: dialPort,
      method,
      path,
      headers,
      agent: false,
    })
  }
}

/**
 * Copy the request headers, dropping hop-by-hop headers and the host/origin
 * values the client supplied, which are replaced with the loopback authority.
 * The cookie is replaced later by the session, never used from this copy.
 *
 * Shared with the upgrade relay so both paths rewrite `Host` and `Origin` the
 * same way.
 *
 * @param {import('node:http').IncomingHttpHeaders} incoming
 * @param {string} authority
 * @param {string} origin
 * @returns {HeaderRecord}
 */
export function rewriteRequestHeaders(incoming, authority, origin) {
  const headers = dropHopByHopHeaders(incoming)
  headers.host = authority
  if (incoming.origin !== undefined) headers.origin = origin
  return headers
}

/**
 * Copy every end-to-end header, dropping the fixed hop-by-hop set and any
 * header named by the peer's `Connection` value.
 *
 * @param {import('node:http').IncomingHttpHeaders} incoming
 * @returns {HeaderRecord}
 */
function dropHopByHopHeaders(incoming) {
  const tokens = connectionTokens(incoming.connection)
  /** @type {HeaderRecord} */
  const headers = {}

  for (const [name, value] of Object.entries(incoming)) {
    if (value === undefined) continue
    const lower = name.toLowerCase()
    if (HOP_BY_HOP_HEADERS.has(lower) || tokens.has(lower)) continue
    headers[lower] = value
  }

  return headers
}

/**
 * @param {string | string[] | undefined} connection
 * @returns {Set<string>}
 */
function connectionTokens(connection) {
  /** @type {Set<string>} */
  const tokens = new Set()
  if (connection === undefined) return tokens

  const values = Array.isArray(connection) ? connection : [connection]
  for (const value of values) {
    if (typeof value !== 'string') continue
    for (const token of value.split(',')) {
      const trimmed = token.trim().toLowerCase()
      if (trimmed.length > 0) tokens.add(trimmed)
    }
  }
  return tokens
}

/**
 * A request has a body when it declares a positive content length or any
 * transfer encoding. A body means the request is not safe to replay.
 *
 * @param {import('node:http').IncomingHttpHeaders} headers
 * @returns {boolean}
 */
function hasRequestBody(headers) {
  if (headers['transfer-encoding'] !== undefined) return true

  const value = headers['content-length']
  if (value === undefined) return false
  const text = Array.isArray(value) ? value[0] : value
  const length = Number.parseInt(String(text), 10)
  return Number.isFinite(length) && length > 0
}

/**
 * Answer a request that could not be forwarded. The message is short and
 * token-free; internal details and stack traces never reach the client.
 *
 * @param {import('node:http').IncomingMessage} request
 * @param {import('node:http').ServerResponse} response
 * @param {unknown} error
 */
function respondForFailure(request, response, error) {
  request.resume()
  if (error instanceof CookieExchangeError || error instanceof CompatibilityError) {
    respond(response, 503, 'the owner cookie is unavailable')
  } else {
    respond(response, 502, 'the origin is unreachable')
  }
}

/**
 * Write a short plain-text error, or tear the response down when it has
 * already started, so a second status is never written.
 *
 * @param {import('node:http').ServerResponse} response
 * @param {number} status
 * @param {string} message
 */
function respond(response, status, message) {
  if (response.headersSent || response.writableEnded || response.destroyed) {
    if (!response.writableEnded) response.destroy()
    return
  }

  const body = `dsh-portal: ${message}\n`
  try {
    response.writeHead(status, {
      'content-type': 'text/plain; charset=utf-8',
      'content-length': Buffer.byteLength(body),
      'cache-control': 'no-store',
    })
    response.end(body)
  } catch {
    response.destroy()
  }
}

/**
 * Destroy a request or response without letting teardown raise an error.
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
