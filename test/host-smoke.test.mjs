import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import {
  assertSafeText,
  checkConfiguration,
  checkFieldRejection,
  cookieSecrets,
  declaredFloor,
  invalidListeners,
  main,
  PROBE_NONE,
  parseConfigRead,
  parseInvalidConfigRejection,
  pickNewest02x,
  pickNewestProbe,
  pickNewestSupported,
  profilePatch,
  readConfiguration,
  readDshRange,
  redact,
  reversibleListeners,
  safeLines,
  satisfiesDshRange,
  saveListeners,
  smokeSummary,
  supportsListenerEdit,
  waitForConfig,
} from '../user-scripts/host-smoke.mjs'

/** A fixed token so a leaked string is recognisable in a failure. */
const TOKEN = 'launch-token-1234567890'

/** A fixed owner cookie pair and value so a leak is recognisable in a failure. */
const COOKIE_SECRET = 'cookie-secret-value'
const COOKIE = `dsh-portal-session=${COOKIE_SECRET}`

/** The token-free routes the configuration checks use on the Host origin. */
const CONFIG_PATH = '/api/dsh-portal/config'
const STATUS_PATH = '/api/dsh-portal/status'

test('selects the newest published 0.2.x release, pre-releases included', () => {
  assert.equal(
    pickNewest02x(['0.1.9', '0.2.0-alpha.1', '0.2.2-rc.5', '0.2.3-alpha.4', '0.3.0-rc.1']),
    '0.2.3-alpha.4',
  )
  assert.equal(
    pickNewest02x(['0.2.3-alpha.4', '0.2.3-alpha.10', '0.2.3-alpha.9']),
    '0.2.3-alpha.10',
    'a numeric pre-release identifier must compare as a number',
  )
  assert.equal(
    pickNewest02x(['0.2.3-alpha.4', '0.2.3']),
    '0.2.3',
    'a stable release must outrank its own pre-releases',
  )
  assert.equal(
    pickNewest02x(['0.2.2-rc.5', '0.2.10']),
    '0.2.10',
    'patch versions compare as numbers',
  )
  assert.equal(
    pickNewest02x(['0.3.0-rc.1', '0.3.0', '0.4.0-alpha.1']),
    null,
    'a release outside 0.2.x must never be selected',
  )
  assert.equal(pickNewest02x([]), null)
})

test('selects the newest published DSH that satisfies the declared range', () => {
  assert.equal(readDshRange(), '>=0.2.2-rc.5 <0.4.0', 'the helper reads a different declaration')

  const published = [
    '0.1.9',
    '0.2.1',
    '0.2.2-rc.4',
    '0.2.2-rc.5',
    '0.2.3-alpha.4',
    '0.3.0-rc.1',
    '0.3.0-rc.2',
  ]
  assert.equal(
    pickNewestSupported(published, readDshRange()),
    '0.3.0-rc.2',
    'the newest pre-release inside the declared range must win',
  )
  assert.equal(
    pickNewestSupported([...published, '0.3.0'], readDshRange()),
    '0.3.0',
    'a stable release must outrank its own pre-releases',
  )
})

test('matches the DSH resolver by admitting pre-releases inside the range bounds', () => {
  const range = '>=0.2.2-rc.5 <0.4.0'

  assert.equal(satisfiesDshRange('0.2.2-rc.5', range), true, 'the inclusive lower bound failed')
  assert.equal(
    satisfiesDshRange('0.2.2-rc.4', range),
    false,
    'a release below the lower bound passed',
  )
  assert.equal(satisfiesDshRange('0.2.9', range), true)
  assert.equal(
    satisfiesDshRange('0.3.0-rc.1', range),
    true,
    'a pre-release inside the range was excluded',
  )
  assert.equal(
    satisfiesDshRange('0.3.0-rc.2', range),
    true,
    'the DSH resolver admits the newest tested pre-release',
  )
  assert.equal(
    satisfiesDshRange('0.4.0-alpha.1', range),
    true,
    'includePrerelease puts a pre-release below the exclusive upper bound inside the range',
  )
  assert.equal(satisfiesDshRange('0.4.0', range), false, 'the exclusive upper bound failed')
  assert.equal(pickNewestSupported([], range), null)

  assert.equal(
    pickNewestSupported(['0.2.2', '0.2.3'], '>0.2.2 <=0.2.3'),
    '0.2.3',
    'a strict lower bound must exclude its own version',
  )
  assert.equal(pickNewestSupported(['0.2.2', '0.2.3'], '=0.2.2'), '0.2.2')
})

test('selects the declared inclusive lower bound as the floor', () => {
  assert.equal(declaredFloor('>=0.2.2-rc.5 <0.4.0'), '0.2.2-rc.5')
  assert.equal(
    declaredFloor(readDshRange()),
    '0.2.2-rc.5',
    'the floor selector does not read engines.dsh',
  )
  assert.throws(() => declaredFloor('<0.4.0'), /no inclusive lower bound/i)
})

test('selects the newest published release above the supported range, or none', () => {
  const range = '>=0.2.2-rc.5 <0.4.0'
  const published = ['0.1.9', '0.2.2-rc.5', '0.2.3-alpha.4', '0.3.0-rc.2']

  assert.equal(
    pickNewestProbe(published, range),
    null,
    'no published release is newer than the supported range outside it',
  )
  assert.equal(PROBE_NONE, 'none', 'the probe convention must stay a token-free word')
  assert.equal(
    pickNewestProbe([...published, '0.4.0'], range),
    '0.4.0',
    'a future release above the range must be the probe',
  )
  assert.equal(
    pickNewestProbe([...published, '0.4.0', '0.5.0'], range),
    '0.5.0',
    'the newest out-of-range release must win',
  )
  assert.equal(
    pickNewestProbe([...published, '0.1.8'], range),
    null,
    'an older release outside the range must not be selected as the probe',
  )
  assert.equal(pickNewestProbe([], range), null)
  assert.throws(() => pickNewestProbe([], '^0.2.2'), /unsupported DSH range/)
})

test('prints the declared floor for the floor selector mode', () => {
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('../user-scripts/host-smoke.mjs', import.meta.url)), '--mode', 'floor'],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 0, `the floor selector failed: ${result.stderr}`)
  assert.equal(result.stdout.trim(), '0.2.2-rc.5')
})

test('prints none and exits 0 when the probe has no out-of-range release', async () => {
  const originalFetch = globalThis.fetch
  const originalLog = console.log
  const printed = []
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      versions: { '0.2.2-rc.5': {}, '0.2.3-alpha.4': {}, '0.3.0-rc.2': {} },
    }),
  })
  console.log = (...values) => {
    printed.push(values.join(' '))
  }

  try {
    const code = await main(['--mode', 'probe'])
    assert.equal(code, 0)
    assert.deepEqual(printed, [PROBE_NONE])
  } finally {
    globalThis.fetch = originalFetch
    console.log = originalLog
  }
})

test('rejects an unsupported range instead of guessing', () => {
  for (const range of [
    '',
    '^0.2.2',
    '~0.2.2',
    '0.2.x',
    '>=0.2.2 || <0.3.0',
    '>=0.2.2 <0.3.0 || >=0.4.0',
    '>=0.2.2, <0.3.0',
    '>=0.2',
    'latest',
  ]) {
    assert.throws(
      () => pickNewestSupported(['0.2.2-rc.5'], range),
      /unsupported DSH range|range is empty/,
      `range "${range}" was accepted`,
    )
  }

  assert.throws(
    () => pickNewestSupported([], '^0.2.2'),
    /unsupported DSH range/,
    'an invalid range must fail even when the registry returned no versions',
  )
})

test('redacts the launch token, its encoded form and cookie values', () => {
  const text = [
    `GET /?token=${TOKEN}`,
    'set-cookie: dsh-session=secret-cookie-value; Path=/; HttpOnly',
    'origin http://127.0.0.1:4000 is fine',
  ].join('\n')

  const result = redact(text, [TOKEN])

  assert.ok(!result.includes(TOKEN), 'the token survived redaction')
  assert.ok(!result.includes('secret-cookie-value'), 'a cookie value survived redaction')
  assert.match(result, /token=\[redacted\]/)
  assert.match(result, /origin http:\/\/127\.0\.0\.1:4000 is fine/)
})

test('redacts a token query that was never named as a secret', () => {
  const result = redact('http://127.0.0.1:4000/?token=someone-elses-token', [])

  assert.ok(!result.includes('someone-elses-token'))
  assert.match(result, /token=\[redacted\]/)
})

test('builds a bundle override with the listener nested under config', () => {
  assert.equal(
    profilePatch(4310, 'bundle'),
    [
      '# dsh-portal compatibility smoke: override the installed bundle row for this profile.',
      '- id: dsh-portal',
      '  config:',
      '    listeners:',
      '      - address: "127.0.0.1"',
      '        port: 4310',
      '',
    ].join('\n'),
  )
})

test('builds a manual insert row with the listener nested at the insert depth', () => {
  assert.equal(
    profilePatch(4310, 'insert'),
    [
      '# dsh-portal compatibility smoke: load the checkout directly.',
      '- insert:',
      '    - id: dsh-portal',
      '      name: ./plugins/dsh-portal/src/index.js',
      '      config:',
      '        listeners:',
      '          - address: "127.0.0.1"',
      '            port: 4310',
      '',
    ].join('\n'),
  )
})

test('drops any line carrying the boot URL or token', () => {
  const output = [
    'dsh web: http://127.0.0.1:4100/?token=abcDEF123',
    'dsh-portal: listener 127.0.0.1:4200 is listening',
    'the launch token abcDEF123 is not printed',
  ].join('\n')

  const result = safeLines(output, ['abcDEF123'])

  assert.ok(!result.includes('abcDEF123'), 'the token survived the filter')
  assert.ok(!result.includes('127.0.0.1:4100'), 'the boot URL survived the filter')
  assert.match(result, /listener 127\.0\.0\.1:4200 is listening/)
  assert.ok(!result.includes('the launch token'), 'a line naming the token survived the filter')
})

test('refuses an absent configuration route and a read-only surface with its reason', () => {
  assert.throws(
    () => parseConfigRead({ status: 404, json: null }),
    /configuration route is absent/i,
    'an absent configuration route must fail clearly',
  )

  assert.throws(
    () =>
      parseConfigRead({
        status: 200,
        json: { listeners: [], canEdit: false, reason: 'missing-editor' },
      }),
    (error) => {
      assert.match(error.message, /read-only/i)
      assert.match(error.message, /missing-editor/)
      return true
    },
    'a read-only configuration must name its safe reason',
  )

  assert.throws(
    () =>
      parseConfigRead({
        status: 200,
        json: { listeners: [], canEdit: false, reason: 'missing-entry' },
      }),
    /missing-entry/,
  )
})

test('parses a successful configuration read as a copy of its listeners', () => {
  const listeners = [{ address: '127.0.0.1', port: 4310 }]
  const result = parseConfigRead({ status: 200, json: { listeners, canEdit: true } })

  assert.deepEqual(result, { listeners })
  assert.notEqual(result.listeners, listeners, 'the parsed listeners must be a copy')
  result.listeners[0].port = 1
  assert.equal(listeners[0].port, 4310, 'the response listeners were mutated')
})

test('refuses to emit text carrying a token, a cookie header or a cookie value', () => {
  const cookie = 'dsh-session=session-secret-value'
  const secrets = [TOKEN, cookie, 'session-secret-value']

  for (const unsafe of [
    `GET /?token=${TOKEN}`,
    `set-cookie: ${cookie}; Path=/; HttpOnly`,
    `the owner cookie is ${cookie}`,
  ]) {
    assert.throws(
      () => assertSafeText(unsafe, secrets),
      (error) => {
        assert.doesNotMatch(error.message, /launch-token|session-secret-value/)
        return true
      },
      'a message carrying a credential must be refused',
    )
  }

  assert.throws(
    () => assertSafeText('set-cookie: anything', []),
    /refusing to emit/i,
    'a cookie header must be refused even when its value was not registered',
  )
  assert.throws(
    () => assertSafeText(`http://127.0.0.1:4000/?token=${TOKEN}`, []),
    /refusing to emit/i,
    'a token query must be refused even when the token was not registered',
  )
  assert.equal(assertSafeText('the listener is listening', secrets), 'the listener is listening')
})

test('refuses a configuration response that unexpectedly carries a secret', () => {
  assert.throws(
    () =>
      parseConfigRead({ status: 200, json: { listeners: [], canEdit: true, leaked: TOKEN } }, [
        TOKEN,
      ]),
    (error) => {
      assert.doesNotMatch(error.message, new RegExp(TOKEN))
      return true
    },
    'a configuration response carrying a secret must fail safely',
  )
})

test('builds a reversible loopback listener edit without mutating the original', () => {
  const original = [{ address: '127.0.0.1', port: 4310 }]
  const { candidate, restore } = reversibleListeners(original)

  assert.notDeepEqual(candidate, original, 'the candidate must differ from the original')
  assert.deepEqual(candidate, [{ address: '127.0.0.1', port: 4310, allow: ['127.0.0.1'] }])
  assert.deepEqual(restore, original, 'the restore array must match the original')
  assert.notEqual(restore, original, 'the restore array must be a copy')
  assert.deepEqual(original, [{ address: '127.0.0.1', port: 4310 }], 'the original was mutated')

  candidate[0].allow.push('10.0.0.1')
  assert.deepEqual(original, [{ address: '127.0.0.1', port: 4310 }])
  assert.deepEqual(restore, original)

  const withAllow = [{ address: '127.0.0.1', port: 4310, allow: ['127.0.0.1'] }]
  const removed = reversibleListeners(withAllow)
  assert.deepEqual(removed.candidate, [{ address: '127.0.0.1', port: 4310 }])
  assert.deepEqual(removed.restore, withAllow)
  assert.notEqual(removed.candidate, withAllow)

  assert.throws(
    () => reversibleListeners([{ address: '10.0.0.7', port: 4310 }]),
    /no loopback listener/i,
  )
})

test('builds an invalid candidate and requires its port field error', () => {
  const listeners = [{ address: '127.0.0.1', port: 4310 }]
  const invalid = invalidListeners(listeners)

  assert.deepEqual(invalid, [{ address: '127.0.0.1', port: 0 }])
  assert.deepEqual(listeners, [{ address: '127.0.0.1', port: 4310 }])

  const fields = { 'listeners[0].port': 'listeners[0].port must be an integer between 1 and 65535' }
  assert.deepEqual(
    parseInvalidConfigRejection({
      status: 400,
      json: {
        error: {
          code: 'invalid-config',
          message: 'listeners[0].port must be an integer between 1 and 65535',
          fields,
        },
      },
    }),
    fields,
  )

  assert.throws(
    () => parseInvalidConfigRejection({ status: 200, json: { saved: true } }),
    /instead of 400/i,
  )
  assert.throws(
    () =>
      parseInvalidConfigRejection({
        status: 400,
        json: { error: { code: 'conflict', fields } },
      }),
    /rejected with code conflict/i,
  )
  assert.throws(
    () =>
      parseInvalidConfigRejection({
        status: 400,
        json: {
          error: {
            code: 'invalid-config',
            fields: { 'listeners[0].address': 'address must be a literal' },
          },
        },
      }),
    /listeners\[0\]\.port/,
  )
})

test('collects each owner cookie pair and value as a secret', () => {
  assert.deepEqual(cookieSecrets(['dsh-session=abc123; Path=/; HttpOnly', 'theme=dark; Path=/']), [
    'dsh-session=abc123',
    'theme=dark',
    'abc123',
    'dark',
  ])
})

/**
 * A stub reply: a status with a JSON or plain-text body, or `reset` to drop
 * the connection so the client loses the response.
 *
 * @typedef {{ status: number, json?: unknown, text?: string } | 'reset'} StubReply
 */

/**
 * @typedef {object} StubRequest
 * @property {string} method
 * @property {string} path
 * @property {import('node:http').IncomingHttpHeaders} headers
 * @property {string} body
 */

/**
 * Start a loopback stub origin for the status and owner-authenticated
 * configuration routes.
 *
 * @param {import('node:test').TestContext} t
 * @param {(request: StubRequest) => StubReply | undefined} handler
 * @returns {Promise<{ origin: string, requests: StubRequest[] }>}
 */
async function startStubOrigin(t, handler) {
  /** @type {StubRequest[]} */
  const requests = []
  const server = createServer((request, response) => {
    /** @type {Buffer[]} */
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () => {
      const record = {
        method: request.method ?? 'GET',
        path: request.url ?? '',
        headers: request.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }
      requests.push(record)
      const reply = handler(record) ?? { status: 500, json: { error: { code: 'no-stub-reply' } } }
      if (reply === 'reset') {
        request.socket.destroy()
        return
      }
      response.writeHead(reply.status, {
        'content-type': reply.text === undefined ? 'application/json' : 'text/plain',
      })
      response.end(reply.text === undefined ? JSON.stringify(reply.json ?? null) : reply.text)
    })
  })

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error)
    server.once('error', onError)
    server.listen({ host: '127.0.0.1', port: 0 }, () => {
      server.off('error', onError)
      resolve(undefined)
    })
  })
  t.after(() => closeQuietly(server))

  const address = /** @type {import('node:net').AddressInfo} */ (server.address())
  return { origin: `http://127.0.0.1:${address.port}`, requests }
}

/**
 * @param {import('node:http').Server} server
 * @returns {Promise<void>}
 */
function closeQuietly(server) {
  server.closeAllConnections()
  return new Promise((resolve) => {
    server.close(() => resolve())
  })
}

/**
 * The part of the smoke host state the configuration checks read, with the
 * launch token and owner cookie registered as secrets.
 *
 * @param {string} origin
 */
function stubState(origin) {
  return { origin, secrets: [TOKEN, COOKIE, COOKIE_SECRET] }
}

/**
 * A token-free status response reporting every listener as listening.
 *
 * @param {any[]} listeners
 * @returns {StubReply}
 */
function listeningReply(listeners) {
  return {
    status: 200,
    json: { listeners: listeners.map((listener) => ({ ...listener, state: 'listening' })) },
  }
}

/**
 * Run `action` and return everything it printed through the console.
 *
 * @param {() => Promise<void>} action
 * @returns {Promise<string>}
 */
async function capturePrinted(action) {
  const original = { log: console.log, error: console.error, warn: console.warn }
  const printed = []
  const record = (...values) => {
    printed.push(values.map(String).join(' '))
  }
  console.log = record
  console.error = record
  console.warn = record
  try {
    await action()
  } finally {
    console.log = original.log
    console.error = original.error
    console.warn = original.warn
  }
  return printed.join('\n')
}

test('reads the configuration route and names an absent route or read-only surface', async (t) => {
  const listeners = [{ address: '127.0.0.1', port: 4310 }]
  const replies = [
    { status: 200, json: { listeners, canEdit: true } },
    { status: 404, json: { error: { code: 'not-found' } } },
    { status: 200, json: { listeners: [], canEdit: false, reason: 'missing-editor' } },
  ]
  const stub = await startStubOrigin(t, () => replies.shift())
  const state = stubState(stub.origin)

  assert.deepEqual(await readConfiguration(state, COOKIE), listeners)
  assert.equal(stub.requests[0].method, 'GET')
  assert.equal(stub.requests[0].path, CONFIG_PATH)

  await assert.rejects(
    () => readConfiguration(state, COOKIE),
    /configuration route is absent/i,
    'an absent configuration route must fail clearly',
  )
  await assert.rejects(
    () => readConfiguration(state, COOKIE),
    (error) => {
      assert.match(error.message, /read-only/i)
      assert.match(error.message, /missing-editor/)
      return true
    },
    'a read-only configuration must name its reason',
  )
  assert.ok(
    stub.requests.every((request) => request.headers.cookie === COOKIE),
    'the configuration reads did not send the owner cookie',
  )
})

test('waits for a transiently absent configuration and matches the saved listeners', async (t) => {
  const baseline = [{ address: '127.0.0.1', port: 4310 }]
  const expected = [{ address: '127.0.0.1', port: 4310, allow: ['127.0.0.1'] }]
  let attempt = 0
  const stub = await startStubOrigin(t, () => {
    attempt += 1
    if (attempt === 1) return { status: 404, json: { error: { code: 'not-found' } } }
    if (attempt === 2) return { status: 200, json: { listeners: baseline, canEdit: true } }
    return { status: 200, json: { listeners: expected, canEdit: true } }
  })

  const result = await waitForConfig(stubState(stub.origin), COOKIE, expected, 2_000, 5)

  assert.deepEqual(result, expected)
  assert.equal(stub.requests.length, 3, 'the poll did not retry through the absent and stale reads')
})

test('retries a configuration poll after the route resets the connection', async (t) => {
  const expected = [{ address: '127.0.0.1', port: 4310, allow: ['127.0.0.1'] }]
  let attempt = 0
  const stub = await startStubOrigin(t, () => {
    attempt += 1
    if (attempt === 1) return 'reset'
    return { status: 200, json: { listeners: expected, canEdit: true } }
  })

  const result = await waitForConfig(stubState(stub.origin), COOKIE, expected, 1_000, 5)

  assert.deepEqual(result, expected)
  assert.equal(stub.requests.length, 2, 'the poll did not retry through the lost connection')
})

test('retries a configuration poll after an unreadable 200 response', async (t) => {
  const expected = [{ address: '127.0.0.1', port: 4310, allow: ['127.0.0.1'] }]
  const malformedReplies = [
    { status: 200, text: 'not json' },
    { status: 200, json: { listeners: 'not an array', canEdit: true } },
  ]

  for (const reply of malformedReplies) {
    let attempt = 0
    const stub = await startStubOrigin(t, () => {
      attempt += 1
      if (attempt === 1) return reply
      return { status: 200, json: { listeners: expected, canEdit: true } }
    })

    const result = await waitForConfig(stubState(stub.origin), COOKIE, expected, 1_000, 5)

    assert.deepEqual(result, expected)
    assert.equal(stub.requests.length, 2, 'the poll did not retry after an unreadable 200 response')
  }
})

test('fails a configuration poll at its short bounded timeout', async (t) => {
  const expected = [{ address: '127.0.0.1', port: 4310, allow: ['127.0.0.1'] }]
  const baseline = [{ address: '127.0.0.1', port: 4310 }]
  const stub = await startStubOrigin(t, () => ({
    status: 200,
    json: { listeners: baseline, canEdit: true },
  }))
  const started = Date.now()

  await assert.rejects(
    () => waitForConfig(stubState(stub.origin), COOKIE, expected, 60, 5),
    /did not confirm the saved listeners within 60 ms/,
  )
  assert.ok(Date.now() - started < 5_000, 'the bounded poll took far longer than its timeout')
  assert.ok(stub.requests.length >= 2, 'the poll did not retry before its deadline')
})

test('saves listeners, confirms the re-read and waits for listening', async (t) => {
  const baseline = [{ address: '127.0.0.1', port: 4310 }]
  const candidate = [{ address: '127.0.0.1', port: 4310, allow: ['127.0.0.1'] }]
  let current = structuredClone(baseline)
  const posted = []
  const stub = await startStubOrigin(t, (request) => {
    if (request.method === 'POST') {
      const body = JSON.parse(request.body)
      posted.push(body)
      current = body.listeners
      return { status: 200, json: { saved: true, listeners: current } }
    }
    if (request.path === STATUS_PATH) return listeningReply(current)
    return { status: 200, json: { listeners: current, canEdit: true } }
  })

  const saved = await saveListeners(stubState(stub.origin), COOKIE, baseline, candidate, {
    timeoutMs: 1_000,
    statusTimeoutMs: 1_000,
    pollMs: 5,
  })

  assert.deepEqual(saved, candidate)
  assert.deepEqual(posted, [{ listeners: candidate, base: baseline }])
  assert.deepEqual(current, candidate)
  assert.deepEqual(
    stub.requests.map((request) => `${request.method} ${request.path}`),
    [`POST ${CONFIG_PATH}`, `GET ${CONFIG_PATH}`, `GET ${STATUS_PATH}`],
  )
  assert.ok(
    stub.requests.every((request) => request.headers.cookie === COOKIE),
    'the save did not send the owner cookie',
  )
})

test('rejects a well-formed save refusal immediately without polling', async (t) => {
  const baseline = [{ address: '127.0.0.1', port: 4310 }]
  const candidate = [{ address: '127.0.0.1', port: 4310, allow: ['127.0.0.1'] }]
  const stub = await startStubOrigin(t, () => ({
    status: 409,
    json: { error: { code: 'overridden', message: 'the listener was edited elsewhere' } },
  }))

  await assert.rejects(
    () =>
      saveListeners(stubState(stub.origin), COOKIE, baseline, candidate, {
        timeoutMs: 1_000,
        statusTimeoutMs: 1_000,
        pollMs: 5,
      }),
    (error) => {
      assert.match(error.message, /rejected \(HTTP 409, overridden\)/)
      assert.ok(!error.message.includes(TOKEN))
      assert.ok(!error.message.includes(COOKIE))
      return true
    },
  )
  assert.equal(stub.requests.length, 1, 'a well-formed refusal must not start a retry loop')
  assert.equal(stub.requests[0].method, 'POST')
})

test('resolves a lost save response by re-reading the saved listeners', async (t) => {
  const baseline = [{ address: '127.0.0.1', port: 4310 }]
  const candidate = [{ address: '127.0.0.1', port: 4310, allow: ['127.0.0.1'] }]
  let current = structuredClone(baseline)
  const stub = await startStubOrigin(t, (request) => {
    if (request.method === 'POST') {
      current = JSON.parse(request.body).listeners
      return 'reset'
    }
    if (request.path === STATUS_PATH) return listeningReply(current)
    return { status: 200, json: { listeners: current, canEdit: true } }
  })

  const saved = await saveListeners(stubState(stub.origin), COOKIE, baseline, candidate, {
    timeoutMs: 1_000,
    statusTimeoutMs: 1_000,
    pollMs: 5,
  })

  assert.deepEqual(saved, candidate)
  assert.deepEqual(current, candidate)
  assert.deepEqual(
    stub.requests.map((request) => `${request.method} ${request.path}`),
    [`POST ${CONFIG_PATH}`, `GET ${CONFIG_PATH}`, `GET ${STATUS_PATH}`],
  )
})

test('resolves a malformed save response by re-reading the saved listeners', async (t) => {
  const baseline = [{ address: '127.0.0.1', port: 4310 }]
  const candidate = [{ address: '127.0.0.1', port: 4310, allow: ['127.0.0.1'] }]
  const malformedReplies = [
    { status: 200, text: 'not json' },
    { status: 200, json: { saved: true } },
  ]

  for (const reply of malformedReplies) {
    let current = structuredClone(baseline)
    const stub = await startStubOrigin(t, (request) => {
      if (request.method === 'POST') {
        current = JSON.parse(request.body).listeners
        return reply
      }
      if (request.path === STATUS_PATH) return listeningReply(current)
      return { status: 200, json: { listeners: current, canEdit: true } }
    })

    const saved = await saveListeners(stubState(stub.origin), COOKIE, baseline, candidate, {
      timeoutMs: 1_000,
      statusTimeoutMs: 1_000,
      pollMs: 5,
    })

    assert.deepEqual(saved, candidate)
    assert.deepEqual(current, candidate)
  }
})

test('fails an unconfirmed lost or malformed save response after a short bounded wait', async (t) => {
  const baseline = [{ address: '127.0.0.1', port: 4310 }]
  const candidate = [{ address: '127.0.0.1', port: 4310, allow: ['127.0.0.1'] }]
  const scenarios = [
    { name: 'lost response', reply: 'reset' },
    { name: 'malformed response', reply: { status: 200, text: 'not json' } },
  ]

  for (const { name, reply } of scenarios) {
    const stub = await startStubOrigin(t, (request) => {
      if (request.method === 'POST') return reply
      if (request.path === STATUS_PATH) return listeningReply(baseline)
      return { status: 200, json: { listeners: baseline, canEdit: true } }
    })
    const started = Date.now()

    await assert.rejects(
      () =>
        saveListeners(stubState(stub.origin), COOKIE, baseline, candidate, {
          timeoutMs: 80,
          statusTimeoutMs: 80,
          pollMs: 5,
        }),
      (error) => {
        assert.match(
          error.message,
          /response was lost or unreadable and the saved listeners could not be confirmed/,
        )
        assert.ok(!error.message.includes(TOKEN))
        assert.ok(!error.message.includes(COOKIE_SECRET))
        return true
      },
      name,
    )
    assert.ok(Date.now() - started < 5_000, `${name} took far longer than the bounded wait`)
  }
})

test('reports a timeout when an acknowledged save is not confirmed', async (t) => {
  const baseline = [{ address: '127.0.0.1', port: 4310 }]
  const candidate = [{ address: '127.0.0.1', port: 4310, allow: ['127.0.0.1'] }]
  const stub = await startStubOrigin(t, (request) => {
    if (request.method === 'POST') {
      return { status: 200, json: { saved: true, listeners: candidate } }
    }
    if (request.path === STATUS_PATH) return listeningReply(baseline)
    return { status: 200, json: { listeners: baseline, canEdit: true } }
  })

  await assert.rejects(
    () =>
      saveListeners(stubState(stub.origin), COOKIE, baseline, candidate, {
        timeoutMs: 80,
        statusTimeoutMs: 80,
        pollMs: 5,
      }),
    (error) => {
      assert.match(error.message, /did not confirm the saved listeners within 80 ms/)
      assert.doesNotMatch(error.message, /lost or unreadable/)
      return true
    },
  )
})

test('proves an invalid listener candidate is rejected without changing the configuration', async (t) => {
  const baseline = [{ address: '127.0.0.1', port: 4310 }]
  const current = structuredClone(baseline)
  const posted = []
  const fields = { 'listeners[0].port': 'listeners[0].port must be an integer between 1 and 65535' }
  const stub = await startStubOrigin(t, (request) => {
    if (request.method === 'POST') {
      posted.push(JSON.parse(request.body))
      return {
        status: 400,
        json: {
          error: {
            code: 'invalid-config',
            message: fields['listeners[0].port'],
            fields,
          },
        },
      }
    }
    if (request.path === STATUS_PATH) return listeningReply(current)
    return { status: 200, json: { listeners: current, canEdit: true } }
  })

  await checkFieldRejection(stubState(stub.origin), COOKIE, baseline, {
    statusTimeoutMs: 1_000,
    pollMs: 5,
  })

  assert.deepEqual(posted, [{ listeners: [{ address: '127.0.0.1', port: 0 }], base: baseline }])
  assert.deepEqual(current, baseline)
  assert.deepEqual(
    stub.requests.map((request) => `${request.method} ${request.path}`),
    [`POST ${CONFIG_PATH}`, `GET ${CONFIG_PATH}`, `GET ${STATUS_PATH}`],
  )
  assert.equal(
    stub.requests.filter((request) => request.path === STATUS_PATH).length,
    1,
    'the listener status was not checked after the rejected candidate',
  )
})

test('fails when an invalid listener candidate changes the configuration', async (t) => {
  const baseline = [{ address: '127.0.0.1', port: 4310 }]
  const changed = [{ address: '127.0.0.1', port: 4311 }]
  const fields = { 'listeners[0].port': 'listeners[0].port must be an integer between 1 and 65535' }
  const stub = await startStubOrigin(t, (request) => {
    if (request.method === 'POST') {
      return {
        status: 400,
        json: {
          error: { code: 'invalid-config', message: fields['listeners[0].port'], fields },
        },
      }
    }
    if (request.path === STATUS_PATH) return listeningReply(changed)
    return { status: 200, json: { listeners: changed, canEdit: true } }
  })

  await assert.rejects(
    () =>
      checkFieldRejection(stubState(stub.origin), COOKIE, baseline, {
        statusTimeoutMs: 1_000,
        pollMs: 5,
      }),
    /changed the configuration/,
  )
  assert.ok(
    !stub.requests.some((request) => request.path === STATUS_PATH),
    'the changed configuration was not detected before the status poll',
  )
})

test('checks the configuration end to end against a stateful stub origin without printing secrets', async (t) => {
  const baseline = [{ address: '127.0.0.1', port: 4310 }]
  const candidate = [{ address: '127.0.0.1', port: 4310, allow: ['127.0.0.1'] }]
  const fields = { 'listeners[0].port': 'listeners[0].port must be an integer between 1 and 65535' }
  let current = structuredClone(baseline)
  const savedStates = []
  const stub = await startStubOrigin(t, (request) => {
    if (request.path === STATUS_PATH) return listeningReply(current)
    if (request.method === 'POST') {
      const body = JSON.parse(request.body)
      if (!isDeepStrictEqual(body.base, current)) {
        return { status: 409, json: { error: { code: 'overridden', message: 'stale base' } } }
      }
      if (typeof body.listeners?.[0]?.port !== 'number' || body.listeners[0].port <= 0) {
        return {
          status: 400,
          json: { error: { code: 'invalid-config', message: fields['listeners[0].port'], fields } },
        }
      }
      current = body.listeners
      savedStates.push(current)
      return { status: 200, json: { saved: true, listeners: current } }
    }
    return { status: 200, json: { listeners: current, canEdit: true } }
  })

  const printed = await capturePrinted(async () => {
    await checkConfiguration(stubState(stub.origin), COOKIE, {
      timeoutMs: 1_000,
      statusTimeoutMs: 1_000,
      pollMs: 5,
    })
  })

  assert.ok(!printed.includes(TOKEN), 'the configuration check printed the launch token')
  assert.ok(!printed.includes(COOKIE), 'the configuration check printed the owner cookie pair')
  assert.ok(!printed.includes(COOKIE_SECRET), 'the configuration check printed the cookie value')

  assert.equal(stub.requests[0].method, 'GET')
  assert.equal(stub.requests[0].path, CONFIG_PATH)
  assert.ok(
    stub.requests.every((request) => request.headers.cookie === COOKIE),
    'the configuration check did not send the owner cookie',
  )

  const posts = stub.requests
    .filter((request) => request.method === 'POST')
    .map((request) => JSON.parse(request.body))
  assert.equal(posts.length, 3, 'expected the invalid, edit and restore saves')
  assert.deepEqual(posts[0], {
    listeners: [{ address: '127.0.0.1', port: 0 }],
    base: baseline,
  })
  assert.deepEqual(posts[1], { listeners: candidate, base: baseline })
  assert.deepEqual(posts[2], { listeners: baseline, base: candidate })

  assert.deepEqual(savedStates, [candidate, baseline])
  assert.deepEqual(current, baseline, 'the original listeners were not restored exactly')
  assert.equal(
    stub.requests.filter((request) => request.path === STATUS_PATH).length,
    3,
    'the status route was not checked after each rejected or saved change',
  )
})

test('skips the reversible listener edit for an insert install without sending a save', async (t) => {
  const baseline = [{ address: '127.0.0.1', port: 4310 }]
  const fields = { 'listeners[0].port': 'listeners[0].port must be an integer between 1 and 65535' }
  let current = structuredClone(baseline)
  const savedBodies = []
  const stub = await startStubOrigin(t, (request) => {
    if (request.path === STATUS_PATH) return listeningReply(current)
    if (request.method === 'POST') {
      const body = JSON.parse(request.body)
      if (typeof body.listeners?.[0]?.port !== 'number' || body.listeners[0].port <= 0) {
        return {
          status: 400,
          json: {
            error: { code: 'invalid-config', message: fields['listeners[0].port'], fields },
          },
        }
      }
      savedBodies.push(body)
      current = body.listeners
      return { status: 200, json: { saved: true, listeners: current } }
    }
    return { status: 200, json: { listeners: current, canEdit: true } }
  })

  const printed = await capturePrinted(async () => {
    await checkConfiguration(stubState(stub.origin), COOKIE, {
      install: 'insert',
      timeoutMs: 1_000,
      statusTimeoutMs: 1_000,
      pollMs: 5,
    })
  })

  assert.ok(!printed.includes(TOKEN), 'the insert configuration check printed the launch token')
  assert.ok(!printed.includes(COOKIE), 'the insert configuration check printed the cookie pair')
  assert.ok(!printed.includes(COOKIE_SECRET), 'the insert configuration check printed the cookie')
  assert.match(printed, /install=insert/)
  assert.match(printed, /refuses to edit an inserted row/)
  assert.match(printed, /reversible listener save and restore are skipped/)

  assert.equal(stub.requests[0].method, 'GET')
  assert.equal(stub.requests[0].path, CONFIG_PATH)
  assert.ok(
    stub.requests.every((request) => request.headers.cookie === COOKIE),
    'the insert configuration check did not send the owner cookie',
  )

  const posts = stub.requests
    .filter((request) => request.method === 'POST')
    .map((request) => JSON.parse(request.body))
  assert.equal(posts.length, 1, 'the insert install sent a listener save')
  assert.deepEqual(posts[0], {
    listeners: [{ address: '127.0.0.1', port: 0 }],
    base: baseline,
  })
  assert.deepEqual(savedBodies, [], 'the insert install sent a save payload')
  assert.deepEqual(current, baseline, 'the insert install changed the configuration')
  assert.deepEqual(
    stub.requests.map((request) => `${request.method} ${request.path}`),
    [`GET ${CONFIG_PATH}`, `POST ${CONFIG_PATH}`, `GET ${CONFIG_PATH}`, `GET ${STATUS_PATH}`],
  )
})

test('still saves and restores listeners for an explicit bundle install', async (t) => {
  const baseline = [{ address: '127.0.0.1', port: 4310 }]
  const candidate = [{ address: '127.0.0.1', port: 4310, allow: ['127.0.0.1'] }]
  const fields = { 'listeners[0].port': 'listeners[0].port must be an integer between 1 and 65535' }
  let current = structuredClone(baseline)
  const savedStates = []
  const stub = await startStubOrigin(t, (request) => {
    if (request.path === STATUS_PATH) return listeningReply(current)
    if (request.method === 'POST') {
      const body = JSON.parse(request.body)
      if (typeof body.listeners?.[0]?.port !== 'number' || body.listeners[0].port <= 0) {
        return {
          status: 400,
          json: {
            error: { code: 'invalid-config', message: fields['listeners[0].port'], fields },
          },
        }
      }
      current = body.listeners
      savedStates.push(current)
      return { status: 200, json: { saved: true, listeners: current } }
    }
    return { status: 200, json: { listeners: current, canEdit: true } }
  })

  await checkConfiguration(stubState(stub.origin), COOKIE, {
    install: 'bundle',
    timeoutMs: 1_000,
    statusTimeoutMs: 1_000,
    pollMs: 5,
  })

  const posts = stub.requests
    .filter((request) => request.method === 'POST')
    .map((request) => JSON.parse(request.body))
  assert.equal(posts.length, 3, 'expected the invalid, edit and restore saves')
  assert.deepEqual(posts[1], { listeners: candidate, base: baseline })
  assert.deepEqual(posts[2], { listeners: baseline, base: candidate })
  assert.deepEqual(savedStates, [candidate, baseline])
  assert.deepEqual(current, baseline, 'the original listeners were not restored exactly')
})

test('reports edit=ok only for a bundle install and the skipped edit for insert', () => {
  assert.equal(supportsListenerEdit('bundle'), true)
  assert.equal(supportsListenerEdit('insert'), false)
  assert.equal(
    smokeSummary('0.3.0-rc.2', 'bundle'),
    'dsh-portal smoke: dsh=0.3.0-rc.2 install=bundle retry=ok status=ok proxy=ok config=ok edit=ok',
  )
  assert.equal(
    smokeSummary('0.3.0-rc.2', 'insert'),
    'dsh-portal smoke: dsh=0.3.0-rc.2 install=insert retry=ok status=ok proxy=ok config=ok edit=skipped-insert',
  )
})
