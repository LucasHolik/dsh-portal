#!/usr/bin/env node
/**
 * Drive a disposable DeepSeek Harness Host for the compatibility and
 * end-to-end checks.
 *
 * Modes:
 *   smoke   initialise a disposable profile, install this plugin into it, hold
 *           the listener port, boot a Host, prove the retry, release the port,
 *           prove the listening state, read the token-free status route and
 *           request the GUI through the listener.
 *   e2e     boot a disposable Host and run `test/e2e.test.mjs` against it with a
 *           job-local launch token in the environment.
 *   latest  print the newest published 0.2.x `@deepseek-ai/dsh` from the npm
 *           registry, including pre-releases.
 *   supported
 *           print the newest published `@deepseek-ai/dsh` that satisfies the
 *           `engines.dsh` range declared in package.json.
 *   floor   print the declared inclusive floor of that range.
 *   probe   print the newest published `@deepseek-ai/dsh` newer than the
 *           supported range and outside it, or `none` when every published
 *           release is inside the range.
 *
 * The launch token and the boot URL never reach stdout, a file, a summary or a
 * commit: the Host output is filtered before it is printed, the token is kept
 * in memory only, and the disposable directory is removed on success and on
 * failure. Only Node built-ins are used so the same command works on macOS,
 * Windows and Linux.
 *
 * Usage:
 *   node user-scripts/host-smoke.mjs [--mode smoke|e2e|latest|supported|floor|probe]
 *        [--dsh <executable-or-js-entry>] [--dsh-prefix <npm-prefix>]
 *        [--repo <checkout>] [--work-dir <parent>] [--timeout <ms>] [--keep]
 *
 * The DSH binary defaults to `$DSH_BIN`, then `dsh` on PATH. `--dsh-prefix`
 * resolves the CLI from an `npm install --prefix <dir>` tree, which is the
 * portable choice on Windows because it avoids the npm `.cmd` shim.
 *
 * Exit codes: 0 when the check passes, 1 when it fails or is interrupted.
 */

import { spawn, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { request as httpRequest } from 'node:http'
import { createServer as createTcpServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** The repository root, used as the default checkout and test working directory. */
const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

/** The disposable profile every run initialises from the shipped web template. */
const PROFILE = 'dsh-portal-smoke'

/** The token-free status route the Host half registers on its `/api` bridge. */
const STATUS_PATH = '/api/dsh-portal/status'

/** The plugin row id, which stays unscoped (D-014). */
const ROW_ID = 'dsh-portal'

/** The scoped package name a bundle install records in the profile. */
const PACKAGE_NAME = '@lucasholik/dsh-portal'

/** The package whose published releases the compatibility selectors pick from. */
const DSH_PACKAGE = '@deepseek-ai/dsh'

/** The registry document for `DSH_PACKAGE`; no other network source is read. */
const REGISTRY_URL = `https://registry.npmjs.org/${encodeURIComponent(DSH_PACKAGE)}`

/** The token-free stdout value when no published release is above the range. */
export const PROBE_NONE = 'none'

/** How long the Host may take to print its launch URL. */
const BOOT_TIMEOUT_MS = 120_000

/** How long the status route may take to report the first expected state. */
const STATUS_TIMEOUT_MS = 30_000

/** How long a released port may take to reach `listening` through the back-off. */
const LISTEN_TIMEOUT_MS = 90_000

/** How long the end-to-end test may run once the Host is up. */
const E2E_TIMEOUT_MS = 180_000

/** Grace between SIGTERM and SIGKILL for a disposable child. */
const EXIT_GRACE_MS = 5_000

/** The largest amount of Host output retained in memory for diagnostics. */
const OUTPUT_LIMIT = 200_000

/**
 * @typedef {'smoke' | 'e2e' | 'latest' | 'supported' | 'floor' | 'probe'} Mode
 */

/**
 * @typedef {object} Options
 * @property {Mode} mode
 * @property {string | undefined} dsh
 * @property {string | undefined} dshPrefix
 * @property {string | undefined} repo
 * @property {string | undefined} workDir
 * @property {number} timeout
 * @property {boolean} keep
 * @property {boolean} help
 */

/**
 * @typedef {object} DshInvocation
 * @property {string} command Executable to spawn.
 * @property {string[]} args Arguments that must precede the CLI arguments.
 * @property {boolean} shell Whether the command needs a shell (Windows shim).
 */

/**
 * @typedef {object} HostState
 * @property {Mode} mode
 * @property {string} work
 * @property {Record<string, string>} env
 * @property {DshInvocation} dsh
 * @property {string} version
 * @property {import('node:child_process').ChildProcess | null} host
 * @property {import('node:child_process').ChildProcess | null} hostExtra
 * @property {Set<import('node:child_process').ChildProcess>} children
 * @property {import('node:net').Server | null} held
 * @property {number | null} heldPort
 * @property {string | null} origin
 * @property {string | null} token
 * @property {string[]} secrets
 * @property {string} output
 * @property {boolean} keep
 * @property {boolean} cleaned
 * @property {boolean} nonLoopback
 */

/**
 * @param {string[]} argv
 * @returns {Options}
 */
function parseArgs(argv) {
  /** @type {Options} */
  const options = {
    mode: 'smoke',
    dsh: undefined,
    dshPrefix: undefined,
    repo: undefined,
    workDir: undefined,
    timeout: BOOT_TIMEOUT_MS,
    keep: false,
    help: false,
  }

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    const value = argv[index + 1]

    switch (argument) {
      case '--mode':
        if (
          value !== 'smoke' &&
          value !== 'e2e' &&
          value !== 'latest' &&
          value !== 'supported' &&
          value !== 'floor' &&
          value !== 'probe'
        ) {
          throw new Error('--mode must be smoke, e2e, latest, supported, floor or probe')
        }
        options.mode = value
        index += 1
        break
      case '--dsh':
        options.dsh = requireValue(argument, value)
        index += 1
        break
      case '--dsh-prefix':
        options.dshPrefix = requireValue(argument, value)
        index += 1
        break
      case '--repo':
        options.repo = requireValue(argument, value)
        index += 1
        break
      case '--work-dir':
        options.workDir = requireValue(argument, value)
        index += 1
        break
      case '--timeout': {
        const parsed = Number.parseInt(requireValue(argument, value), 10)
        if (!Number.isInteger(parsed) || parsed <= 0)
          throw new Error('--timeout must be a positive integer')
        options.timeout = parsed
        index += 1
        break
      }
      case '--keep':
        options.keep = true
        break
      case '--help':
      case '-h':
        options.help = true
        break
      default:
        throw new Error(`unknown argument: ${argument}`)
    }
  }

  return options
}

/**
 * @param {string} argument
 * @param {string | undefined} value
 * @returns {string}
 */
function requireValue(argument, value) {
  if (value === undefined || value.startsWith('--')) throw new Error(`${argument} needs a value`)
  return value
}

function printUsage() {
  console.log(`usage: node user-scripts/host-smoke.mjs [options]

  --mode <smoke|e2e|latest|supported|floor|probe>  what to run (default: smoke)
                             latest: newest published 0.2.x DSH
                             supported: newest DSH satisfying engines.dsh
                             floor: declared inclusive floor of engines.dsh
                             probe: newest DSH above the supported range, or none
  --dsh <path>               DSH CLI executable or its JS entry point
  --dsh-prefix <dir>         npm prefix whose node_modules holds @deepseek-ai/dsh
  --repo <dir>               checkout to install and to run the e2e test from
  --work-dir <dir>           parent for the disposable directory (default: the OS temp dir)
  --timeout <ms>             how long the Host may take to print its launch URL
  --keep                     keep the disposable directory for debugging
  --help                     show this help

The DSH binary defaults to $DSH_BIN, then dsh on PATH. Every run uses a fresh
DSH_HOME under the disposable directory, a profile initialised from the shipped
web template, a loopback listener and its own registry-free install, and the
directory is removed on success and on failure. The launch token and the boot
URL are never printed or written.`)
}

/**
 * Compare two semantic version strings, including pre-release precedence.
 *
 * @param {string} left
 * @param {string} right
 * @returns {number}
 */
function compareVersions(left, right) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (a === null || b === null) throw new Error('not a semantic version')

  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1
  }

  // A release outranks any pre-release with the same core version.
  if (a.pre.length === 0 && b.pre.length === 0) return 0
  if (a.pre.length === 0) return 1
  if (b.pre.length === 0) return -1

  const length = Math.max(a.pre.length, b.pre.length)
  for (let index = 0; index < length; index += 1) {
    const leftPart = a.pre[index]
    const rightPart = b.pre[index]
    if (leftPart === undefined) return -1
    if (rightPart === undefined) return 1
    if (leftPart === rightPart) continue

    const leftNumber = /^\d+$/.test(leftPart)
    const rightNumber = /^\d+$/.test(rightPart)
    if (leftNumber && rightNumber) return Number(leftPart) < Number(rightPart) ? -1 : 1
    if (leftNumber) return -1
    if (rightNumber) return 1
    return leftPart < rightPart ? -1 : 1
  }

  return 0
}

/**
 * @param {string} value
 * @returns {{ major: number, minor: number, patch: number, pre: string[] } | null}
 */
function parseVersion(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(value)
  if (match === null) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] === undefined ? [] : match[4].split('.'),
  }
}

/**
 * Pick the newest published 0.2.x release, pre-releases included. A stable
 * 0.2.x release outranks its own pre-releases, and 0.3.x is always excluded.
 *
 * @param {string[]} versions
 * @returns {string | null}
 */
export function pickNewest02x(versions) {
  let newest = null
  for (const version of versions) {
    if (!/^0\.2\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) continue
    if (newest === null || compareVersions(version, newest) > 0) newest = version
  }
  return newest
}

/**
 * The only `engines.dsh` syntax this helper accepts: one or more space-separated
 * comparators, each an operator followed by a full semantic version. Ranges such
 * as `^0.2.2`, `~0.2`, `0.2.x`, `>=0.2.2 || <0.3.0` and hyphen ranges are
 * rejected instead of guessed, so a changed manifest fails loudly rather than
 * selecting the wrong release.
 */
const RANGE_COMPARATOR = /^(<=|>=|<|>|=)(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/

/**
 * Parse the declared DSH range into comparators, failing on any syntax this
 * helper does not implement explicitly.
 *
 * @param {string} range
 * @returns {{ operator: string, version: string }[]}
 */
function parseDshRange(range) {
  const text = String(range ?? '').trim()
  if (text.length === 0) throw new Error('the declared DSH range is empty')

  return text.split(/\s+/).map((token) => {
    const match = RANGE_COMPARATOR.exec(token)
    if (match === null) {
      throw new Error(
        `unsupported DSH range "${text}": expected space-separated comparators such as ">=0.2.2-rc.5 <0.3.0"`,
      )
    }
    return { operator: match[1], version: match[2] }
  })
}

/**
 * Return whether `version` satisfies every comparator in `range`, so bound
 * releases are inclusive or exclusive exactly as declared.
 *
 * Matching follows the DSH resolver, which calls
 * `semver.satisfies(version, range, { includePrerelease: true })`: pre-releases
 * inside the comparator bounds satisfy the range like releases, so
 * `0.3.0-rc.2` is inside `>=0.2.2-rc.5 <0.4.0`.
 *
 * @param {string} version
 * @param {string} range
 * @returns {boolean}
 */
export function satisfiesDshRange(version, range) {
  if (parseVersion(version) === null) throw new Error(`"${version}" is not a semantic version`)

  const comparators = parseDshRange(range)

  return comparators.every(({ operator, version: bound }) => {
    const order = compareVersions(version, bound)
    switch (operator) {
      case '>=':
        return order >= 0
      case '>':
        return order > 0
      case '<=':
        return order <= 0
      case '<':
        return order < 0
      case '=':
        return order === 0
      default:
        return false
    }
  })
}

/**
 * Pick the newest published release that satisfies `range`. Pre-releases are
 * considered with the same `includePrerelease` semantics as the DSH resolver,
 * and a newer release outside the range is skipped rather than treated as the
 * answer.
 *
 * @param {string[]} versions
 * @param {string} range
 * @returns {string | null}
 */
export function pickNewestSupported(versions, range) {
  // Validate the range once, so an unsupported range fails even on an empty list.
  parseDshRange(range)

  let newest = null
  for (const version of versions) {
    if (parseVersion(version) === null) continue
    if (!satisfiesDshRange(version, range)) continue
    if (newest === null || compareVersions(version, newest) > 0) newest = version
  }
  return newest
}

/**
 * Return the declared inclusive lower bound of `range`, which is the floor the
 * compatibility matrix must test. A range without an inclusive lower bound is
 * refused rather than guessed.
 *
 * @param {string} range
 * @returns {string}
 */
export function declaredFloor(range) {
  const comparators = parseDshRange(range)
  let floor = null
  for (const { operator, version } of comparators) {
    if (operator !== '>=') continue
    if (floor === null || compareVersions(version, floor) > 0) floor = version
  }
  if (floor === null) {
    throw new Error(
      `the declared DSH range "${String(range).trim()}" has no inclusive lower bound (>=) to use as the floor`,
    )
  }
  return floor
}

/**
 * Pick the newest published release above the supported range: newer than the
 * newest release that satisfies `range` and itself outside it. Returns null
 * when every published release is inside the range (or no release satisfies
 * it), so the probe has nothing to install.
 *
 * @param {string[]} versions
 * @param {string} range
 * @returns {string | null}
 */
export function pickNewestProbe(versions, range) {
  const supported = pickNewestSupported(versions, range)
  if (supported === null) return null

  let newest = null
  for (const version of versions) {
    if (parseVersion(version) === null) continue
    if (compareVersions(version, supported) <= 0) continue
    if (satisfiesDshRange(version, range)) continue
    if (newest === null || compareVersions(version, newest) > 0) newest = version
  }
  return newest
}

/**
 * Read the `engines.dsh` range from the repository's package.json.
 *
 * @param {string} [manifestPath]
 * @returns {string}
 */
export function readDshRange(manifestPath = join(REPO_ROOT, 'package.json')) {
  /** @type {any} */
  let manifest
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`could not read ${manifestPath}: ${message}`)
  }

  const range = manifest?.engines?.dsh
  if (typeof range !== 'string' || range.trim().length === 0) {
    throw new Error('package.json declares no engines.dsh range')
  }
  return range.trim()
}

/**
 * Fetch the registry document and return every published version.
 *
 * @returns {Promise<string[]>}
 */
async function fetchPublishedVersions() {
  const response = await fetch(REGISTRY_URL, {
    headers: { accept: 'application/vnd.npm.install-v1+json' },
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new Error(`the npm registry answered ${response.status}`)

  /** @type {any} */
  const document = await response.json()
  const versions = Object.keys(document?.versions ?? {})
  if (versions.length === 0) throw new Error('the npm registry lists no @deepseek-ai/dsh release')
  return versions
}

/**
 * Fetch the registry document and return the newest 0.2.x version.
 *
 * @returns {Promise<string>}
 */
async function fetchLatest02x() {
  const newest = pickNewest02x(await fetchPublishedVersions())
  if (newest === null) throw new Error('the npm registry lists no 0.2.x @deepseek-ai/dsh release')
  return newest
}

/**
 * Fetch the registry document and return the newest release satisfying the
 * declared `engines.dsh` range.
 *
 * @param {string} range
 * @returns {Promise<string>}
 */
async function fetchNewestSupported(range) {
  const newest = pickNewestSupported(await fetchPublishedVersions(), range)
  if (newest === null) {
    throw new Error(`the npm registry lists no @deepseek-ai/dsh release satisfying ${range}`)
  }
  return newest
}

/**
 * Fetch the registry document and return the newest release above the declared
 * `engines.dsh` range, or null when none exists.
 *
 * @param {string} range
 * @returns {Promise<string | null>}
 */
async function fetchNewestProbe(range) {
  return pickNewestProbe(await fetchPublishedVersions(), range)
}

/**
 * Remove every token, cookie and tokenised URL from a string. This is the last
 * line of defence for diagnostics; the caller's own messages are token-free by
 * construction.
 *
 * @param {string} text
 * @param {string[]} [secrets]
 * @returns {string}
 */
export function redact(text, secrets = []) {
  let output = String(text)
  for (const secret of secrets) {
    if (secret.length > 0) output = output.split(secret).join('[redacted]')
  }
  output = output.replace(/([?&](?:token|login)=)[^&\s"'<>]+/gi, '$1[redacted]')
  output = output.replace(/^(\s*(?:set-)?cookie\s*:).*$/gim, '$1 [redacted]')
  return output
}

/**
 * Return the printable part of captured output: any line carrying a secret or a
 * token query is dropped entirely, so neither the token nor the boot URL can
 * reach stdout.
 *
 * @param {string} text
 * @param {string[]} [secrets]
 * @returns {string}
 */
export function safeLines(text, secrets = []) {
  const kept = String(text)
    .split(/\r?\n/)
    .filter((line) => !isSecretLine(line, secrets))
  return redact(kept.join('\n'), secrets)
}

/**
 * @param {string} line
 * @param {string[]} secrets
 * @returns {boolean}
 */
function isSecretLine(line, secrets) {
  if (/[?&](?:token|login)=/i.test(line)) return true
  return secrets.some((secret) => secret.length > 0 && line.includes(secret))
}

/**
 * @param {string} hostname
 * @returns {boolean}
 */
function isLoopback(hostname) {
  const normalised = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return normalised === '127.0.0.1' || normalised === '::1' || normalised === 'localhost'
}

/**
 * @param {string} message
 * @param {ErrorOptions} [options]
 */
function fail(message, options) {
  const error = new Error(message, options)
  error.name = 'HostSmokeError'
  return error
}

/**
 * @param {Options} options
 * @returns {DshInvocation}
 */
function resolveDsh(options) {
  if (options.dshPrefix !== undefined) {
    const prefix = resolve(options.dshPrefix)
    const manifestPath = join(prefix, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
    if (!existsSync(manifestPath)) {
      throw fail(`no @deepseek-ai/dsh install under ${prefix}`)
    }

    /** @type {any} */
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.dsh
    if (typeof bin !== 'string' || bin.length === 0) {
      throw fail(`the @deepseek-ai/dsh install under ${prefix} declares no dsh bin entry`)
    }
    return { command: process.execPath, args: [join(dirname(manifestPath), bin)], shell: false }
  }

  const executable = options.dsh ?? process.env.DSH_BIN ?? 'dsh'
  if (/\.(?:mjs|cjs|js)$/i.test(executable)) {
    return { command: process.execPath, args: [executable], shell: false }
  }

  const shell = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(executable)
  return { command: executable, args: [], shell }
}

/**
 * Run the DSH CLI asynchronously, so a signal handler can always run and clean
 * up. A command that overruns its deadline is stopped with its process group.
 *
 * @param {HostState} state
 * @param {string[]} args
 * @param {number} [timeout]
 * @returns {Promise<{ status: number | null, signal: NodeJS.Signals | null, stdout: string, stderr: string }>}
 */
function runDsh(state, args, timeout = 300_000) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(state.dsh.command, [...state.dsh.args, ...args], {
      env: state.env,
      shell: state.dsh.shell,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    state.children.add(child)

    let stdout = ''
    let stderr = ''
    let settled = false

    const timer = setTimeout(() => {
      void stopProcess(child).then(() => {
        if (settled) return
        settled = true
        rejectRun(fail(`the DSH CLI did not finish within ${timeout} ms`))
      })
    }, timeout)

    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk)
    })
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.once('error', (error) => {
      state.children.delete(child)
      if (settled) return
      settled = true
      clearTimeout(timer)
      rejectRun(fail(`could not run the DSH CLI: ${error.message}`))
    })
    child.once('close', (status, signal) => {
      state.children.delete(child)
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveRun({ status, signal, stdout, stderr })
    })
  })
}

/**
 * @param {HostState} state
 * @param {string[]} args
 */
async function requireDshSuccess(state, args) {
  const result = await runDsh(state, args)
  if (result.status !== 0) {
    const tail = safeLines(String(result.stderr ?? ''), state.secrets)
      .trim()
      .split('\n')
      .slice(-5)
      .join('\n')
    throw fail(
      `the DSH CLI exited with ${result.status ?? result.signal ?? 'no status'}${tail ? `:\n${tail}` : ''}`,
    )
  }
  return result
}

/**
 * @param {HostState} state
 * @returns {Promise<string>}
 */
async function readDshVersion(state) {
  const result = await runDsh(state, ['--version'], 60_000)
  if (result.status !== 0) {
    throw fail(`the DSH CLI could not report its version (exit ${result.status ?? result.signal})`)
  }
  const version = String(result.stdout ?? '')
    .trim()
    .split('\n')[0]
  if (!/^\d+\.\d+\.\d+/.test(version)) throw fail('the DSH CLI printed no recognisable version')
  return version
}

/**
 * Initialise the disposable profile from the shipped web template. The command
 * dumps the composed profile and exits, so it never boots a Host.
 *
 * @param {HostState} state
 */
async function initProfile(state) {
  await requireDshSuccess(state, [
    '--profile',
    PROFILE,
    '--from-default-profile',
    'web',
    '--dump-config',
  ])
}

/**
 * Install the plugin into the disposable profile. The documented bundle install
 * is tried first; the documented manual `insert:` row is the fallback when the
 * install refuses the tested DSH release because of the declared range.
 *
 * @param {HostState} state
 * @param {string} repo
 * @returns {Promise<'bundle' | 'insert'>}
 */
async function installPlugin(state, repo) {
  const result = await runDsh(state, ['plugin', '--profile', PROFILE, 'add', repo])
  if (result.status === 0) return 'bundle'

  const tail = safeLines(String(result.stderr ?? ''), state.secrets)
    .trim()
    .split('\n')
    .slice(-5)
    .join('\n')
  console.error(
    `dsh-portal smoke: the bundle install did not complete (exit ${result.status}); using the documented insert row${tail ? `:\n${tail}` : ''}`,
  )

  // A failed install may still have recorded the bundle in the profile; the
  // loader must see exactly one dsh-portal row, so drop it before inserting.
  dropBundleFromProfile(state)

  const destination = join(profileDirectory(state), 'plugins', 'dsh-portal')
  mkdirSync(destination, { recursive: true })
  copyFileSync(join(repo, 'package.json'), join(destination, 'package.json'))
  for (const entry of ['src', 'locale']) {
    const source = join(repo, entry)
    if (existsSync(source)) cpSync(source, join(destination, entry), { recursive: true })
  }
  for (const entry of ['cordis.patch.yml', 'icon.svg']) {
    const source = join(repo, entry)
    if (existsSync(source)) copyFileSync(source, join(destination, entry))
  }
  return 'insert'
}

/**
 * Remove the bundle from the disposable profile's `dsh.profile.bundles` list,
 * so the insert-row fallback cannot activate the plugin twice.
 *
 * @param {HostState} state
 */
function dropBundleFromProfile(state) {
  const manifestPath = join(profileDirectory(state), 'package.json')
  try {
    /** @type {any} */
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    const bundles = manifest?.dsh?.profile?.bundles
    if (!Array.isArray(bundles)) return
    const kept = bundles.filter((bundle) => bundle !== PACKAGE_NAME)
    if (kept.length === bundles.length) return
    manifest.dsh.profile.bundles = kept
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  } catch {
    // The profile manifest is disposable; a missing or broken one is not fatal
    // here because the composed profile check reports the real problem.
  }
}

/**
 * Build the profile's own patch layer: a by-id override for the bundle row, or
 * the documented insert row that loads `src/index.js` directly. The listener
 * block is nested under `config:` in both shapes, at the depth each shape uses.
 *
 * @param {number} port
 * @param {'bundle' | 'insert'} install
 * @returns {string}
 */
export function profilePatch(port, install) {
  /** @param {number} indent */
  const listeners = (indent) =>
    `${' '.repeat(indent)}listeners:\n` +
    `${' '.repeat(indent + 2)}- address: "127.0.0.1"\n` +
    `${' '.repeat(indent + 4)}port: ${port}\n`

  const patch =
    install === 'bundle'
      ? `# dsh-portal compatibility smoke: override the installed bundle row for this profile.\n- id: ${ROW_ID}\n  config:\n${listeners(4)}`
      : `# dsh-portal compatibility smoke: load the checkout directly.\n- insert:\n    - id: ${ROW_ID}\n      name: ./plugins/${ROW_ID}/src/index.js\n      config:\n${listeners(8)}`

  return patch
}

/**
 * @param {HostState} state
 * @param {number} port
 * @param {'bundle' | 'insert'} install
 */
function writeProfilePatch(state, port, install) {
  writeFileSync(join(profileDirectory(state), 'cordis.patch.yml'), profilePatch(port, install))
}

/**
 * Confirm the composed profile carries the configured listener, without
 * printing the whole tree.
 *
 * @param {HostState} state
 * @param {number} port
 */
async function assertProfileRow(state, port) {
  const result = await requireDshSuccess(state, ['--profile', PROFILE, '--dump-config'])
  const dump = String(result.stdout ?? '')
  if (!dump.includes(`id: ${ROW_ID}`)) {
    throw fail(`the composed profile has no ${ROW_ID} row`)
  }
  if (!dump.includes(`port: ${port}`)) {
    throw fail('the composed profile does not carry the smoke listener port')
  }
}

/**
 * @param {HostState} state
 * @returns {string}
 */
function profileDirectory(state) {
  return join(state.work, 'home', 'profiles', PROFILE)
}

/**
 * Bind a loopback port and keep the listener open, so the plugin's first bind
 * fails with `EADDRINUSE` and the retry path is exercised.
 *
 * @returns {Promise<{ server: import('node:net').Server, port: number }>}
 */
function holdPort() {
  const server = createTcpServer()
  return new Promise((resolvePort, reject) => {
    const onError = (error) => reject(error)
    server.once('error', onError)
    server.listen({ host: '127.0.0.1', port: 0 }, () => {
      server.off('error', onError)
      const address = /** @type {import('node:net').AddressInfo} */ (server.address())
      resolvePort({ server, port: address.port })
    })
  })
}

/**
 * @param {import('node:net').Server} server
 * @returns {Promise<void>}
 */
function closeServer(server) {
  return new Promise((resolveClose) => {
    if (!server.listening) {
      resolveClose()
      return
    }
    server.close(() => resolveClose())
  })
}

/**
 * Release the held port so the next retry can bind.
 *
 * @param {HostState} state
 */
async function releaseHeldPort(state) {
  const server = state.held
  state.held = null
  if (server !== null) await closeServer(server)
}

/**
 * @param {HostState} state
 * @returns {import('node:child_process').ChildProcess}
 */
function spawnHost(state) {
  const args = [
    ...state.dsh.args,
    '--profile',
    PROFILE,
    '--host',
    '127.0.0.1',
    '--port',
    '0',
    '--no-open',
  ]
  return spawn(state.dsh.command, args, {
    env: state.env,
    shell: state.dsh.shell,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
}

/**
 * @param {HostState} state
 * @param {string} chunk
 */
function appendOutput(state, chunk) {
  state.output = `${state.output}${chunk}`.slice(-OUTPUT_LIMIT)
}

/**
 * Scan the captured output for the Host's tokenised launch URL and keep it in
 * memory. Nothing is printed here.
 *
 * @param {HostState} state
 */
function scanForLaunchUrl(state) {
  if (state.origin !== null) return
  const match = /(https?:\/\/[^\s"'<>]+[?&]token=([^\s"'<>]+))/.exec(state.output)
  if (match === null) return

  /** @type {URL} */
  let url
  try {
    url = new URL(match[1])
  } catch {
    return
  }

  if (!isLoopback(url.hostname)) {
    state.nonLoopback = true
    return
  }

  const token = url.searchParams.get('token')
  if (token === null || token.length === 0) return

  state.origin = url.origin
  state.token = token
  state.secrets = [...new Set([match[1], match[2], token, encodeURIComponent(token)])]
}

/**
 * Boot a disposable Host and wait until it prints a loopback launch URL and
 * answers on it.
 *
 * @param {HostState} state
 * @param {Options} options
 */
async function bootHost(state, options) {
  const child = spawnHost(state)
  state.host = child
  child.stdout?.on('data', (chunk) => {
    appendOutput(state, String(chunk))
    scanForLaunchUrl(state)
  })
  child.stderr?.on('data', (chunk) => {
    appendOutput(state, String(chunk))
    scanForLaunchUrl(state)
  })

  const deadline = Date.now() + options.timeout
  while (state.origin === null) {
    if (state.nonLoopback) throw fail('the Host advertised a non-loopback address')
    if (child.exitCode !== null || child.signalCode !== null) {
      throw fail(
        `the Host exited before it printed its launch URL (${child.exitCode ?? child.signalCode})`,
      )
    }
    if (Date.now() >= deadline) {
      throw fail(`the Host did not print its launch URL within ${options.timeout} ms`)
    }
    await delay(100)
  }

  await waitForOrigin(state.origin, 20_000)
}

/**
 * Wait until the Host origin answers any HTTP request, so the following
 * requests cannot race the server start.
 *
 * @param {string} origin
 * @param {number} timeoutMs
 */
async function waitForOrigin(origin, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  /** @type {Error | null} */
  let lastError = null

  while (Date.now() < deadline) {
    try {
      await request(origin, { timeoutMs: 5_000 })
      return
    } catch (error) {
      lastError = /** @type {Error} */ (error)
      await delay(100)
    }
  }

  throw fail(`the Host origin did not answer within ${timeoutMs} ms`, {
    cause: lastError ?? undefined,
  })
}

/**
 * Send one request and collect the whole response.
 *
 * @param {string} url
 * @param {{ method?: string, headers?: Record<string, string>, body?: string, timeoutMs?: number }} [options]
 * @returns {Promise<{ status: number, headers: import('node:http').IncomingHttpHeaders, body: Buffer }>}
 */
function request(url, { method = 'GET', headers = {}, body, timeoutMs = 10_000 } = {}) {
  return new Promise((resolveRequest, reject) => {
    const req = httpRequest(url, { method, headers, agent: false }, (response) => {
      /** @type {Buffer[]} */
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('error', reject)
      response.on('end', () => {
        resolveRequest({
          status: response.statusCode ?? 0,
          headers: response.headers,
          body: Buffer.concat(chunks),
        })
      })
    })
    req.setTimeout(timeoutMs, () => req.destroy(new Error('the request timed out')))
    req.on('error', reject)
    if (body === undefined) req.end()
    else req.end(body)
  })
}

/**
 * Exchange the launch token for the owner cookie, exactly as a browser would,
 * and return the `name=value` pairs. The token is used once and never printed.
 *
 * @param {HostState} state
 * @returns {Promise<string>}
 */
async function exchangeCookie(state) {
  if (state.origin === null || state.token === null)
    throw fail('the Host launch URL was not captured')
  const tokenised = `${state.origin}/?token=${encodeURIComponent(state.token)}`
  const response = await request(tokenised, { headers: { accept: 'text/html' }, timeoutMs: 15_000 })
  const cookies = response.headers['set-cookie']
  if (!Array.isArray(cookies) || cookies.length === 0) {
    throw fail(`the launch token exchange answered ${response.status} without an owner cookie`)
  }
  return cookies.map((cookie) => cookie.split(';')[0]).join('; ')
}

/**
 * Read and parse one JSON response.
 *
 * @param {string} url
 * @param {Record<string, string>} [headers]
 * @returns {Promise<{ status: number, json: any }>}
 */
async function requestJson(url, headers = {}) {
  const response = await request(url, { headers: { accept: 'application/json', ...headers } })
  /** @type {any} */
  let json = null
  try {
    json = JSON.parse(response.body.toString('utf8'))
  } catch {
    json = null
  }
  return { status: response.status, json }
}

/**
 * Poll the token-free status route until the single listener reports the
 * expected state.
 *
 * @param {HostState} state
 * @param {string} cookie
 * @param {string} expected
 * @param {number} timeoutMs
 * @returns {Promise<any>}
 */
async function waitForState(state, cookie, expected, timeoutMs) {
  if (state.origin === null) throw fail('the Host origin was not captured')
  const deadline = Date.now() + timeoutMs
  let lastStatus = 0
  let lastState = 'none'

  while (Date.now() < deadline) {
    try {
      const { status, json } = await requestJson(`${state.origin}${STATUS_PATH}`, { cookie })
      lastStatus = status
      if (status === 200 && Array.isArray(json?.listeners)) {
        const listener = json.listeners[0]
        lastState = String(listener?.state ?? 'none')
        if (json.listeners.length === 1 && listener.state === expected) return listener
      }
    } catch {
      // The Host may still be starting; keep polling until the deadline.
    }
    await delay(250)
  }

  throw fail(
    `the status route never reported ${expected} (last status ${lastStatus}, last state ${lastState})`,
  )
}

/**
 * Request the GUI through the listener and check the two markers the client
 * needs, then read the portal's own status route through the proxy with no
 * cookie, which proves the owner cookie is injected.
 *
 * @param {HostState} state
 * @param {number} port
 */
async function checkProxy(port) {
  const listener = `http://127.0.0.1:${port}`
  const page = await request(`${listener}/`, { timeoutMs: 30_000 })
  if (page.status !== 200)
    throw fail(`the GUI request through the listener answered ${page.status}`)
  if (!/text\/html/i.test(String(page.headers['content-type']))) {
    throw fail('the GUI response through the listener is not HTML')
  }
  const html = page.body.toString('utf8')
  if (!html.includes('<div id="root"')) throw fail('the served HTML has no GUI root element')
  if (!html.includes('__DSH_BOOT__')) throw fail('the served HTML has no DSH boot marker')

  const proxied = await requestJson(`${listener}${STATUS_PATH}`)
  if (proxied.status !== 200) {
    throw fail(`the status route through the listener answered ${proxied.status}`)
  }
  if (proxied.json?.listeners?.[0]?.state !== 'listening') {
    throw fail('the status route through the listener did not report a listening portal')
  }
}

/**
 * @param {HostState} state
 * @param {string} repo
 * @param {Options} options
 */
async function runSmoke(state, repo, options) {
  await initProfile(state)
  const held = await holdPort()
  state.held = held.server
  state.heldPort = held.port

  const install = await installPlugin(state, repo)
  writeProfilePatch(state, held.port, install)
  await assertProfileRow(state, held.port)

  await bootHost(state, options)
  const cookie = await exchangeCookie(state)

  const retrying = await waitForState(state, cookie, 'retrying', STATUS_TIMEOUT_MS)
  if (retrying.lastError?.code !== 'EADDRINUSE') {
    throw fail(
      `the retrying listener did not report EADDRINUSE (got ${retrying.lastError?.code ?? 'none'})`,
    )
  }

  await releaseHeldPort(state)
  await waitForState(state, cookie, 'listening', LISTEN_TIMEOUT_MS)
  await checkProxy(held.port)

  console.log(
    `dsh-portal smoke: dsh=${state.version} install=${install} retry=ok status=ok proxy=ok`,
  )
}

/**
 * @param {HostState} state
 * @param {string} repo
 * @param {Options} options
 */
async function runE2e(state, repo, options) {
  await initProfile(state)
  await bootHost(state, options)
  if (state.origin === null || state.token === null)
    throw fail('the Host launch URL was not captured')

  const child = spawn(process.execPath, ['--test', 'test/e2e.test.mjs'], {
    cwd: repo,
    env: { ...state.env, DSH_PORTAL_E2E_ORIGIN: state.origin, DSH_PORTAL_E2E_TOKEN: state.token },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  state.hostExtra = child

  /** @type {string} */
  let output = ''
  child.stdout?.on('data', (chunk) => {
    output += String(chunk)
  })
  child.stderr?.on('data', (chunk) => {
    output += String(chunk)
  })

  const exited = await waitForExit(child, E2E_TIMEOUT_MS)
  if (!exited) {
    await stopProcess(child)
    throw fail(`the end-to-end test did not finish within ${E2E_TIMEOUT_MS} ms`)
  }

  const printable = safeLines(output, state.secrets).trim()
  if (printable.length > 0) console.log(printable)
  if (child.exitCode !== 0) {
    throw fail(`the end-to-end test failed (${child.exitCode ?? child.signalCode ?? 'no status'})`)
  }

  console.log(`dsh-portal e2e: dsh=${state.version} result=passed`)
}

/**
 * @param {import('node:child_process').ChildProcess} child
 * @param {number} timeoutMs
 * @returns {Promise<boolean>}
 */
function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true)
  return new Promise((resolveExit) => {
    const timer = setTimeout(() => {
      child.off('exit', onExit)
      resolveExit(false)
    }, timeoutMs)
    function onExit() {
      clearTimeout(timer)
      resolveExit(true)
    }
    child.once('exit', onExit)
  })
}

/**
 * Stop one disposable child, using the process tree on Windows and the process
 * group elsewhere.
 *
 * @param {import('node:child_process').ChildProcess | null} child
 */
async function stopProcess(child) {
  if (child === null || child.exitCode !== null || child.signalCode !== null) return
  signalProcess(child, 'SIGTERM')
  if (await waitForExit(child, EXIT_GRACE_MS)) return
  signalProcess(child, 'SIGKILL')
  await waitForExit(child, EXIT_GRACE_MS)
}

/**
 * @param {import('node:child_process').ChildProcess} child
 * @param {NodeJS.Signals} signal
 */
function signalProcess(child, signal) {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' })
    return
  }
  try {
    if (child.pid !== undefined) process.kill(-child.pid, signal)
  } catch {
    try {
      child.kill(signal)
    } catch {
      // The child has already gone; there is nothing left to stop.
    }
  }
}

/**
 * @param {HostState} state
 * @returns {Promise<void>}
 */
async function cleanup(state) {
  if (state.cleaned) return
  state.cleaned = true

  for (const child of state.children) await stopProcess(child)
  state.children.clear()
  await stopProcess(state.hostExtra ?? null)
  await stopProcess(state.host)
  state.host = null
  await releaseHeldPort(state)

  if (state.keep) {
    console.error(`dsh-portal: kept the disposable directory at ${state.work}`)
    return
  }
  if (state.work === '') return

  try {
    rmSync(state.work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (error) {
    console.error(`dsh-portal: could not remove ${state.work}: ${String(error?.message ?? error)}`)
  }
}

/**
 * @param {HostState} state
 * @param {unknown} error
 */
function reportFailure(state, error) {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`dsh-portal ${state.mode} failed: ${redact(message, state.secrets)}`)

  const lines = safeLines(state.output, state.secrets)
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0)
    .slice(-20)
  if (lines.length === 0) return

  console.error('host output:')
  for (const line of lines) console.error(`  ${line}`)
}

/**
 * @param {HostState} state
 */
function installSignalCleanup(state) {
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      console.error(`dsh-portal ${state.mode} interrupted`)
      cleanup(state).then(() => process.exit(1))
    })
  }
}

/**
 * @param {Options} options
 * @returns {Promise<number>}
 */
export async function main(argv = process.argv.slice(2)) {
  /** @type {Options} */
  let options
  try {
    options = parseArgs(argv)
  } catch (error) {
    console.error(`dsh-portal: ${error instanceof Error ? error.message : String(error)}`)
    printUsage()
    return 1
  }

  if (options.help) {
    printUsage()
    return 0
  }

  if (
    options.mode === 'latest' ||
    options.mode === 'supported' ||
    options.mode === 'floor' ||
    options.mode === 'probe'
  ) {
    try {
      let version
      if (options.mode === 'latest') {
        version = await fetchLatest02x()
      } else {
        const range = readDshRange()
        if (options.mode === 'supported') version = await fetchNewestSupported(range)
        else if (options.mode === 'floor') version = declaredFloor(range)
        else version = (await fetchNewestProbe(range)) ?? PROBE_NONE
      }
      console.log(version)
      return 0
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(`dsh-portal ${options.mode}: ${message}`)
      return 1
    }
  }

  const repo = resolve(options.repo ?? REPO_ROOT)
  /** @type {HostState} */
  const state = {
    mode: options.mode,
    work: '',
    env: {},
    dsh: { command: process.execPath, args: [], shell: false },
    version: 'unknown',
    host: null,
    hostExtra: null,
    children: new Set(),
    held: null,
    heldPort: null,
    origin: null,
    token: null,
    secrets: [],
    output: '',
    keep: options.keep,
    cleaned: false,
    nonLoopback: false,
  }

  try {
    state.dsh = resolveDsh(options)
    const parent = resolve(options.workDir ?? tmpdir())
    mkdirSync(parent, { recursive: true })
    state.work = mkdtempSync(join(parent, `dsh-portal-${options.mode}-`))
    state.env = {
      ...process.env,
      DSH_HOME: join(state.work, 'home'),
      DSH_TELEMETRY_MODE: 'DISABLED',
      npm_config_store_dir: join(state.work, 'pnpm-store'),
      npm_config_cache: process.env.npm_config_cache ?? join(state.work, 'npm-cache'),
      PNPM_HOME: join(state.work, 'pnpm-home'),
    }
    installSignalCleanup(state)

    state.version = await readDshVersion(state)
    console.error(`dsh-portal ${options.mode}: disposable DSH ${state.version} in ${state.work}`)

    if (options.mode === 'e2e') await runE2e(state, repo, options)
    else await runSmoke(state, repo, options)
    return 0
  } catch (error) {
    reportFailure(state, error)
    return 1
  } finally {
    await cleanup(state)
  }
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(String(process.argv[1]))).href

if (invokedDirectly) {
  main().then((code) => {
    process.exitCode = code
  })
}
