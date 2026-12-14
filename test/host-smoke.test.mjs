import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  declaredFloor,
  main,
  PROBE_NONE,
  pickNewest02x,
  pickNewestProbe,
  pickNewestSupported,
  profilePatch,
  readDshRange,
  redact,
  safeLines,
  satisfiesDshRange,
} from '../user-scripts/host-smoke.mjs'

/** A fixed token so a leaked string is recognisable in a failure. */
const TOKEN = 'launch-token-1234567890'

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
