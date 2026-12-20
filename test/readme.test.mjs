import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const readmeUrl = new URL('../README.md', import.meta.url)
const readme = readFileSync(readmeUrl, 'utf8')

const scopedName = '@lucasholik/dsh-portal'
const installHeading = 'Installing and configuring'

/**
 * Return the body of a second-level section, without the next section.
 *
 * @param {string} markdown
 * @param {string} heading
 * @returns {string}
 */
function section(markdown, heading) {
  const start = markdown.indexOf(`## ${heading}\n`)
  assert.notEqual(start, -1, `the README has no "${heading}" section`)
  const next = markdown.indexOf('\n## ', start + 1)
  return markdown.slice(start, next === -1 ? undefined : next)
}

/**
 * Return the body of a third-level section, without the next heading.
 *
 * @param {string} markdown
 * @param {string} heading
 * @returns {string}
 */
function subsection(markdown, heading) {
  const start = markdown.indexOf(`### ${heading}\n`)
  assert.notEqual(start, -1, `the README has no "${heading}" subsection`)
  const ends = [markdown.indexOf('\n### ', start + 1), markdown.indexOf('\n## ', start + 1)].filter(
    (index) => index !== -1,
  )
  const end = ends.length === 0 ? -1 : Math.min(...ends)
  return markdown.slice(start, end === -1 ? undefined : end)
}

/**
 * Collapse Markdown whitespace so an assertion does not depend on where the
 * prose wraps.
 *
 * @param {string} markdown
 * @returns {string}
 */
function flat(markdown) {
  return markdown.replace(/\s+/g, ' ')
}

/**
 * Return every shell command line inside a fenced `sh` block.
 *
 * @param {string} markdown
 * @returns {string[]}
 */
function shellCommands(markdown) {
  return [...markdown.matchAll(/^[ \t]*```sh\n([\s\S]*?)^[ \t]*```$/gm)]
    .flatMap((match) => match[1].split('\n'))
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

const installSection = section(readme, installHeading)
const installCommands = shellCommands(installSection)
const localCheckoutSection = subsection(readme, 'Try the local checkout')

test('documents that a profile must contain the web app and how a CLI-only user creates one', () => {
  assert.match(
    installSection,
    /profile must already contain the web app/,
    'the README does not say the profile must already contain the web app',
  )
  assert.doesNotMatch(
    installSection,
    /profile must already exist/,
    'the README still says an existing profile is enough',
  )
  assert.match(
    installSection,
    /\bdsh --profile \S+ --from-default-profile web --dump-config\b/,
    'the README does not show the CLI bootstrap from the shipped web template',
  )
  assert.match(
    installSection,
    /`dsh --profile <name> --dump-config`/,
    'the README does not show how to check whether the profile exists',
  )
  assert.match(
    installSection,
    /does not exist/,
    'the README does not name the missing-profile error',
  )

  const checkAt = installSection.indexOf('`dsh --profile <name> --dump-config`')
  const bootstrapAt = installSection.indexOf('--from-default-profile web --dump-config')
  assert.notEqual(checkAt, -1, 'the README has no profile check')
  assert.notEqual(bootstrapAt, -1, 'the README has no web-template bootstrap')
  assert.ok(
    checkAt < bootstrapAt,
    'the README offers the replacing bootstrap before the profile check',
  )
})

test('warns that bootstrapping from the web template replaces the profile', () => {
  assert.match(
    installSection,
    /Only for a new or disposable profile/,
    'the README does not scope the replacing bootstrap to a new or disposable profile',
  )
  assert.match(
    installSection,
    /replaces the named profile with a fresh copy/,
    'the README does not warn that the bootstrap replaces the named profile',
  )
  assert.match(
    installSection,
    /drops every plugin installed in it/,
    'the README does not warn that the replacement drops installed plugins',
  )
  assert.match(
    installSection,
    /Bootstrap only a custom profile name/,
    'the README does not restrict bootstrapping to a custom profile name',
  )
  assert.match(
    installSection,
    /shipped profile name such as `web`, `headless` or `desktop` cannot be a custom profile target/,
    'the README does not name the shipped profiles that refuse replacement',
  )
  assert.match(
    installSection,
    /profile "web" names shipped profile "web" and cannot be a custom profile target/,
    'the README does not quote the shipped-name refusal',
  )
  assert.match(
    installSection,
    /`desktop` profile is additionally app-managed and refuses with its own message/,
    'the README does not say the desktop profile is additionally app-managed',
  )
  assert.doesNotMatch(
    installSection,
    /`desktop` profile is the only one that refuses the replacement/,
    'the README still says only the desktop profile refuses replacement',
  )
})

test('says the desktop profile is managed by the Desktop app', () => {
  assert.match(
    installSection,
    /`desktop` profile is managed by the Desktop app/,
    'the README does not say the desktop profile is app-managed',
  )
  assert.match(
    installSection,
    /Open the Desktop app once/,
    'the README does not tell a desktop user to open the app once first',
  )
  assert.match(
    installSection,
    /Open DeepSeek Harness Desktop once to initialize its profile/,
    'the README does not record the uninitialised desktop refusal',
  )
  assert.match(
    installSection,
    /managed exclusively by the Electron application/,
    'the README does not record the refused desktop bootstrap',
  )
})

test('documents trying the local checkout through the install script and its review steps', () => {
  assert.match(
    localCheckoutSection,
    /user-scripts\/install-local\.sh/,
    'the README does not name the POSIX local-checkout install script',
  )
  assert.match(
    localCheckoutSection,
    /user-scripts\\install-local\.bat/,
    'the README does not name the Windows local-checkout install script',
  )
  assert.match(
    localCheckoutSection,
    /defaults to the `desktop` profile/,
    'the README does not say the local install defaults to the desktop profile',
  )
  assert.match(
    localCheckoutSection,
    /accepts `--profile <name>`/,
    'the README does not say the local install accepts a custom profile',
  )
  assert.match(
    localCheckoutSection,
    /runs `dsh plugin --profile <name> add <checkout>`/,
    'the README does not show the plugin add command the script runs',
  )
  assert.match(
    localCheckoutSection,
    /verifies the composed profile contains the `dsh-portal` row/,
    'the README does not say the local install verifies the composed profile',
  )
  assert.match(
    localCheckoutSection,
    /Pass `--dsh <path>` or `--dsh-prefix <dir>`/,
    'the README does not show how to point the script at a non-PATH DSH',
  )
  assert.match(
    localCheckoutSection,
    /warns that the Desktop app must be fully quit before a CLI install into the `desktop` profile/,
    'the README does not record the desktop quit requirement for the local install',
  )
  assert.match(
    localCheckoutSection,
    /open Settings, then Portal listeners/,
    'the README does not direct the reader to Settings then Portal listeners',
  )
  assert.match(
    localCheckoutSection,
    /also appears on the Plugins page/,
    'the README does not say the page also appears on the Plugins page',
  )
  assert.match(
    localCheckoutSection,
    /Select Edit listeners to open the form/,
    'the README does not say to select Edit listeners to open the form',
  )
  assert.match(
    localCheckoutSection,
    /The compact indicator appears beneath the chat composer in a session/,
    'the README does not place the composer indicator in a session',
  )
  assert.match(
    localCheckoutSection,
    /The installed bundle links to this checkout/,
    'the README does not say the installed bundle links to the checkout',
  )
  assert.match(
    localCheckoutSection,
    /later source changes load on the next app or Host reload/,
    'the README does not say when source changes load from the linked checkout',
  )
})

test('explains how a listener works and the limits of the local helper', () => {
  const listenerSection = flat(subsection(readme, 'How a listener works'))

  for (const phrase of [
    'The plugin runs inside the DeepSeek Harness Host on this machine',
    'A listener is an address and port on this machine that serves the already-running GUI',
    'Your phone or another computer is only the browser client',
    'The default `listeners: []` starts no listener and exposes nothing',
    "**Address**: an address that belongs to this machine: `127.0.0.1` for use with `tailscale serve`, the machine's tailnet address, or a LAN address. Do not enter the phone's or client's address.",
    'With no rules, every address that can reach the port is allowed',
    'Each rule is an IPv4 or IPv6 literal or CIDR',
    'Behind `tailscale serve`, every client appears as `127.0.0.1`, so use tailnet ACLs instead',
    'any client that can reach it has owner-level access to this machine',
    'Keep it on loopback or a private network',
  ]) {
    assert.ok(listenerSection.includes(phrase), `the README no longer documents: ${phrase}`)
  }

  const local = flat(localCheckoutSection)
  for (const phrase of [
    'The helper only installs the bundle and verifies the profile',
    'It does not start DSH, create a listener or write profile files',
    'A custom profile must already contain the web app',
  ]) {
    assert.ok(local.includes(phrase), `the README no longer documents: ${phrase}`)
  }
})

test('documents the named-profile boot command with the web app flags', () => {
  const boot = /^dsh --profile \S+ --host \S+ --port \d+ --no-open$/
  assert.ok(
    installCommands.some((command) => boot.test(command)),
    'the README has no boot command of the form: dsh --profile <name> --host <host> --port <port> --no-open',
  )
  assert.match(
    readme,
    /`dsh web` boots the shipped `web` profile/,
    'the README does not explain that dsh web boots the shipped web profile',
  )

  for (const command of installCommands) {
    assert.doesNotMatch(
      command,
      /^dsh --profile \S+ web\b/,
      `the README presents the rejected named-profile form as a command: ${command}`,
    )
  }
  assert.match(
    readme,
    /Do not add `web` after the profile name/,
    'the README does not warn against adding web after the profile name',
  )
  assert.match(
    installSection,
    /Keep the Host on `--port 0`/,
    'the README does not tell the user to keep the Host on port 0',
  )
  assert.match(
    installSection,
    /when the listener binds the same address as the Host origin, its port must differ from the Host's GUI port/,
    'the README does not qualify the port difference to a listener on the same address',
  )
  assert.match(
    installSection,
    /A listener on a different address, for example the tailnet address, may reuse the Host's port/,
    'the README does not allow a different-address listener to reuse the Host port',
  )
  assert.doesNotMatch(
    installSection,
    /Host's own GUI port and the listener port must differ/,
    'the README still states the port difference without the same-address qualification',
  )
  assert.doesNotMatch(
    installSection,
    /a fixed `--port 3088` is the alternative/,
    'the README still recommends a fixed Host port that matches the example listener',
  )

  const bootCommands = shellCommands(readme).filter((command) => command.includes('--host'))
  assert.ok(bootCommands.length > 0, 'the README has no documented Host boot command')
  for (const command of bootCommands) {
    assert.match(
      command,
      /(?:^|\s)--port 0(?:\s|$)/,
      `a documented Host boot command does not use --port 0: ${command}`,
    )
  }
})

test('keeps the registry install primary and scoped, with the tarball as an alternative', () => {
  const pluginAdds = installCommands.filter((command) => /\bplugin\b.*\badd\b/.test(command))
  assert.ok(pluginAdds.length > 0, 'the README has no plugin add command')

  const registryAdds = pluginAdds.filter((command) => !command.includes('.tgz'))
  assert.ok(registryAdds.length > 0, 'the README has no registry install command')
  assert.ok(
    registryAdds[0].endsWith(`add ${scopedName}`),
    `the first install command is not the scoped registry install: ${registryAdds[0]}`,
  )

  for (const command of registryAdds) {
    assert.ok(
      command.includes(`add ${scopedName}`),
      `an install command does not use the scoped name: ${command}`,
    )
  }

  assert.doesNotMatch(
    installSection,
    /add dsh-portal\b/,
    'the README installs the unscoped package name',
  )
  assert.doesNotMatch(
    installSection,
    /npm install\b.*dsh-portal/,
    'the README presents an npm install as the plugin install',
  )
  assert.match(
    installSection,
    /packed tarball by path/,
    'the README does not keep the tarball as the registry-free alternative',
  )

  const registryAt = installSection.indexOf('Install from the registry')
  const tarballAt = installSection.indexOf('packed tarball by path')
  assert.notEqual(registryAt, -1, 'the README has no registry install lead-in')
  assert.notEqual(tarballAt, -1, 'the README has no tarball alternative')
  assert.ok(registryAt < tarballAt, 'the README presents the tarball before the registry install')

  const registryCommandAt = installSection.indexOf(`dsh plugin --profile desktop add ${scopedName}`)
  const tarballCommandAt = installSection.indexOf(
    'dsh plugin --profile portal add /path/to/lucasholik-dsh-portal-0.4.0.tgz',
  )
  assert.notEqual(registryCommandAt, -1, 'the README has no registry install command')
  assert.notEqual(tarballCommandAt, -1, 'the README has no tarball install command')
  assert.ok(
    registryCommandAt < tarballCommandAt,
    'the README presents the tarball command before the registry install command',
  )

  assert.match(
    installSection,
    /The registry is the primary install path once the package has been published/,
    'the README does not keep the registry as the primary path after publication',
  )
  assert.match(
    installSection,
    /registry lookup does not resolve the name yet/,
    'the README does not give an honest fallback before the first publish',
  )
  assert.doesNotMatch(
    readme,
    /The package is published on npm/,
    'the README claims the package is already on the registry',
  )
  assert.doesNotMatch(
    installSection,
    /published as/,
    'the README still says the package is published as its current state',
  )
  assert.match(
    readme,
    /The distribution name is `@lucasholik\/dsh-portal`/,
    'the README does not state the distribution name',
  )

  const exactVersionAt = installSection.indexOf(
    `dsh plugin --profile desktop add ${scopedName}@0.4.0`,
  )
  assert.notEqual(
    exactVersionAt,
    -1,
    'the README has no exact-version install command for the published release',
  )
  assert.ok(
    registryCommandAt < exactVersionAt,
    'the README does not offer the exact-version install after the plain registry install',
  )
  assert.match(
    flat(installSection),
    /Immediately after a new release is published, pnpm's minimum release age may keep an unversioned install on the previous version\./,
    'the README does not explain why an unversioned install can resolve the previous release',
  )
  assert.match(
    flat(installSection),
    /To install the new release straight away, name its exact version, for example `dsh plugin --profile desktop add @lucasholik\/dsh-portal@0\.4\.0`\./,
    'the README does not show how to install the published version straight away',
  )
})

test('documents listener editing, the configuration route boundary and the indicator', () => {
  const prose = flat(readme)

  for (const phrase of [
    'An explicit Edit listeners mode changes the address, port, allowlist and TLS certificate and key paths, and adds or removes listeners',
    'Every changed configuration restarts the plugin',
    'If a save response is lost',
    'the form re-reads before deciding',
    'Higher-layer overrides and concurrent edits are refused',
    "Saves go only through the Host's configuration editor",
    'the plugin never writes `cordis.patch.yml` directly',
    'The configuration route sits on the same owner-authenticated `/api` bridge as the rest of the GUI',
    'a client that can reach a listener already holds owner-level access',
    'the plugin adds no second authentication layer',
    'a compact indicator beneath the chat composer',
    'Collapsed, it shows only a status light and a bold label',
    'loading, active, partly active, unavailable, not configured, status unavailable and restarting',
    'activating it opens a floating popup with the listener count, addresses and states',
    'Click the line, or focus it and press Enter or Space, to open a floating popup anchored above the line',
    'rendered over the page',
    'activate it again, press Escape, or click or press outside the popup to close it',
    'The popup shows the listener count',
    "each listener's address, port and state",
    'When no reading has succeeded yet, or while the portal is restarting, the popup says the listener details are not available yet',
    'a failed refresh keeps the last good reading visible and says it is stale',
    'Opening or closing the popup makes no request of its own',
    'reads the same shared snapshot',
    'never opens Settings or navigates anywhere',
    'never changes the configuration',
  ]) {
    assert.ok(prose.includes(phrase), `the README no longer documents: ${phrase}`)
  }
})

test('records the extended smoke summary, the manual check and the served indicator evidence', () => {
  const compatibility = section(readme, 'Compatibility')
  const smokeSummary = 'install=bundle retry=ok status=ok proxy=ok config=ok edit=ok'

  /**
   * @param {string} version
   * @returns {string}
   */
  function rowFor(version) {
    const row = compatibility.split('\n').find((line) => line.startsWith(`| \`${version}\``))
    assert.ok(row, `the compatibility table has no ${version} row`)
    return row
  }

  assert.ok(
    rowFor('0.2.2-rc.5').includes(smokeSummary),
    'the floor row has no extended disposable-Host smoke summary',
  )
  assert.match(
    rowFor('0.2.2-rc.5'),
    /disposable-Host smoke pass/,
    'the floor row no longer records the smoke pass',
  )
  assert.match(
    rowFor('0.2.3-alpha.4'),
    /Same default suite and smoke/,
    'the manual release no longer records the same smoke coverage',
  )
  assert.match(
    rowFor('0.2.3-alpha.4'),
    /tested manually/,
    'the manual release row does not say it was tested manually',
  )
  assert.match(
    rowFor('0.2.3-alpha.4'),
    /no blocking job/,
    'the manual release row does not record the absent blocking job',
  )
  assert.match(
    rowFor('0.3.0-rc.2'),
    /client module is served with the `settings\.section` and `conversation\.composer\.dock` registrations/,
    'the newest supported release row no longer records the served client and slot evidence',
  )
  assert.match(
    rowFor('0.3.0-rc.2'),
    /Default suite and smoke/,
    'the newest supported release row no longer records the smoke coverage',
  )
  assert.match(
    flat(compatibility),
    /`0\.2\.3-alpha\.4` is in range and is checked manually on disposable Hosts; it has no blocking job/,
    'the compatibility prose no longer records the manual release and absent blocking job',
  )
})

test('documents 0.4.0 as the current release with the published tarball example', () => {
  const prose = flat(readme)

  assert.ok(
    prose.includes('The first public release was `0.3.0`'),
    'the README no longer records the first public release',
  )
  assert.ok(
    prose.includes('The current published release is `0.4.0`'),
    'the README does not record 0.4.0 as the current published release',
  )
  assert.ok(
    prose.includes('The current release is `0.4.0`, published on 2026-12-20'),
    'the README does not record 0.4.0 as the current release with its publication date',
  )
  assert.ok(
    prose.includes('user-scripts/release.sh 0.4.0'),
    'the release helper example does not use 0.4.0',
  )
  assert.ok(
    prose.includes('user-scripts\\release.bat 0.4.0'),
    'the Windows release helper example does not use 0.4.0',
  )
  assert.ok(
    prose.includes('lucasholik-dsh-portal-0.4.0.tgz'),
    'the published tarball example does not use 0.4.0',
  )
  assert.doesNotMatch(
    readme,
    /lucasholik-dsh-portal-0\.3\.0\.tgz/,
    'the tarball example still uses the previous release',
  )
  assert.doesNotMatch(
    prose,
    /The next release is `0\.4\.0`/,
    'the README still records 0.4.0 as a future release',
  )
})
