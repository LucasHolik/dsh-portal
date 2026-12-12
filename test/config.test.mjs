import assert from 'node:assert/strict'
import test from 'node:test'
import { ConfigError, resolveConfig } from '../src/config.js'

/**
 * Run `resolveConfig` and return the error it throws.
 *
 * @param {unknown} raw
 * @param {string} field Expected offending field.
 * @returns {ConfigError}
 */
function expectConfigError(raw, field) {
  let thrown
  try {
    resolveConfig(raw)
  } catch (error) {
    thrown = error
  }

  assert.ok(thrown, `expected resolveConfig(${JSON.stringify(raw)}) to throw`)
  assert.ok(thrown instanceof ConfigError, `expected ConfigError, got ${thrown.constructor.name}`)
  assert.equal(thrown.field, field)
  assert.ok(
    thrown.message.includes(field),
    `message "${thrown.message}" should name the field "${field}"`,
  )
  return thrown
}

test('treats an absent configuration as an empty listener list', () => {
  for (const raw of [undefined, null, {}, { listeners: undefined }, { listeners: [] }]) {
    assert.deepEqual(resolveConfig(raw), { listeners: [] })
  }
})

test('accepts a loopback IPv4 listener without TLS', () => {
  assert.deepEqual(resolveConfig({ listeners: [{ address: '127.0.0.1', port: 3088 }] }), {
    listeners: [{ address: '127.0.0.1', port: 3088 }],
  })
})

test('accepts IPv6 literals, including a zone suffix and a v4-mapped form', () => {
  assert.deepEqual(
    resolveConfig({
      listeners: [
        { address: '::1', port: 3088 },
        { address: 'fe80::1%en0', port: 3089 },
        { address: '::ffff:127.0.0.1', port: 3090 },
      ],
    }),
    {
      listeners: [
        { address: '::1', port: 3088 },
        { address: 'fe80::1%en0', port: 3089 },
        { address: '::ffff:127.0.0.1', port: 3090 },
      ],
    },
  )
})

test('accepts a listener with a complete TLS pair', () => {
  assert.deepEqual(
    resolveConfig({
      listeners: [
        {
          address: '127.0.0.1',
          port: 3088,
          tls: { certFile: 'cert.pem', keyFile: 'key.pem' },
        },
      ],
    }),
    {
      listeners: [
        {
          address: '127.0.0.1',
          port: 3088,
          tls: { certFile: 'cert.pem', keyFile: 'key.pem' },
        },
      ],
    },
  )
})

test('treats tls: null as absent', () => {
  assert.deepEqual(
    resolveConfig({
      listeners: [{ address: '127.0.0.1', port: 3088, tls: null }],
    }),
    {
      listeners: [{ address: '127.0.0.1', port: 3088 }],
    },
  )
})

test('rejects the wildcard address in every equivalent form', () => {
  const forms = [
    '0.0.0.0',
    '::',
    '::ffff:0.0.0.0',
    '::ffff:0:0',
    '::0.0.0.0',
    '0:0:0:0:0:0:0:0',
    '::FFFF:0.0.0.0',
  ]

  for (const address of forms) {
    const error = expectConfigError(
      { listeners: [{ address, port: 3088 }] },
      'listeners[0].address',
    )
    assert.match(error.message, /wildcard/)
  }
})

test('rejects bracketed addresses, including the bracketed wildcard', () => {
  for (const address of ['[::]', '[::1]', '[127.0.0.1]']) {
    const error = expectConfigError(
      { listeners: [{ address, port: 3088 }] },
      'listeners[0].address',
    )
    assert.match(error.message, /literal/)
  }
})

test('rejects a missing, empty or non-literal address', () => {
  const cases = [
    { port: 3088 },
    { address: undefined, port: 3088 },
    { address: null, port: 3088 },
    { address: '', port: 3088 },
    { address: 42, port: 3088 },
    { address: 'localhost', port: 3088 },
    { address: '127.0.0.1:3088', port: 3088 },
    { address: '999.1.1.1', port: 3088 },
  ]

  for (const entry of cases) {
    expectConfigError({ listeners: [entry] }, 'listeners[0].address')
  }
})

test('rejects a zone suffix on IPv4 and an empty IPv6 zone', () => {
  expectConfigError(
    { listeners: [{ address: '127.0.0.1%en0', port: 3088 }] },
    'listeners[0].address',
  )
  expectConfigError({ listeners: [{ address: 'fe80::1%', port: 3088 }] }, 'listeners[0].address')
})

test('rejects a NUL byte in an IPv6 zone suffix', () => {
  const error = expectConfigError(
    { listeners: [{ address: 'fe80::1%\u0000', port: 3088 }] },
    'listeners[0].address',
  )
  assert.match(error.message, /NUL/)
})

test('rejects a missing or out-of-range port', () => {
  for (const port of [undefined, 0, 65536, 1.5, -1, '3088', NaN]) {
    const error = expectConfigError(
      { listeners: [{ address: '127.0.0.1', port }] },
      'listeners[0].port',
    )
    assert.match(error.message, /integer between 1 and 65535/)
  }
})

test('rejects an incomplete or malformed TLS pair', () => {
  const cases = [
    [{ certFile: 'cert.pem' }, 'listeners[0].tls.keyFile'],
    [{ keyFile: 'key.pem' }, 'listeners[0].tls.certFile'],
    [{ certFile: '', keyFile: 'key.pem' }, 'listeners[0].tls.certFile'],
    [{ certFile: 'cert.pem', keyFile: '' }, 'listeners[0].tls.keyFile'],
    [{ certFile: 42, keyFile: 'key.pem' }, 'listeners[0].tls.certFile'],
    [{ certFile: 'cert.pem', keyFile: null }, 'listeners[0].tls.keyFile'],
    [{}, 'listeners[0].tls.certFile'],
    ['not-an-object', 'listeners[0].tls'],
  ]

  for (const [tls, field] of cases) {
    expectConfigError({ listeners: [{ address: '127.0.0.1', port: 3088, tls }] }, field)
  }
})

test('rejects two listeners sharing an address and port', () => {
  const error = expectConfigError(
    {
      listeners: [
        { address: '127.0.0.1', port: 3088 },
        { address: '127.0.0.1', port: 3088 },
      ],
    },
    'listeners[1]',
  )
  assert.match(error.message, /duplicates listeners\[0\]/)
})

test('rejects equivalent IPv6 spellings on the same port', () => {
  const error = expectConfigError(
    {
      listeners: [
        { address: '::1', port: 3088 },
        { address: '0:0:0:0:0:0:0:1', port: 3088 },
      ],
    },
    'listeners[1]',
  )
  assert.match(error.message, /duplicates listeners\[0\]/)
})

test('rejects a v4-mapped IPv6 listener that duplicates IPv4 on the same port', () => {
  const error = expectConfigError(
    {
      listeners: [
        { address: '127.0.0.1', port: 3088 },
        { address: '::ffff:127.0.0.1', port: 3088 },
      ],
    },
    'listeners[1]',
  )
  assert.match(error.message, /duplicates listeners\[0\]/)
})

test('rejects an IPv6 listener whose zone differs on the same port', () => {
  const error = expectConfigError(
    {
      listeners: [
        { address: '::1', port: 4100 },
        { address: '::1%lo0', port: 4100 },
      ],
    },
    'listeners[1]',
  )
  assert.match(error.message, /duplicates listeners\[0\]/)
})

test('rejects a zoned v4-mapped IPv6 listener that duplicates IPv4 on the same port', () => {
  const error = expectConfigError(
    {
      listeners: [
        { address: '127.0.0.1', port: 4100 },
        { address: '::ffff:127.0.0.1%lo0', port: 4100 },
      ],
    },
    'listeners[1]',
  )
  assert.match(error.message, /duplicates listeners\[0\]/)
})

test('accepts the same address on different ports', () => {
  assert.deepEqual(
    resolveConfig({
      listeners: [
        { address: '127.0.0.1', port: 3088 },
        { address: '127.0.0.1', port: 3089 },
      ],
    }),
    {
      listeners: [
        { address: '127.0.0.1', port: 3088 },
        { address: '127.0.0.1', port: 3089 },
      ],
    },
  )
})

test('rejects a listeners value that is not an array', () => {
  for (const listeners of [null, {}, 'nope', 42]) {
    expectConfigError({ listeners }, 'listeners')
  }
})

test('rejects a listener entry that is not an object', () => {
  for (const entry of [null, [], 'nope', 42]) {
    expectConfigError({ listeners: [entry] }, 'listeners[0]')
  }
})

test('rejects a top-level configuration that is not an object', () => {
  for (const raw of ['nope', 42, [], true]) {
    expectConfigError(raw, 'config')
  }
})

test('accepts an allowlist of IPv4 and IPv6 literals and CIDRs', () => {
  const allow = [
    '100.101.102.103',
    '100.64.0.0/10',
    '::1',
    'fd7a:115c:a1e0::/48',
    '::ffff:100.101.102.103',
  ]

  assert.deepEqual(
    resolveConfig({
      listeners: [{ address: '127.0.0.1', port: 3088, allow }],
    }),
    {
      listeners: [{ address: '127.0.0.1', port: 3088, allow }],
    },
  )
})

test('omits the allowlist from a listener that does not configure one', () => {
  const resolved = resolveConfig({ listeners: [{ address: '127.0.0.1', port: 3088 }] })

  assert.deepEqual(resolved, { listeners: [{ address: '127.0.0.1', port: 3088 }] })
  assert.equal('allow' in resolved.listeners[0], false)
})

test('rejects an empty allowlist, naming the listener field', () => {
  const error = expectConfigError(
    { listeners: [{ address: '127.0.0.1', port: 3088, allow: [] }] },
    'listeners[0].allow',
  )
  assert.match(error.message, /must not be empty/)
})

test('rejects an allowlist that is not an array, naming the listener field', () => {
  for (const allow of [null, {}, '127.0.0.1', 42, true]) {
    expectConfigError(
      { listeners: [{ address: '127.0.0.1', port: 3088, allow }] },
      'listeners[0].allow',
    )
  }
})

test('rejects an invalid allowlist entry, naming the entry field', () => {
  const cases = /** @type {[string[], string][]} */ ([
    [['localhost'], 'listeners[0].allow[0]'],
    [['example.com'], 'listeners[0].allow[0]'],
    [['fe80::1%en0'], 'listeners[0].allow[0]'],
    [['127.0.0.1%en0'], 'listeners[0].allow[0]'],
    [['10.0.0.0/33'], 'listeners[0].allow[0]'],
    [['::/129'], 'listeners[0].allow[0]'],
    [['10.0.0.0/abc'], 'listeners[0].allow[0]'],
    [['10.0.0.0/'], 'listeners[0].allow[0]'],
    [['10.0.0.0/1/2'], 'listeners[0].allow[0]'],
    [['[::1]'], 'listeners[0].allow[0]'],
    [[''], 'listeners[0].allow[0]'],
    [[42], 'listeners[0].allow[0]'],
    [[null], 'listeners[0].allow[0]'],
    [[{}], 'listeners[0].allow[0]'],
    [['127.0.0.1', 'fe80::1%en0'], 'listeners[0].allow[1]'],
  ])

  for (const [allow, field] of cases) {
    expectConfigError({ listeners: [{ address: '127.0.0.1', port: 3088, allow }] }, field)
  }
})

test('names the listener and entry that hold an invalid allowlist entry', () => {
  const error = expectConfigError(
    {
      listeners: [
        { address: '127.0.0.1', port: 3088, allow: ['127.0.0.1'] },
        { address: '127.0.0.1', port: 3089, allow: ['example.com'] },
      ],
    },
    'listeners[1].allow[0]',
  )
  assert.match(error.message, /listeners\[1\]\.allow\[0\]/)
})
