import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { CompatibilityError } from './compat.js'

/** Default deadline for one token exchange, in milliseconds. */
const DEFAULT_TIMEOUT_MS = 10_000

/**
 * Raised when the token exchange cannot produce a usable owner cookie.
 *
 * The message names the origin and a short reason, and never contains the
 * tokenised login URL.
 */
export class CookieExchangeError extends Error {
  /**
   * @param {string} origin Loopback origin the exchange targets.
   * @param {string} reason Short, token-free reason for the failure.
   * @param {ErrorOptions} [options]
   */
  constructor(origin, reason, options) {
    super(`dsh-portal: cookie exchange with origin ${origin} failed: ${reason}`, options)
    this.name = 'CookieExchangeError'
    this.origin = origin
  }
}

/** @typedef {Record<string, unknown>} HeaderRecord */

/**
 * @typedef {object} CookieSessionOptions
 * @property {string} origin Loopback origin of the Host web server.
 * @property {(baseUrl: string) => string | Promise<string>} authenticatedUrl Host helper that adds the launch token.
 * @property {number} [timeoutMs] Deadline for one exchange, in milliseconds.
 */

/**
 * Create a single owner-cookie session for one origin.
 *
 * The tokenised login URL is used once per exchange and never leaves this
 * module. The cookie is cached with no expiry: validity is proved by the
 * origin, and the caller refreshes when a forwarded request answers 401.
 *
 * @param {CookieSessionOptions} options
 */
export function createCookieSession({ origin, authenticatedUrl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  /** @type {string | null} */
  let cachedCookieHeader = null
  /** @type {Promise<string> | null} */
  let inFlight = null

  /**
   * Start one exchange, or join the exchange already in flight. Both the
   * bootstrap and an explicit refresh share this slot, so concurrent callers
   * cause one login. A failure clears the slot and the cache, so a later call
   * tries again rather than reusing a rejected promise.
   *
   * @returns {Promise<string>}
   */
  function beginExchange() {
    if (inFlight !== null) return inFlight

    inFlight = exchange(origin, authenticatedUrl, timeoutMs)
      .then(
        (cookieHeader) => {
          cachedCookieHeader = cookieHeader
          return cookieHeader
        },
        (error) => {
          cachedCookieHeader = null
          throw error
        },
      )
      .finally(() => {
        inFlight = null
      })
    return inFlight
  }

  /**
   * Resolve the cached request cookie, performing the token exchange on first
   * use. The value is a `name=value` pair with no cookie attributes.
   *
   * @returns {Promise<string>}
   */
  async function getCookieHeader() {
    if (cachedCookieHeader !== null) return cachedCookieHeader
    return beginExchange()
  }

  /**
   * Force a fresh exchange even when a cookie is cached. A bootstrap already
   * in flight is shared rather than duplicated.
   *
   * @returns {Promise<string>}
   */
  async function refresh() {
    return beginExchange()
  }

  /**
   * Resolve a shallow copy of the headers with every case variant of `cookie`
   * removed and exactly the owner cookie set under `cookie`. The client's own
   * cookie value is never merged or forwarded.
   *
   * @param {HeaderRecord} headers
   * @returns {Promise<HeaderRecord>}
   */
  async function authorize(headers) {
    return withCookie(headers, await getCookieHeader())
  }

  /**
   * Send one request with the owner cookie. A 401 discards that response body,
   * refreshes once and retries once; a second 401 is returned as it is, so
   * there is no retry loop. Any other response is returned untouched.
   *
   * @template {{ statusCode?: number, resume?: () => void }} T
   * @param {HeaderRecord} baseHeaders
   * @param {(headers: HeaderRecord) => Promise<T>} send
   * @returns {Promise<T>}
   */
  async function execute(baseHeaders, send) {
    const response = await send(await authorize(baseHeaders))
    if (response?.statusCode !== 401) return response

    drainResponse(response, timeoutMs)
    const cookieHeader = await refresh()
    return send(withCookie(baseHeaders, cookieHeader))
  }

  return { getCookieHeader, refresh, authorize, execute }
}

/**
 * Copy the headers without any incoming cookie and add the owner cookie under
 * the lowercase `cookie` key.
 *
 * @param {HeaderRecord} headers
 * @param {string} cookieHeader
 * @returns {HeaderRecord}
 */
function withCookie(headers, cookieHeader) {
  /** @type {HeaderRecord} */
  const result = {}
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (name.toLowerCase() === 'cookie') continue
    result[name] = value
  }
  result.cookie = cookieHeader
  return result
}

/**
 * Drain the body of a response the caller will not read, so its socket is
 * released rather than held open by a body that never ends. The exchange
 * deadline bounds this drain too: at the deadline the response is destroyed.
 * The timer is cleared when the body ends, closes or errors, and it is unref'd
 * so a normal response never holds the event loop open.
 *
 * @param {{ resume?: () => void, once?: (event: string, listener: () => void) => unknown, destroy?: () => void }} response
 * @param {number} timeoutMs
 */
function drainResponse(response, timeoutMs) {
  if (typeof response?.resume !== 'function') return

  /** @type {NodeJS.Timeout | undefined} */
  let timer
  if (typeof response.once === 'function') {
    /** Clear the drain deadline once the body can no longer grow. */
    const clear = () => {
      if (timer === undefined) return
      clearTimeout(timer)
      timer = undefined
    }
    response.once('end', clear)
    response.once('close', clear)
    response.once('error', clear)
    timer = setTimeout(() => {
      timer = undefined
      try {
        response.destroy?.()
      } catch {
        // The response is already gone; there is nothing left to release.
      }
    }, timeoutMs)
    timer.unref()
  }

  try {
    response.resume()
  } catch {
    try {
      response.destroy?.()
    } catch {
      // The response is already gone; there is nothing left to release.
    }
  }
}

/**
 * Perform one token exchange and resolve the owner cookie header.
 *
 * The request carries no cookie and follows no redirect: the login endpoint
 * answers with the cookie on the redirect response itself. The exchange
 * deadline starts before the resolver is called, so a pending resolver cannot
 * outlive it either.
 *
 * @param {string} origin
 * @param {(baseUrl: string) => string | Promise<string>} authenticatedUrl
 * @param {number} timeoutMs
 * @returns {Promise<string>}
 */
function exchange(origin, authenticatedUrl, timeoutMs) {
  let requestFn
  try {
    requestFn = transportFor(origin)
  } catch (error) {
    return Promise.reject(error)
  }

  return new Promise((resolve, reject) => {
    let settled = false
    /** @type {NodeJS.Timeout | undefined} */
    let timer
    /** @type {import('node:http').ClientRequest | undefined} */
    let request

    /**
     * @param {string} cookieHeader
     */
    function succeed(cookieHeader) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(cookieHeader)
    }

    /**
     * @param {Error} error
     */
    function fail(error) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    }

    /**
     * Start the request once the resolver supplies the tokenised URL.
     *
     * @param {string} tokenisedUrl
     */
    function send(tokenisedUrl) {
      if (settled) return
      if (typeof tokenisedUrl !== 'string' || tokenisedUrl.length === 0) {
        fail(new CookieExchangeError(origin, 'the authenticated URL could not be built'))
        return
      }
      try {
        request = requestFn(tokenisedUrl, { method: 'GET', agent: false }, (response) => {
          if (settled) {
            drainResponse(response, timeoutMs)
            return
          }

          const status = response.statusCode ?? 0
          const cookieHeader = readSetCookie(response.headers['set-cookie'])
          drainResponse(response, timeoutMs)

          if (status >= 400) {
            fail(new CookieExchangeError(origin, `origin answered ${status}`))
            return
          }
          if (cookieHeader === null) {
            fail(new CookieExchangeError(origin, 'origin did not set a cookie'))
            return
          }
          succeed(cookieHeader)
        })
      } catch {
        fail(new CookieExchangeError(origin, 'the exchange request could not be created'))
        return
      }

      request.on('error', (cause) => {
        if (cause instanceof CookieExchangeError) {
          fail(cause)
          return
        }
        fail(new CookieExchangeError(origin, describeNetworkError(cause), { cause }))
      })

      request.end()
    }

    timer = setTimeout(() => {
      fail(new CookieExchangeError(origin, `timed out after ${timeoutMs} ms`))
      request?.destroy()
    }, timeoutMs)

    /** @type {string | Promise<string>} */
    let resolved
    try {
      resolved = authenticatedUrl(origin)
    } catch (error) {
      // A resolver that has lost its Host seam reports a named, token-free
      // compatibility failure; let it reach the caller instead of hiding it
      // behind a generic exchange error.
      if (error instanceof CompatibilityError) {
        fail(error)
      } else {
        fail(new CookieExchangeError(origin, 'the authenticated URL could not be built'))
      }
      return
    }

    Promise.resolve(resolved)
      .then((tokenisedUrl) => {
        send(tokenisedUrl)
      })
      .catch((error) => {
        if (error instanceof CompatibilityError) {
          fail(error)
          return
        }
        fail(new CookieExchangeError(origin, 'the authenticated URL could not be built'))
      })
  })
}

/**
 * The request function matching the origin scheme. The exchange stays inside
 * the machine, but it still uses the scheme the Host actually serves.
 *
 * @param {string} origin
 * @returns {typeof httpRequest | typeof httpsRequest}
 */
function transportFor(origin) {
  /** @type {URL} */
  let url
  try {
    url = new URL(origin)
  } catch {
    throw new CookieExchangeError(origin, 'origin is not a valid URL')
  }

  if (url.protocol === 'http:') return httpRequest
  if (url.protocol === 'https:') return httpsRequest
  throw new CookieExchangeError(origin, `unsupported protocol ${url.protocol}`)
}

/**
 * Extract the `name=value` pairs from `Set-Cookie` and drop the attributes
 * after the first semicolon. Multiple pairs are joined for the request header.
 *
 * @param {string[] | string | undefined} setCookie
 * @returns {string | null}
 */
function readSetCookie(setCookie) {
  if (setCookie === undefined) return null

  const headers = Array.isArray(setCookie) ? setCookie : [setCookie]
  /** @type {string[]} */
  const pairs = []

  for (const header of headers) {
    if (typeof header !== 'string') continue
    const separator = header.indexOf(';')
    const pair = (separator === -1 ? header : header.slice(0, separator)).trim()
    const equals = pair.indexOf('=')
    if (equals <= 0) continue

    const name = pair.slice(0, equals).trim()
    const value = pair.slice(equals + 1).trim()
    if (name.length === 0 || value.length === 0) continue
    pairs.push(`${name}=${value}`)
  }

  return pairs.length === 0 ? null : pairs.join('; ')
}

/**
 * A short, token-free description of a transport failure.
 *
 * @param {unknown} cause
 * @returns {string}
 */
function describeNetworkError(cause) {
  if (cause !== null && typeof cause === 'object' && 'code' in cause) {
    const code = cause.code
    if (typeof code === 'string' && code.length > 0) return code
  }
  return 'network error'
}
