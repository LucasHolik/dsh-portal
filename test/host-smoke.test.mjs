import assert from 'node:assert/strict'
import test from 'node:test'
import {
  pickNewest02x,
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
  assert.equal(readDshRange(), '>=0.2.2-rc.5 <0.3.0', 'the helper reads a different declaration')

  const published = [
    '0.1.9',
    '0.2.1',
    '0.2.2-rc.4',
    '0.2.2-rc.5',
    '0.2.3-alpha.4',
    '0.3.0-rc.1',
    '0.3.0',
  ]
  assert.equal(
    pickNewestSupported(published, '>=0.2.2-rc.5 <0.3.0'),
    '0.2.2-rc.5',
    'the newest release inside the range must win, not the newest published 0.2.x',
  )
  assert.equal(
    pickNewestSupported([...published, '0.2.2'], '>=0.2.2-rc.5 <0.3.0'),
    '0.2.2',
    'a stable release must outrank its own pre-releases',
  )
})

test('applies inclusive and exclusive range bounds to pre-releases', () => {
  const range = '>=0.2.2-rc.5 <0.3.0'

  assert.equal(satisfiesDshRange('0.2.2-rc.5', range), true, 'the inclusive lower bound failed')
  assert.equal(
    satisfiesDshRange('0.2.2-rc.4', range),
    false,
    'a release below the lower bound passed',
  )
  assert.equal(satisfiesDshRange('0.2.9', range), true)
  assert.equal(satisfiesDshRange('0.3.0-rc.1', range), false, 'the exclusive upper bound failed')
  assert.equal(
    satisfiesDshRange('0.3.0-rc.2', range),
    false,
    'an out-of-range pre-release must not slip under the upper bound',
  )
  assert.equal(satisfiesDshRange('0.3.0', range), false)
  assert.equal(pickNewestSupported([], range), null)

  assert.equal(
    pickNewestSupported(['0.2.2', '0.2.3'], '>0.2.2 <=0.2.3'),
    '0.2.3',
    'a strict lower bound must exclude its own version',
  )
  assert.equal(pickNewestSupported(['0.2.2', '0.2.3'], '=0.2.2'), '0.2.2')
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
