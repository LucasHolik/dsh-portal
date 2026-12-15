#!/usr/bin/env node
// Cut a release from main and stop before publishing.
//
// release.sh and release.bat both call this engine, so the two entry points
// behave identically. Only git, npm and Node built-ins are used. Publishing is
// deliberately absent: the final message prints the command for the owner.

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PUBLISH_COMMAND = 'npm publish --access public'
const RELEASE_BRANCH = 'main'
const VERSION_PATTERN = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/
const VERSION_FILES = ['package.json', 'package-lock.json']

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const containingDirectory = resolve(scriptDirectory, '..')

class ReleaseError extends Error {}

/** @type {string} */
let repositoryRoot = ''

/**
 * @param {string} message
 * @returns {never}
 */
function fail(message) {
  throw new ReleaseError(message)
}

/**
 * @param {string} name
 * @param {string[]} args
 * @param {{ capture?: boolean, shell?: boolean }} [options]
 */
function runProcess(name, args, options = {}) {
  const result = spawnSync(name, args, {
    cwd: repositoryRoot,
    encoding: 'utf8',
    shell: options.shell ?? false,
    stdio: options.capture ? 'pipe' : 'inherit',
  })
  if (result.error) fail(`could not run ${name}: ${result.error.message}`)
  return result
}

/**
 * @param {string[]} args
 */
function runGit(args) {
  return runProcess('git', args)
}

/**
 * @param {string[]} args
 */
function gitOutput(args) {
  const result = runProcess('git', args, { capture: true })
  if (result.status !== 0) {
    fail(`git ${args.join(' ')} failed: ${(result.stderr ?? '').trim()}`)
  }
  return result.stdout.trim()
}

/**
 * @param {string[]} args
 */
function runNpm(args) {
  // Windows cannot start npm.cmd without a shell, so the command line is built
  // from fixed arguments only. No user input reaches it.
  if (process.platform === 'win32') {
    return runProcess(`npm ${args.join(' ')}`, [], { shell: true })
  }
  return runProcess('npm', args)
}

/**
 * @param {string} name
 */
function readJsonFile(name) {
  const path = join(repositoryRoot, name)
  if (!existsSync(path)) fail(`${name} is missing from the repository root`)
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    fail(`${name} is not valid JSON: ${error.message}`)
  }
}

/**
 * Read the manifest and lockfile and refuse when their versions disagree.
 *
 * @returns {string}
 */
function readVersions() {
  const manifest = readJsonFile('package.json')
  const lock = readJsonFile('package-lock.json')
  const manifestVersion = manifest.version
  if (typeof manifestVersion !== 'string' || !VERSION_PATTERN.test(manifestVersion)) {
    fail(`package.json version "${manifestVersion}" is not a strict X.Y.Z version`)
  }

  const lockVersions = [
    ['package-lock.json version', lock.version],
    ['package-lock.json packages[""].version', lock.packages?.['']?.version],
  ]
  for (const [label, value] of lockVersions) {
    if (value !== undefined && value !== manifestVersion) {
      fail(
        `package.json and package-lock.json disagree: package.json is ${manifestVersion} but ${label} is ${value}`,
      )
    }
  }
  if (lockVersions.every(([, value]) => value === undefined)) {
    fail('package-lock.json carries no version; run npm install to regenerate it')
  }
  return manifestVersion
}

/**
 * @returns {string}
 */
function parseVersionArgument() {
  const args = process.argv.slice(2)
  if (args.length !== 1) {
    fail('usage: release.sh X.Y.Z (on Windows: release.bat X.Y.Z)')
  }
  const raw = args[0]
  const candidate = raw.startsWith('v') ? raw.slice(1) : raw
  if (!VERSION_PATTERN.test(candidate)) {
    fail(`"${raw}" is not a version in X.Y.Z form; a leading v is allowed`)
  }
  return candidate
}

/**
 * @param {string} candidate
 * @param {string} current
 * @returns {boolean}
 */
function isGreater(candidate, current) {
  const left = candidate.split('.').map(Number)
  const right = current.split('.').map(Number)
  for (let index = 0; index < 3; index++) {
    if (left[index] !== right[index]) return left[index] > right[index]
  }
  return false
}

/**
 * @returns {string}
 */
function findRepositoryRoot() {
  const result = spawnSync('git', ['-C', containingDirectory, 'rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
  })
  if (result.error) fail(`could not run git: ${result.error.message}`)
  if (result.status !== 0) {
    fail(`${containingDirectory} is not inside a git working tree`)
  }
  return result.stdout.trim()
}

function verifyBranch() {
  const result = runProcess('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], {
    capture: true,
  })
  if (result.status !== 0) {
    fail(`HEAD is detached; check out ${RELEASE_BRANCH} before releasing`)
  }
  const branch = result.stdout.trim()
  if (branch !== RELEASE_BRANCH) {
    fail(`release from ${RELEASE_BRANCH} only; the current branch is ${branch}`)
  }
}

function verifyCleanTree() {
  const result = runProcess('git', ['status', '--porcelain', '--untracked-files=all'], {
    capture: true,
  })
  if (result.status !== 0) {
    fail(`git status failed: ${(result.stderr ?? '').trim()}`)
  }
  const changes = result.stdout.trim()
  if (changes) {
    fail(`the working tree is not clean; commit or remove the changes first:\n${changes}`)
  }
}

/**
 * @param {string} name
 * @returns {string}
 */
function revision(name) {
  return gitOutput(['rev-parse', name])
}

/**
 * @param {string} tag
 * @returns {string | null}
 */
function tagCommit(tag) {
  const result = runProcess(
    'git',
    ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`],
    {
      capture: true,
    },
  )
  return result.status === 0 ? result.stdout.trim() : null
}

/**
 * @param {string} tag
 * @returns {boolean}
 */
function remoteTagExists(tag) {
  const result = runProcess('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`], {
    capture: true,
  })
  if (result.status !== 0) {
    fail(`could not check origin for ${tag}: ${(result.stderr ?? '').trim()}`)
  }
  return result.stdout.split('\n').some((line) => line.trim().endsWith(`refs/tags/${tag}`))
}

/**
 * @param {string} version
 * @returns {boolean}
 */
function isReleaseCommit(version) {
  const result = runProcess('git', ['log', '-1', '--format=%s'], { capture: true })
  return result.status === 0 && result.stdout.trim() === `Release ${version}`
}

/**
 * Push main and the release tag without ever rewriting history.
 *
 * @param {string} version
 */
function pushBranchAndTag(version) {
  console.log(`Pushing ${RELEASE_BRANCH}`)
  const branch = runGit(['push', 'origin', RELEASE_BRANCH])
  if (branch.status !== 0) {
    fail(
      `git push origin ${RELEASE_BRANCH} failed; the commit and tag stay local, and rerunning the same version finishes the push`,
    )
  }

  console.log(`Pushing v${version}`)
  const tag = runGit(['push', 'origin', `refs/tags/v${version}`])
  if (tag.status !== 0) {
    fail(
      `git push origin refs/tags/v${version} failed; rerunning the same version finishes the push`,
    )
  }
}

/**
 * Finish a release that already exists, for example after an interrupted run.
 * No new commit is created and a pushed tag is never moved. When HEAD is still
 * the release commit, an interrupted branch or tag push is retried. When later
 * commits exist, they are left alone.
 *
 * @param {string} version
 */
function finishExistingRelease(version) {
  const tag = `v${version}`
  const head = revision('HEAD')
  console.log(`Release ${version} is already cut.`)

  let commit = tagCommit(tag)
  if (!commit) {
    if (remoteTagExists(tag)) {
      console.log(`Fetching the existing ${tag} tag from origin`)
      const fetched = runGit(['fetch', 'origin', `refs/tags/${tag}:refs/tags/${tag}`])
      if (fetched.status !== 0) fail(`could not fetch ${tag} from origin`)
      commit = tagCommit(tag)
    } else if (isReleaseCommit(version)) {
      console.log(`Creating the missing ${tag} tag on the release commit`)
      const tagged = runGit(['tag', '-a', tag, '-m', `Release ${version}`])
      if (tagged.status !== 0) fail(`could not create the ${tag} tag`)
      commit = tagCommit(tag)
    } else {
      fail(`${tag} is missing and HEAD is not the Release ${version} commit; resolve this by hand`)
    }
  }

  if (!commit) fail(`${tag} is still missing after recovery`)
  const subject = gitOutput(['log', '-1', '--format=%s', commit])
  if (subject !== `Release ${version}`) {
    fail(`${tag} points at a commit whose subject is "${subject}", not "Release ${version}"`)
  }

  const ancestor = runProcess('git', ['merge-base', '--is-ancestor', commit, head], {
    capture: true,
  })
  if (ancestor.status !== 0) {
    fail(`${tag} points at ${commit}, which is not in the history of HEAD ${head}`)
  }

  if (commit === head) {
    pushBranchAndTag(version)
  } else if (!remoteTagExists(tag)) {
    console.log(`Pushing v${version}`)
    const pushed = runGit(['push', 'origin', `refs/tags/v${version}`])
    if (pushed.status !== 0) {
      fail(`git push origin refs/tags/v${version} failed; rerunning the same version retries it`)
    }
  }

  console.log(`Release ${version} is already cut; no new commit or tag was created.`)
  console.log(
    'If it is not on the registry yet, publish it yourself as docs/RELEASING.md describes.',
  )
}

function runGates() {
  const gates = [
    ['npm test', ['test']],
    ['npm run lint', ['run', 'lint']],
    ['npm run format:check', ['run', 'format:check']],
    ['npm run typecheck', ['run', 'typecheck']],
  ]

  for (const [label, args] of gates) {
    console.log(`Running ${label}`)
    const result = runNpm(args)
    if (result.status !== 0) {
      fail(`the ${label} gate failed; fix it and run the release again`)
    }
  }

  console.log('Running git diff --check')
  const diff = runGit(['diff', '--check'])
  if (diff.status !== 0) {
    fail('git diff --check found whitespace problems; fix them and run the release again')
  }
}

/**
 * Put the two version files back to their committed state after a failed bump
 * or a failed post-bump gate, so a rerun starts from a clean tree.
 */
function restoreVersionFiles() {
  console.log(`Restoring ${VERSION_FILES.join(' and ')} to the committed version`)
  const restored = runProcess('git', ['checkout', '--', ...VERSION_FILES], { capture: true })
  if (restored.status !== 0) {
    fail(
      `could not restore ${VERSION_FILES.join(' and ')} after the failed release: ${(restored.stderr ?? '').trim()}`,
    )
  }
}

/**
 * @param {string} version
 */
function bumpAndCommit(version) {
  console.log(`Updating package.json and package-lock.json to ${version}`)
  const bumped = runNpm(['version', version, '--no-git-tag-version'])
  if (bumped.status !== 0) {
    restoreVersionFiles()
    fail(`npm version ${version} failed; package.json and package-lock.json were not updated`)
  }

  let updated
  try {
    updated = readVersions()
  } catch (error) {
    restoreVersionFiles()
    throw error
  }
  if (updated !== version) {
    restoreVersionFiles()
    fail(`the version bump left package.json at ${updated} instead of ${version}`)
  }

  const status = runProcess('git', ['status', '--porcelain'], { capture: true })
  const changed = status.stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => line.slice(3).split(' -> ').pop())
  const unexpected = changed.filter((path) => !VERSION_FILES.includes(path))
  if (unexpected.length > 0) {
    restoreVersionFiles()
    fail(
      `the version bump changed files outside ${VERSION_FILES.join(' and ')}: ${unexpected.join(', ')}`,
    )
  }

  try {
    runGates()
  } catch (error) {
    restoreVersionFiles()
    throw error
  }

  console.log(`Committing Release ${version}`)
  const added = runGit(['add', '--', ...VERSION_FILES])
  if (added.status !== 0) fail('git add of the version files failed')
  const committed = runGit(['commit', '-m', `Release ${version}`])
  if (committed.status !== 0) fail(`git commit -m "Release ${version}" failed`)
}

/**
 * @param {string} version
 */
function tagAndPush(version) {
  const tag = `v${version}`
  console.log(`Tagging ${tag}`)
  const tagged = runGit(['tag', '-a', tag, '-m', `Release ${version}`])
  if (tagged.status !== 0) fail(`could not create the annotated ${tag} tag`)

  pushBranchAndTag(version)

  console.log('')
  console.log(`Release ${version} is committed, tagged and pushed to origin.`)
  console.log('This script stops before publishing.')
  console.log('')
  console.log("Publishing is the owner's manual step. With your own npm login and 2FA, run:")
  console.log('')
  console.log(PUBLISH_COMMAND)
}

function main() {
  const version = parseVersionArgument()
  repositoryRoot = findRepositoryRoot()
  const currentVersion = readVersions()

  verifyBranch()
  verifyCleanTree()

  if (currentVersion === version && (tagCommit(`v${version}`) || isReleaseCommit(version))) {
    finishExistingRelease(version)
    return
  }

  if (!isGreater(version, currentVersion)) {
    fail(`version ${version} is not greater than the current version ${currentVersion}`)
  }

  const tag = `v${version}`
  if (tagCommit(tag)) {
    fail(`tag ${tag} already exists locally; choose a new version`)
  }
  if (remoteTagExists(tag)) {
    fail(`tag ${tag} already exists on origin; choose a new version`)
  }

  runGates()
  bumpAndCommit(version)
  tagAndPush(version)
}

try {
  main()
} catch (error) {
  if (error instanceof ReleaseError) {
    console.error(`release: ${error.message}`)
    process.exitCode = 1
  } else {
    throw error
  }
}
