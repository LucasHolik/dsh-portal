#!/usr/bin/env node
/**
 * Install this checkout as a bundle in a local DeepSeek Harness profile for
 * review.
 *
 * The helper validates that the checkout is a DSH bundle, runs the documented
 * `dsh plugin --profile <profile> add <checkout>` command, and checks the
 * composed profile for the dsh-portal row. It never writes profile files.
 *
 * Usage:
 *   node user-scripts/install-local.mjs [--profile <name>] [--repo <dir>]
 *        [--dsh <executable-or-js-entry>] [--dsh-prefix <npm-prefix>] [--help]
 *
 * The DSH CLI defaults to $DSH_BIN, then `dsh` on PATH. `--dsh-prefix`
 * resolves the CLI from an `npm install --prefix <dir>` tree, which is the
 * portable choice on Windows because it avoids the npm `.cmd` shim.
 *
 * Exit codes: 0 when the install and verification pass, 1 otherwise.
 */

import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** The repository root, used as the default checkout. */
const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

/** The Desktop app manages this profile name, and it is the default target. */
const DESKTOP_PROFILE = 'desktop'

/** The plugin row id, which stays unscoped (D-014). */
const ROW_ID = 'dsh-portal'

/** The scoped package name a bundle install records in the profile. */
const PACKAGE_NAME = '@lucasholik/dsh-portal'

/** The npm package whose CLI this helper drives. */
const DSH_PACKAGE = '@deepseek-ai/dsh'

/**
 * @typedef {object} Options
 * @property {string} profile
 * @property {string | undefined} repo
 * @property {string | undefined} dsh
 * @property {string | undefined} dshPrefix
 * @property {boolean} help
 */

/**
 * @typedef {object} DshInvocation
 * @property {string} command Executable to spawn.
 * @property {string[]} args Arguments that must precede the CLI arguments.
 * @property {boolean} shell Whether the command needs a shell (Windows shim).
 */

/**
 * @typedef {object} CommandResult
 * @property {number | null} status Exit status, or null when the command did not finish.
 * @property {NodeJS.Signals | null} signal Termination signal, if any.
 * @property {Error | null} error Spawn error, if any.
 * @property {string} stdout Captured stdout, empty when stdio is inherited.
 */

/**
 * @param {string[]} argv
 * @returns {Options}
 */
function parseArgs(argv) {
  /** @type {Options} */
  const options = {
    profile: DESKTOP_PROFILE,
    repo: undefined,
    dsh: undefined,
    dshPrefix: undefined,
    help: false,
  }

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    const value = argv[index + 1]

    switch (argument) {
      case '--profile':
        options.profile = requireValue(argument, value)
        index += 1
        break
      case '--repo':
        options.repo = requireValue(argument, value)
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
  if (value === undefined || value.length === 0 || value.startsWith('--')) {
    throw new Error(`${argument} needs a value`)
  }
  return value
}

function printUsage() {
  console.log(`usage: node user-scripts/install-local.mjs [options]

Install this checkout as a bundle in a local DeepSeek Harness profile for review.
The profile must already contain the web app.

  --profile <name>     profile to install into (default: desktop)
  --repo <dir>         checkout to link into the profile (default: this repository)
  --dsh <path>         DSH CLI executable or its JS entry point
  --dsh-prefix <dir>   npm prefix whose node_modules holds ${DSH_PACKAGE}
  --help, -h           show this help

Listeners:
  The plugin runs inside the DeepSeek Harness Host on this machine. A listener
  is an address and port on this machine that serves the already-running GUI;
  the phone or other device is only the browser client. The default empty
  configuration starts no listener and exposes nothing.

  In Settings > Portal listeners > Edit listeners, use an address on this
  machine: 127.0.0.1 for tailscale serve, the tailnet address or a LAN address,
  never the phone's or client's address.

  The optional allow list accepts IPv4 or IPv6 addresses or CIDRs, matched per
  family. With no rules, every address that can reach the port is allowed.
  Behind tailscale serve all clients appear as 127.0.0.1, so use tailnet ACLs.

  Any client that can reach a listener has owner-level access, so keep it on
  loopback or a private network.

The DSH CLI defaults to $DSH_BIN, then dsh on PATH. The desktop profile is
managed by the DeepSeek Harness Desktop app, so quit the app fully before
installing. The helper runs the documented plugin add command and checks the
composed profile for the ${ROW_ID} row. It never writes profile files itself.`)
}

/**
 * Validate that the checkout is a DSH bundle by reading its manifest. The
 * manifest content is never printed.
 *
 * @param {string} checkout
 */
function validateCheckout(checkout) {
  const manifestPath = join(checkout, 'package.json')
  /** @type {any} */
  let manifest
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (error instanceof SyntaxError) {
      throw new Error(`invalid JSON in checkout manifest ${manifestPath}: ${message}`)
    }
    throw new Error(`could not read checkout manifest ${manifestPath}: ${message}`)
  }

  const patch = manifest?.dsh?.bundle?.patch
  if (typeof patch !== 'string' || patch.trim().length === 0) {
    throw new Error(
      `checkout manifest ${manifestPath} declares no dsh.bundle.patch string; this is not a DSH bundle checkout`,
    )
  }
}

/**
 * Resolve the DSH CLI the same way `host-smoke.mjs` does. `--dsh-prefix`
 * finds `@deepseek-ai/dsh` under `<prefix>/node_modules` and runs its declared
 * bin with Node; otherwise `--dsh`, then `$DSH_BIN`, then `dsh` on PATH is
 * used, with a Windows `.cmd` or `.bat` shim handled through the shell and a
 * JavaScript entry run with Node.
 *
 * @param {Options} options
 * @returns {DshInvocation}
 */
function resolveDsh(options) {
  if (options.dshPrefix !== undefined) {
    const prefix = resolve(options.dshPrefix)
    const manifestPath = join(prefix, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
    if (!existsSync(manifestPath)) {
      throw new Error(`no ${DSH_PACKAGE} install under ${prefix}`)
    }

    /** @type {any} */
    let manifest
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`could not read ${manifestPath}: ${message}`)
    }
    const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.dsh
    if (typeof bin !== 'string' || bin.length === 0) {
      throw new Error(`the ${DSH_PACKAGE} install under ${prefix} declares no dsh bin entry`)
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
 * Run the DSH CLI with inherited stdio, so its own output, including pnpm
 * output, reaches the user unchanged. Nothing is captured or reprinted here.
 *
 * @param {DshInvocation} dsh
 * @param {string[]} args
 * @returns {Promise<CommandResult>}
 */
function runInherited(dsh, args) {
  return new Promise((resolveRun) => {
    const child = spawn(dsh.command, [...dsh.args, ...args], {
      stdio: 'inherit',
      shell: dsh.shell,
      windowsHide: true,
    })
    let settled = false

    /** @param {CommandResult} result */
    const finish = (result) => {
      if (settled) return
      settled = true
      resolveRun(result)
    }

    child.once('error', (error) => {
      finish({ status: null, signal: null, error, stdout: '' })
    })
    child.once('close', (status, signal) => {
      finish({ status, signal, error: null, stdout: '' })
    })
  })
}

/**
 * Run the DSH CLI with stdout captured and stderr drained, so one command can
 * be inspected without printing it. Neither stream is ever printed here.
 *
 * @param {DshInvocation} dsh
 * @param {string[]} args
 * @returns {Promise<CommandResult>}
 */
function runCaptured(dsh, args) {
  return new Promise((resolveRun) => {
    const child = spawn(dsh.command, [...dsh.args, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: dsh.shell,
      windowsHide: true,
    })
    let stdout = ''
    let settled = false

    /** @param {CommandResult} result */
    const finish = (result) => {
      if (settled) return
      settled = true
      resolveRun(result)
    }

    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk)
    })
    // Drain stderr so the child cannot block, but never store or print it.
    child.stderr?.resume()
    child.once('error', (error) => {
      finish({ status: null, signal: null, error, stdout: '' })
    })
    child.once('close', (status, signal) => {
      finish({ status, signal, error: null, stdout })
    })
  })
}

/**
 * @param {CommandResult} result
 * @returns {string}
 */
function describeExit(result) {
  if (result.signal !== null) return `signal ${result.signal}`
  return `exit code ${result.status ?? 'unknown'}`
}

/**
 * Whether the dump carries a dsh-portal row, accepting an optional list dash
 * and optional quotes around the id.
 *
 * @param {string} dump
 * @returns {boolean}
 */
function hasPortalRow(dump) {
  const row = new RegExp(`^\\s*(?:-\\s+)?id:\\s*["']?${ROW_ID}["']?\\s*$`, 'm')
  return row.test(dump)
}

/**
 * Print the token-free success summary, listener guidance and review steps.
 * The profile dump is never passed to this helper.
 *
 * @param {string} profile
 * @param {string} checkout
 */
function printSummary(profile, checkout) {
  console.log(`Installed ${PACKAGE_NAME} into the "${profile}" profile from ${checkout}.`)
  console.log('')
  console.log('Next steps:')
  console.log('  1. Reopen or reload the app or profile.')
  console.log('  2. Open Settings > Portal listeners (also on the Plugins page).')
  console.log('  3. Select Edit listeners to open the form.')
  console.log('  4. The portal indicator is beneath the chat composer in a session.')
  console.log('')
  console.log('How listeners work:')
  console.log(
    'The plugin runs inside the DeepSeek Harness Host on this machine. A listener is an address ' +
      'and port on this machine that serves the already-running GUI; the phone or other device ' +
      'is only the browser client. The default empty configuration starts no listener and ' +
      'exposes nothing.',
  )
  console.log('')
  console.log(
    'In Settings > Portal listeners > Edit listeners, use an address on this machine: 127.0.0.1 ' +
      "for tailscale serve, the tailnet address or a LAN address, never the phone's or client's " +
      'address.',
  )
  console.log('')
  console.log(
    'The optional allow list accepts IPv4 or IPv6 addresses or CIDRs, matched per family. With ' +
      'no rules, every address that can reach the port is allowed. Behind tailscale serve all ' +
      'clients appear as 127.0.0.1, so use tailnet ACLs. Any client that can reach a listener ' +
      'has owner-level access, so keep it on loopback or a private network.',
  )
  console.log('')
  console.log(
    `The installed bundle links to ${checkout}, so source changes load on the next app or ` +
      'Host reload.',
  )
}

/**
 * @param {string[]} [argv]
 * @returns {Promise<number>}
 */
export async function main(argv = process.argv.slice(2)) {
  /** @type {Options} */
  let options
  try {
    options = parseArgs(argv)
  } catch (error) {
    console.error(`install-local: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }

  if (options.help) {
    printUsage()
    return 0
  }

  try {
    const checkout = resolve(options.repo ?? REPO_ROOT)
    validateCheckout(checkout)
    const dsh = resolveDsh(options)

    if (options.profile.toLowerCase() === DESKTOP_PROFILE) {
      console.error(
        `install-local: warning: the DeepSeek Harness Desktop app manages the "${options.profile}" ` +
          'profile and must be fully quit before a CLI install.',
      )
    }

    const add = await runInherited(dsh, ['plugin', '--profile', options.profile, 'add', checkout])
    if (add.error !== null) {
      throw new Error(`could not run the DSH CLI: ${add.error.message}`)
    }
    if (add.status !== 0) {
      throw new Error(
        `the plugin add command failed (${describeExit(add)}); skipped the profile verification`,
      )
    }

    const dump = await runCaptured(dsh, ['--profile', options.profile, '--dump-config'])
    if (dump.error !== null) {
      throw new Error(`could not run the DSH CLI for verification: ${dump.error.message}`)
    }
    if (dump.status !== 0) {
      throw new Error(`the profile verification failed (${describeExit(dump)})`)
    }
    if (!hasPortalRow(dump.stdout)) {
      throw new Error(`the composed profile for "${options.profile}" has no ${ROW_ID} row`)
    }
    if (!dump.stdout.includes(PACKAGE_NAME)) {
      throw new Error(
        `the ${ROW_ID} row in the composed profile for "${options.profile}" does not name ${PACKAGE_NAME}`,
      )
    }

    printSummary(options.profile, checkout)
    return 0
  } catch (error) {
    console.error(`install-local: ${error instanceof Error ? error.message : String(error)}`)
    return 1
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
