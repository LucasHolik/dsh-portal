import { createPrivateKey, X509Certificate } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { BlockList, isIP } from 'node:net'
import { ConfigError } from './config.js'

/**
 * Run the activation checks that are not pure shape validation: reject a
 * listener that targets the captured Host origin, then read and validate every
 * TLS pair once. The returned buffers are the ones every server attempt uses, so
 * a retry never touches the files again (E-023).
 *
 * @param {import('./config.js').ListenerConfig[]} listeners Resolved listeners.
 * @param {string} origin Captured, validated Host origin.
 * @returns {Map<import('./config.js').ListenerConfig, { cert: Buffer, key: Buffer }>}
 * @throws {ConfigError} When a listener targets the origin or a TLS pair is
 *   unreadable, malformed or mismatched.
 */
export function validateListeners(listeners, origin) {
  rejectSelfProxy(listeners, origin)

  /** @type {Map<import('./config.js').ListenerConfig, { cert: Buffer, key: Buffer }>} */
  const tlsMaterial = new Map()
  listeners.forEach((listener, index) => {
    if (listener.tls !== undefined) {
      tlsMaterial.set(listener, readTlsPair(listener.tls, `listeners[${index}].tls`))
    }
  })
  return tlsMaterial
}

/**
 * Reject a listener that would bind the same endpoint the proxy dials.
 * Addresses are compared in their canonical forms, including IPv4-mapped IPv6
 * and the `localhost` spelling, so an equivalent spelling cannot slip past.
 *
 * @param {import('./config.js').ListenerConfig[]} listeners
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
 * Read the PEM material once and prove the key belongs to the certificate. The
 * buffers are handed to every server attempt, which never re-reads the files. A
 * missing or unreadable file names that file; empty content and a mismatched
 * pair name both, because either could be the culprit.
 *
 * @param {{ certFile: string, keyFile: string }} tls
 * @param {string} field Field path of the TLS pair.
 * @returns {{ cert: Buffer, key: Buffer }}
 * @throws {ConfigError} When the pair cannot be read, parsed or matched.
 */
function readTlsPair(tls, field) {
  const cert = readTlsFile(tls.certFile, 'TLS certificate', `${field}.certFile`)
  const key = readTlsFile(tls.keyFile, 'TLS key', `${field}.keyFile`)

  if (cert.length === 0 || key.length === 0) {
    const empty = cert.length === 0 ? tls.certFile : tls.keyFile
    const emptyField = cert.length === 0 ? `${field}.certFile` : `${field}.keyFile`
    throw new ConfigError(
      emptyField,
      `dsh-portal: TLS certificate file ${tls.certFile} and TLS key file ${tls.keyFile} must both contain PEM material; ${empty} is empty`,
    )
  }

  const certificate = parseTlsCertificate(cert, tls.certFile, `${field}.certFile`)
  const privateKey = parseTlsKey(key, tls.keyFile, `${field}.keyFile`)
  if (!certificate.checkPrivateKey(privateKey)) {
    throw new ConfigError(
      field,
      `dsh-portal: TLS key file ${tls.keyFile} does not match TLS certificate file ${tls.certFile}`,
    )
  }

  return { cert, key }
}

/**
 * @param {Buffer} cert
 * @param {string} certFile
 * @param {string} field
 * @returns {X509Certificate}
 */
function parseTlsCertificate(cert, certFile, field) {
  try {
    return new X509Certificate(cert)
  } catch (cause) {
    throw new ConfigError(
      field,
      `dsh-portal: cannot parse TLS certificate file ${certFile}: ${describeError(cause)}`,
    )
  }
}

/**
 * @param {Buffer} key
 * @param {string} keyFile
 * @param {string} field
 * @returns {import('node:crypto').KeyObject}
 */
function parseTlsKey(key, keyFile, field) {
  try {
    return createPrivateKey(key)
  } catch (cause) {
    throw new ConfigError(
      field,
      `dsh-portal: cannot parse TLS key file ${keyFile}: ${describeError(cause)}`,
    )
  }
}

/**
 * @param {string} file
 * @param {string} label
 * @param {string} field
 * @returns {Buffer}
 */
function readTlsFile(file, label, field) {
  try {
    return readFileSync(file)
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause)
    throw new ConfigError(field, `dsh-portal: cannot read ${label} file ${file}: ${reason}`)
  }
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function describeError(error) {
  return error instanceof Error ? error.message : String(error)
}
