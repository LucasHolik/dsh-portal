import { isIP } from 'node:net'
import { AllowRuleError, parseAllowRule } from './allowlist.js'

/**
 * A configuration problem that names the field responsible.
 */
export class ConfigError extends Error {
  /**
   * @param {string} field Dotted path of the offending field.
   * @param {string} message Human-readable message that names the field.
   */
  constructor(field, message) {
    super(message)
    this.name = 'ConfigError'
    this.field = field
  }
}

/**
 * @typedef {object} TlsConfig
 * @property {string} certFile Certificate chain file, PEM.
 * @property {string} keyFile Private key file for the chain's leaf certificate, PEM.
 */

/**
 * @typedef {object} ListenerConfig
 * @property {string} address Concrete IPv4 or IPv6 literal to bind.
 * @property {number} port Port to bind, 1 through 65535.
 * @property {TlsConfig} [tls] When present, serve HTTPS instead of HTTP.
 * @property {string[]} [allow] Source addresses and CIDRs allowed to reach
 *   this listener. Omitted means every address.
 */

/**
 * @typedef {object} PortalConfig
 * @property {ListenerConfig[]} listeners Listeners to start; empty means start nothing.
 */

const WILDCARD_REASON = 'must not be the wildcard address (0.0.0.0, :: or an equivalent form)'

/**
 * Validate and normalise the raw plugin configuration.
 *
 * An absent configuration, or one without `listeners`, means an empty listener
 * list: the plugin starts nothing and does not throw.
 *
 * @param {unknown} raw Raw plugin configuration.
 * @returns {PortalConfig}
 * @throws {ConfigError} When a field is missing, malformed or duplicated.
 */
export function resolveConfig(raw) {
  if (raw === undefined || raw === null) return { listeners: [] }
  if (!isPlainObject(raw)) {
    throw new ConfigError('config', 'config must be an object')
  }
  if (raw.listeners === undefined) return { listeners: [] }
  if (!Array.isArray(raw.listeners)) {
    throw new ConfigError('listeners', 'listeners must be an array of listener objects')
  }

  /** @type {PortalConfig} */
  const resolved = { listeners: [] }
  /** @type {Map<string, string>} */
  const seen = new Map()

  raw.listeners.forEach((entry, index) => {
    const field = `listeners[${index}]`
    if (!isPlainObject(entry)) {
      throw new ConfigError(field, `${field} must be an object`)
    }

    const address = resolveAddress(entry.address, `${field}.address`)
    const port = resolvePort(entry.port, `${field}.port`)
    const tls = resolveTls(entry.tls, `${field}.tls`)
    const allow = resolveAllow(entry.allow, `${field}.allow`)

    const key = `${address.key}:${port}`
    const first = seen.get(key)
    if (first !== undefined) {
      throw new ConfigError(
        field,
        `${field} duplicates ${first}: address and port ${formatTarget(address.value, port)} are already configured`,
      )
    }
    seen.set(key, field)

    /** @type {ListenerConfig} */
    const listener = { address: address.value, port }
    if (tls !== undefined) listener.tls = tls
    if (allow !== undefined) listener.allow = allow
    resolved.listeners.push(listener)
  })

  return resolved
}

/**
 * Validate a bind address and return its literal plus a key for duplicate
 * detection. An IPv6 zone suffix is kept for `listen` but left out of the
 * parsed address, as the Host web server does, and out of the key, because a
 * zone does not make an otherwise identical endpoint bindable twice.
 *
 * @param {unknown} value
 * @param {string} field
 * @returns {{ value: string, key: string }}
 */
function resolveAddress(value, field) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ConfigError(field, `${field} must be a non-empty string`)
  }

  const zoneIndex = value.indexOf('%')
  const hasZone = zoneIndex !== -1
  const literal = hasZone ? value.slice(0, zoneIndex) : value
  const zone = hasZone ? value.slice(zoneIndex + 1) : ''
  const family = isIP(literal)

  if (family === 4) {
    if (hasZone) {
      throw new ConfigError(
        field,
        `${field} must be a concrete IPv4 or IPv6 literal; an IPv4 address has no zone suffix`,
      )
    }
    const canonical = normaliseIPv4(literal)
    if (canonical === '0.0.0.0') {
      throw new ConfigError(field, `${field} ${WILDCARD_REASON}`)
    }
    return { value, key: `4:${canonical}` }
  }

  if (family === 6) {
    if (hasZone && zone.includes('\u0000')) {
      throw new ConfigError(
        field,
        `${field} has an invalid IPv6 zone suffix: it must not contain a NUL byte`,
      )
    }
    if (hasZone && (zone.length === 0 || zone.includes('%'))) {
      throw new ConfigError(field, `${field} has an invalid IPv6 zone suffix`)
    }
    const groups = expandIPv6(literal)
    if (isWildcardIPv6(groups)) {
      throw new ConfigError(field, `${field} ${WILDCARD_REASON}`)
    }
    const mapped = mappedIPv4(groups)
    if (mapped !== undefined) {
      // ::ffff:a.b.c.d, with or without a zone, binds the same interface as
      // a.b.c.d, so two listeners that mix the forms on one port are a
      // duplicate.
      return { value, key: `4:${mapped}` }
    }
    return {
      value,
      key: `6:${groups.join(':')}`,
    }
  }

  throw new ConfigError(
    field,
    `${field} must be a concrete IPv4 or IPv6 literal, for example 127.0.0.1 or ::1`,
  )
}

/**
 * @param {unknown} value
 * @param {string} field
 * @returns {number}
 */
function resolvePort(value, field) {
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new ConfigError(field, `${field} must be an integer between 1 and 65535`)
  }
  return value
}

/**
 * @param {unknown} value
 * @param {string} field
 * @returns {TlsConfig | undefined}
 */
function resolveTls(value, field) {
  if (value === undefined || value === null) return undefined
  if (!isPlainObject(value)) {
    throw new ConfigError(field, `${field} must be an object with certFile and keyFile`)
  }

  const certFile = resolveTlsFile(value.certFile, `${field}.certFile`)
  const keyFile = resolveTlsFile(value.keyFile, `${field}.keyFile`)
  return { certFile, keyFile }
}

/**
 * @param {unknown} value
 * @param {string} field
 * @returns {string}
 */
function resolveTlsFile(value, field) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ConfigError(field, `${field} must be a non-empty string`)
  }
  return value
}

/**
 * Validate an optional allowlist. Each entry must be an IPv4 or IPv6 literal
 * or CIDR; the parser in `src/allowlist.js` rejects hostnames, zone suffixes,
 * non-strings and out-of-range prefixes. The entries are kept as configured so
 * the status surface can show them, and an omitted field means every address
 * is allowed.
 *
 * @param {unknown} value
 * @param {string} field
 * @returns {string[] | undefined}
 * @throws {ConfigError} When the field is not a non-empty array or an entry is
 *   invalid.
 */
function resolveAllow(value, field) {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    throw new ConfigError(
      field,
      `${field} must be an array of IPv4 or IPv6 addresses and CIDRs; omit it to allow every address`,
    )
  }
  if (value.length === 0) {
    throw new ConfigError(field, `${field} must not be empty; omit it to allow every address`)
  }

  return value.map((entry, index) => {
    const entryField = `${field}[${index}]`
    try {
      parseAllowRule(entry)
    } catch (error) {
      if (error instanceof AllowRuleError) {
        throw new ConfigError(entryField, `${entryField} ${error.message}`)
      }
      throw error
    }
    return entry
  })
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * @param {string} address
 * @returns {string}
 */
function normaliseIPv4(address) {
  return address
    .split('.')
    .map((part) => Number.parseInt(part, 10))
    .join('.')
}

/**
 * Expand a validated IPv6 literal into eight zero-padded 16-bit groups. The
 * embedded IPv4 tail, when present, becomes two groups. The result is a
 * canonical key with which equivalent spellings compare equal.
 *
 * @param {string} address
 * @returns {string[]}
 */
function expandIPv6(address) {
  let text = address.toLowerCase()

  const lastColon = text.lastIndexOf(':')
  const tail = text.slice(lastColon + 1)
  if (tail.includes('.')) {
    const [a, b, c, d] = tail.split('.').map((part) => Number.parseInt(part, 10))
    text = `${text.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }

  const halves = text.split('::')
  const left = halves[0] === '' ? [] : halves[0].split(':')
  const right = halves.length === 2 && halves[1] !== '' ? halves[1].split(':') : []
  const missing = 8 - left.length - right.length
  const groups = [...left, ...Array(missing).fill('0'), ...right]
  return groups.map((group) => group.padStart(4, '0'))
}

/**
 * The IPv4 address an IPv4-mapped IPv6 address carries, or undefined for any
 * other IPv6 address.
 *
 * @param {string[]} groups
 * @returns {string | undefined}
 */
function mappedIPv4(groups) {
  const isMapped = groups.slice(0, 5).every((group) => group === '0000') && groups[5] === 'ffff'
  if (!isMapped) return undefined

  const high = Number.parseInt(groups[6], 16)
  const low = Number.parseInt(groups[7], 16)
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`
}

/**
 * The unspecified IPv6 address and its IPv4-mapped form of IPv4 any.
 *
 * @param {string[]} groups
 * @returns {boolean}
 */
function isWildcardIPv6(groups) {
  return groups.every((group) => group === '0000') || mappedIPv4(groups) === '0.0.0.0'
}

/**
 * @param {string} address
 * @param {number} port
 * @returns {string}
 */
function formatTarget(address, port) {
  return `${address.includes(':') ? `[${address}]` : address}:${port}`
}
