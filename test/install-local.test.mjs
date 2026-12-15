import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT_PATH = fileURLToPath(new URL('../user-scripts/install-local.mjs', import.meta.url))
const REPOSITORY_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const SHELL_PATH = new URL('../user-scripts/install-local.sh', import.meta.url)
const BATCH_PATH = new URL('../user-scripts/install-local.bat', import.meta.url)

const VALID_MANIFEST = {
  name: '@lucasholik/dsh-portal',
  dsh: { bundle: { patch: './cordis.patch.yml' } },
}

const FAKE_DSH = `import { appendFileSync } from 'node:fs'

const args = process.argv.slice(2)
appendFileSync(process.env.INSTALL_LOCAL_TEST_LOG, args.join(' ') + '\\n')
const mode = process.env.INSTALL_LOCAL_TEST_MODE ?? ''

if (args[0] === 'plugin') {
  if (mode === 'add-fail') {
    process.stderr.write('fake dsh: plugin add failed\\n')
    process.exitCode = 7
  } else {
    process.stdout.write('fake dsh: plugin add output\\n')
  }
} else if (args[0] === '--profile' && args[2] === '--dump-config') {
  if (mode === 'dump-fail') {
    process.stderr.write('fake dsh: dump failed\\n')
    process.exitCode = 9
  } else if (mode === 'dump-missing-row') {
    process.stdout.write('id: other-row\\nname: "@other/package"\\n')
  } else if (mode === 'dump-missing-name') {
    process.stdout.write('- id: dsh-portal\\n  name: "@other/package"\\n')
  } else {
    process.stdout.write(
      '- id: dsh-portal\\n  name: "@lucasholik/dsh-portal"\\n  config:\\n    listeners: []\\n' +
        'UNPRINTED_DUMP_MARKER\\n',
    )
  }
} else {
process.stderr.write('fake dsh: unexpected arguments: ' + args.join(' ') + '\\n')
process.exitCode = 64
}
`

const LISTENER_GUIDANCE = [
  'The plugin runs inside the DeepSeek Harness Host on this machine.',
  'A listener is an address and port on this machine that serves the already-running GUI; the phone or other device is only the browser client.',
  'The default empty configuration starts no listener and exposes nothing.',
  "In Settings > Portal listeners > Edit listeners, use an address on this machine: 127.0.0.1 for tailscale serve, the tailnet address or a LAN address, never the phone's or client's address.",
  'The optional allow list accepts IPv4 or IPv6 addresses or CIDRs, matched per family.',
  'With no rules, every address that can reach the port is allowed.',
  'Behind tailscale serve all clients appear as 127.0.0.1, so use tailnet ACLs.',
  'Any client that can reach a listener has owner-level access, so keep it on loopback or a private network.',
]

/**
 * @param {string} checkout
 * @param {string | object} manifest
 */
function writeCheckoutManifest(checkout, manifest) {
  const text = typeof manifest === 'string' ? manifest : `${JSON.stringify(manifest, null, 2)}\n`
  writeFileSync(join(checkout, 'package.json'), text)
}

/**
 * @param {import('node:test').TestContext} t
 */
function createFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-portal-install-local-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const checkout = join(root, 'checkout')
  mkdirSync(checkout, { recursive: true })
  writeCheckoutManifest(checkout, VALID_MANIFEST)

  const fakeDsh = join(root, 'fake-dsh.mjs')
  writeFileSync(fakeDsh, FAKE_DSH)

  const log = join(root, 'dsh.log')
  const env = { ...process.env, INSTALL_LOCAL_TEST_LOG: log, INSTALL_LOCAL_TEST_MODE: '' }
  delete env.DSH_BIN

  return { root, checkout, fakeDsh, log, env }
}

/**
 * @param {ReturnType<typeof createFixture>} fixture
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} [env]
 */
function run(fixture, args, env = fixture.env) {
  return spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    cwd: fixture.root,
    env,
    encoding: 'utf8',
  })
}

/**
 * @param {ReturnType<typeof createFixture>} fixture
 * @returns {string[]}
 */
function calls(fixture) {
  if (!existsSync(fixture.log)) return []
  return readFileSync(fixture.log, 'utf8').split(/\r?\n/).filter(Boolean)
}

/**
 * Collapse whitespace so assertions do not depend on output wrapping.
 *
 * @param {string} text
 * @returns {string}
 */
function flatten(text) {
  return text.replace(/\s+/g, ' ')
}

test('installs into the default desktop profile with the documented argument order', (t) => {
  const fixture = createFixture(t)
  const result = run(fixture, ['--dsh', fixture.fakeDsh])

  assert.equal(result.status, 0, `the install failed:\n${result.stdout}\n${result.stderr}`)
  assert.deepEqual(calls(fixture), [
    `plugin --profile desktop add ${REPOSITORY_ROOT}`,
    '--profile desktop --dump-config',
  ])
})

test('accepts a custom profile without a desktop warning', (t) => {
  const fixture = createFixture(t)
  const result = run(fixture, [
    '--dsh',
    fixture.fakeDsh,
    '--repo',
    fixture.checkout,
    '--profile',
    'portal',
  ])

  assert.equal(result.status, 0, `the install failed:\n${result.stdout}\n${result.stderr}`)
  assert.doesNotMatch(result.stderr, /Desktop app/)
  assert.doesNotMatch(result.stderr, /fully quit/)
  assert.deepEqual(calls(fixture), [
    `plugin --profile portal add ${fixture.checkout}`,
    '--profile portal --dump-config',
  ])
})

test('prints the success summary, listener guidance and next steps without the profile dump', (t) => {
  const fixture = createFixture(t)
  const result = run(fixture, [
    '--dsh',
    fixture.fakeDsh,
    '--repo',
    fixture.checkout,
    '--profile',
    'portal',
  ])
  const output = `${result.stdout}${result.stderr}`
  const flatOutput = flatten(output)

  assert.equal(result.status, 0, `the install failed:\n${output}`)
  assert.ok(
    result.stdout.includes('fake dsh: plugin add output'),
    'the plugin add output was not inherited',
  )
  assert.doesNotMatch(output, /UNPRINTED_DUMP_MARKER/, 'the profile dump was printed')
  assert.ok(output.includes('"portal"'), 'the summary does not name the profile')
  assert.ok(output.includes(fixture.checkout), 'the summary does not name the checkout')
  for (const phrase of [
    'How listeners work:',
    'Reopen or reload the app or profile.',
    'Settings > Portal listeners',
    'also on the Plugins page',
    'Select Edit listeners to open the form',
    'beneath the chat composer in a session',
    'installed bundle links to',
    'next app or Host reload',
    ...LISTENER_GUIDANCE,
  ]) {
    assert.ok(flatOutput.includes(phrase), `the summary does not mention: ${phrase}`)
  }
})

test('warns on stderr that the desktop profile must be fully quit before a CLI install', (t) => {
  const fixture = createFixture(t)
  const result = run(fixture, [
    '--dsh',
    fixture.fakeDsh,
    '--repo',
    fixture.checkout,
    '--profile',
    'Desktop',
  ])

  assert.equal(result.status, 0, `the install failed:\n${result.stdout}\n${result.stderr}`)
  assert.match(
    result.stderr,
    /DeepSeek Harness Desktop app manages the "Desktop" profile/,
    'the desktop warning is missing',
  )
  assert.match(
    result.stderr,
    /must be fully quit before a CLI install/,
    'the desktop warning does not require a full quit',
  )
  assert.doesNotMatch(result.stdout, /fully quit/, 'the warning was printed to stdout')
  assert.deepEqual(calls(fixture), [
    `plugin --profile Desktop add ${fixture.checkout}`,
    '--profile Desktop --dump-config',
  ])
})

test('stops before verification when the plugin add command fails', (t) => {
  const fixture = createFixture(t)
  const result = run(
    fixture,
    ['--dsh', fixture.fakeDsh, '--repo', fixture.checkout, '--profile', 'portal'],
    { ...fixture.env, INSTALL_LOCAL_TEST_MODE: 'add-fail' },
  )

  assert.notEqual(result.status, 0, 'the helper accepted a failed plugin add')
  assert.match(result.stderr, /the plugin add command failed \(exit code 7\)/)
  assert.match(result.stderr, /skipped the profile verification/)
  assert.match(result.stderr, /fake dsh: plugin add failed/, 'the CLI stderr was not inherited')
  assert.deepEqual(
    calls(fixture),
    [`plugin --profile portal add ${fixture.checkout}`],
    'the verification ran after a failed plugin add',
  )
})

test('fails without printing the dump when the composed profile lacks the dsh-portal row', (t) => {
  const fixture = createFixture(t)
  const result = run(
    fixture,
    ['--dsh', fixture.fakeDsh, '--repo', fixture.checkout, '--profile', 'portal'],
    { ...fixture.env, INSTALL_LOCAL_TEST_MODE: 'dump-missing-row' },
  )
  const output = `${result.stdout}${result.stderr}`

  assert.notEqual(result.status, 0, 'the helper accepted a profile without the portal row')
  assert.match(result.stderr, /the composed profile for "portal" has no dsh-portal row/)
  assert.doesNotMatch(output, /other-row/, 'the profile dump was printed')
  assert.deepEqual(calls(fixture), [
    `plugin --profile portal add ${fixture.checkout}`,
    '--profile portal --dump-config',
  ])
})

test('fails without printing the dump when the portal row names another package', (t) => {
  const fixture = createFixture(t)
  const result = run(
    fixture,
    ['--dsh', fixture.fakeDsh, '--repo', fixture.checkout, '--profile', 'portal'],
    { ...fixture.env, INSTALL_LOCAL_TEST_MODE: 'dump-missing-name' },
  )
  const output = `${result.stdout}${result.stderr}`

  assert.notEqual(result.status, 0, 'the helper accepted a portal row with another package')
  assert.match(
    result.stderr,
    /the dsh-portal row in the composed profile for "portal" does not name @lucasholik\/dsh-portal/,
  )
  assert.doesNotMatch(output, /@other\/package/, 'the profile dump was printed')
  assert.equal(calls(fixture).length, 2, 'the helper did not run the plugin add and verification')
})

test('fails without printing the dump when the verification command fails', (t) => {
  const fixture = createFixture(t)
  const result = run(
    fixture,
    ['--dsh', fixture.fakeDsh, '--repo', fixture.checkout, '--profile', 'portal'],
    { ...fixture.env, INSTALL_LOCAL_TEST_MODE: 'dump-fail' },
  )

  assert.notEqual(result.status, 0, 'the helper accepted a failed verification command')
  assert.match(result.stderr, /the profile verification failed \(exit code 9\)/)
  assert.doesNotMatch(result.stderr, /fake dsh: dump failed/, 'the verification stderr was printed')
  assert.equal(calls(fixture).length, 2)
})

test('rejects a checkout manifest that is unreadable, invalid JSON or not a bundle', (t) => {
  const fixture = createFixture(t)
  const args = ['--dsh', fixture.fakeDsh, '--repo', fixture.checkout, '--profile', 'portal']
  const manifestPath = join(fixture.checkout, 'package.json')

  rmSync(manifestPath)
  let result = run(fixture, args)
  assert.notEqual(result.status, 0, 'the helper accepted a missing manifest')
  assert.match(result.stderr, /could not read checkout manifest/)
  assert.deepEqual(calls(fixture), [], 'a missing manifest reached the DSH CLI')

  writeCheckoutManifest(fixture.checkout, '{ invalid json')
  result = run(fixture, args)
  assert.notEqual(result.status, 0, 'the helper accepted invalid JSON')
  assert.match(result.stderr, /invalid JSON in checkout manifest/)
  assert.deepEqual(calls(fixture), [], 'invalid JSON reached the DSH CLI')

  writeCheckoutManifest(fixture.checkout, { name: '@lucasholik/dsh-portal' })
  result = run(fixture, args)
  assert.notEqual(result.status, 0, 'the helper accepted a manifest without dsh.bundle.patch')
  assert.match(result.stderr, /declares no dsh\.bundle\.patch string/)
  assert.deepEqual(calls(fixture), [], 'a non-bundle manifest reached the DSH CLI')

  writeCheckoutManifest(fixture.checkout, { dsh: { bundle: { patch: 42 } } })
  result = run(fixture, args)
  assert.notEqual(result.status, 0, 'the helper accepted a non-string patch')
  assert.match(result.stderr, /declares no dsh\.bundle\.patch string/)
  assert.deepEqual(calls(fixture), [], 'a non-string patch reached the DSH CLI')
})

test('prints help without running the DSH CLI', (t) => {
  const fixture = createFixture(t)

  for (const flag of ['--help', '-h']) {
    const result = run(fixture, [flag, '--dsh', fixture.fakeDsh])
    assert.equal(result.status, 0, `the ${flag} flag failed:\n${result.stderr}`)
    const help = flatten(result.stdout)
    for (const phrase of [
      'usage:',
      '--profile',
      '--repo',
      '--dsh',
      '--dsh-prefix',
      'DeepSeek Harness Desktop app',
      'Listeners:',
      ...LISTENER_GUIDANCE,
    ]) {
      assert.ok(help.includes(phrase), `the help does not mention: ${phrase}`)
    }
  }
  assert.deepEqual(calls(fixture), [], 'help reached the DSH CLI')
})

test('rejects unknown arguments and missing option values', (t) => {
  const fixture = createFixture(t)
  const cases = [
    [['--unknown'], /unknown argument: --unknown/],
    [['extra'], /unknown argument: extra/],
    [['--profile'], /--profile needs a value/],
    [['--repo', '--dsh', fixture.fakeDsh], /--repo needs a value/],
    [['--dsh'], /--dsh needs a value/],
    [['--dsh-prefix'], /--dsh-prefix needs a value/],
    [['--profile', ''], /--profile needs a value/],
  ]

  for (const [args, pattern] of cases) {
    const result = run(fixture, args)
    assert.equal(result.status, 1, `the helper accepted: ${args.join(' ')}`)
    assert.match(result.stderr, pattern)
  }
  assert.deepEqual(calls(fixture), [], 'a rejected argument reached the DSH CLI')
})

test('resolves the DSH CLI from an npm prefix and runs its declared bin with Node', (t) => {
  const fixture = createFixture(t)
  const prefix = join(fixture.root, 'prefix')
  const packageDir = join(prefix, 'node_modules', '@deepseek-ai', 'dsh')
  mkdirSync(join(packageDir, 'bin'), { recursive: true })
  writeFileSync(
    join(packageDir, 'package.json'),
    `${JSON.stringify(
      { name: '@deepseek-ai/dsh', type: 'module', bin: { dsh: 'bin/dsh.js' } },
      null,
      2,
    )}\n`,
  )
  writeFileSync(join(packageDir, 'bin', 'dsh.js'), FAKE_DSH)

  const result = run(fixture, [
    '--dsh-prefix',
    prefix,
    '--repo',
    fixture.checkout,
    '--profile',
    'portal',
  ])

  assert.equal(result.status, 0, `the install failed:\n${result.stdout}\n${result.stderr}`)
  assert.deepEqual(calls(fixture), [
    `plugin --profile portal add ${fixture.checkout}`,
    '--profile portal --dump-config',
  ])
})

test('uses $DSH_BIN when --dsh and --dsh-prefix are omitted', (t) => {
  const fixture = createFixture(t)
  const result = run(fixture, ['--repo', fixture.checkout, '--profile', 'portal'], {
    ...fixture.env,
    DSH_BIN: fixture.fakeDsh,
  })

  assert.equal(result.status, 0, `the install failed:\n${result.stdout}\n${result.stderr}`)
  assert.deepEqual(calls(fixture), [
    `plugin --profile portal add ${fixture.checkout}`,
    '--profile portal --dump-config',
  ])
})

test('ships POSIX and Windows wrappers for the shared engine', () => {
  const shell = readFileSync(SHELL_PATH, 'utf8')
  const batch = readFileSync(BATCH_PATH, 'utf8')
  const batchLf = batch.replace(/\r\n/g, '\n')

  assert.ok(shell.length > 0, 'install-local.sh is empty')
  assert.ok(batch.length > 0, 'install-local.bat is empty')
  assert.ok(
    shell.includes('exec node "$script_dir/install-local.mjs" "$@"'),
    'install-local.sh does not exec the shared engine with its arguments',
  )
  assert.ok(
    shell.includes('script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)'),
    'install-local.sh does not resolve its own directory like release.sh',
  )
  assert.doesNotMatch(shell, /\r/, 'install-local.sh does not use LF line endings')
  assert.ok(batch.includes('\r\n'), 'install-local.bat does not use CRLF line endings')
  assert.doesNotMatch(
    batch.replace(/\r\n/g, ''),
    /\n/,
    'install-local.bat mixes CRLF and LF line endings',
  )
  assert.ok(
    batchLf.includes('node "%~dp0install-local.mjs" %*'),
    'install-local.bat does not call the shared engine with its arguments',
  )
  assert.ok(
    batchLf.includes('if errorlevel 1 exit /b 1'),
    'install-local.bat does not propagate the engine exit code',
  )

  if (process.platform !== 'win32') {
    assert.ok(
      (statSync(fileURLToPath(SHELL_PATH)).mode & 0o111) !== 0,
      'install-local.sh is not executable',
    )
  }
})
