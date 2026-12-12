import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { CompatibilityError, probeCompatibility, TESTED_DSH_RANGE } from '../src/compat.js'

const TOKEN = 'known-test-token-compat-91c3'
const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

/**
 * Build a context whose services can be overridden, including with
 * `undefined`, so a missing service can be tested without deleting a property.
 *
 * @param {{ webServer?: unknown, connection?: unknown }} [overrides]
 */
function createContext(overrides = {}) {
  return {
    webServer: {
      getOrigin: () => 'http://127.0.0.1:53065',
    },
    connection: {
      authenticatedUrl: (url) => `${url}/?token=${TOKEN}`,
    },
    ...overrides,
  }
}

/**
 * Assert that a probe call fails with the named error for `contract`, naming
 * the tested DSH range and never leaking the tokenised URL.
 *
 * @param {unknown} ctx
 * @param {string} contract
 */
function assertCompatibilityFailure(ctx, contract) {
  assert.throws(
    () => probeCompatibility(/** @type {any} */ (ctx)),
    (error) => {
      assert.ok(error instanceof CompatibilityError)
      assert.equal(error.name, 'CompatibilityError')
      assert.equal(error.contract, contract)
      assert.ok(
        error.message.includes(contract),
        `message "${error.message}" should name ${contract}`,
      )
      assert.ok(
        error.message.includes(TESTED_DSH_RANGE),
        `message "${error.message}" should name the tested range`,
      )
      assert.ok(!error.message.includes(TOKEN), 'the error must not carry the token')
      assert.ok(!error.message.includes('?token='), 'the error must not carry the tokenised URL')
      return true
    },
  )
}

test('accepts a valid http origin and returns it', () => {
  const origin = 'http://127.0.0.1:53065'
  assert.equal(
    probeCompatibility(createContext({ webServer: { getOrigin: () => origin } })),
    origin,
  )
})

test('accepts a valid https origin', () => {
  const origin = 'https://127.0.0.1:53065'
  assert.equal(
    probeCompatibility(createContext({ webServer: { getOrigin: () => origin } })),
    origin,
  )
})

test('fails when a service or method is missing', () => {
  const cases = [
    { overrides: { webServer: undefined }, contract: 'ctx.webServer.getOrigin' },
    { overrides: { webServer: {} }, contract: 'ctx.webServer.getOrigin' },
    {
      overrides: { webServer: { getOrigin: 'not a function' } },
      contract: 'ctx.webServer.getOrigin',
    },
    { overrides: { connection: undefined }, contract: 'ctx.connection.authenticatedUrl' },
    { overrides: { connection: {} }, contract: 'ctx.connection.authenticatedUrl' },
    {
      overrides: { connection: { authenticatedUrl: 42 } },
      contract: 'ctx.connection.authenticatedUrl',
    },
  ]

  for (const { overrides, contract } of cases) {
    assertCompatibilityFailure(createContext(overrides), contract)
  }
})

test('fails when getOrigin throws', () => {
  assertCompatibilityFailure(
    createContext({
      webServer: {
        getOrigin() {
          throw new Error('the Host refused')
        },
      },
    }),
    'ctx.webServer.getOrigin',
  )
})

test('fails when getOrigin returns an invalid or unsupported origin', () => {
  const cases = [
    'not a URL',
    '',
    'http:',
    'ftp://127.0.0.1:53065',
    'file:///tmp/dsh-portal',
    'ws://127.0.0.1:53065',
  ]

  for (const origin of cases) {
    assertCompatibilityFailure(
      createContext({ webServer: { getOrigin: () => origin } }),
      'ctx.webServer.getOrigin',
    )
  }
})

test('fails when authenticatedUrl throws without leaking the tokenised URL', () => {
  assertCompatibilityFailure(
    createContext({
      connection: {
        authenticatedUrl(url) {
          throw new Error(`${url}/?token=${TOKEN}`)
        },
      },
    }),
    'ctx.connection.authenticatedUrl',
  )
})

test('fails when authenticatedUrl returns no usable string', () => {
  for (const value of ['', 42, null, undefined]) {
    assertCompatibilityFailure(
      createContext({ connection: { authenticatedUrl: () => value } }),
      'ctx.connection.authenticatedUrl',
    )
  }
})

test('names the range declared by package.json', () => {
  assert.equal(TESTED_DSH_RANGE, packageJson.engines.dsh)
})
