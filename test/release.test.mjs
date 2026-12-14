import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const repositoryUrl = new URL('..', import.meta.url)

/**
 * @param {string} relativePath
 * @returns {string}
 */
function readRepositoryFile(relativePath) {
  return readFileSync(new URL(relativePath, repositoryUrl), 'utf8').replace(/\r\n?/g, '\n')
}

/**
 * @param {string} relativePath
 */
function repositoryFileExists(relativePath) {
  return existsSync(new URL(relativePath, repositoryUrl))
}

const RELEASE_FILES = [
  'user-scripts/release.sh',
  'user-scripts/release.bat',
  'user-scripts/release.mjs',
]

test('ships a POSIX and a Windows release entry point over one shared engine', () => {
  for (const file of RELEASE_FILES) {
    assert.ok(repositoryFileExists(file), `${file} is missing`)
    assert.ok(readRepositoryFile(file).trim().length > 0, `${file} is empty`)
  }

  const shell = readRepositoryFile('user-scripts/release.sh')
  const batch = readRepositoryFile('user-scripts/release.bat')
  assert.match(shell, /release\.mjs/, 'release.sh does not call the shared engine')
  assert.match(batch, /release\.mjs/, 'release.bat does not call the shared engine')

  const rawShell = readFileSync(new URL('user-scripts/release.sh', repositoryUrl), 'utf8')
  assert.doesNotMatch(rawShell, /\r/, 'release.sh does not use LF line endings')
  const rawBatch = readFileSync(new URL('user-scripts/release.bat', repositoryUrl), 'utf8')
  assert.ok(rawBatch.includes('\r\n'), 'release.bat does not use CRLF line endings')
  assert.doesNotMatch(rawBatch.replace(/\r\n/g, ''), /\n/, 'release.bat mixes CRLF and LF')
})

test('documents the release process and links the helper from the README', () => {
  const readme = readRepositoryFile('README.md')
  const guide = readRepositoryFile('docs/RELEASING.md')

  for (const name of ['release.sh', 'release.bat']) {
    assert.ok(guide.includes(name), `docs/RELEASING.md does not name ${name}`)
    assert.ok(readme.includes(name), `README.md does not name ${name}`)
  }
  assert.ok(readme.includes('docs/RELEASING.md'), 'README.md does not link docs/RELEASING.md')

  const required = [
    [guide, /clean/i, 'the guide does not require a clean tree'],
    [guide, /\bmain\b/, 'the guide does not name main'],
    [guide, /\bCI\b/, 'the guide does not require green CI'],
    [guide, /npm login/i, 'the guide does not explain npm login'],
    [guide, /2FA|two-factor/i, 'the guide does not mention two-factor authentication'],
    [guide, /pnpm/i, 'the guide does not mention the pnpm requirement'],
    [guide, /engines\.dsh/, 'the guide does not explain the engines.dsh coupling'],
    [guide, /deprecat/i, 'the guide has no deprecation path'],
    [guide, /unpublish/i, 'the guide does not discuss unpublish limits'],
    [guide, /npm view/, 'the guide does not verify the registry with npm view'],
    [guide, /GitHub Release/i, 'the guide does not create a GitHub Release'],
    [guide, /npm publish --access public/, 'the guide does not print the publish command'],
    [guide, /@lucasholik\/dsh-portal/, 'the guide does not name the scoped package'],
    [guide, /vX\.Y\.Z/, 'the guide does not name the tag form'],
    [readme, /\b0\.x\b/, 'README.md has no 0.x versioning policy'],
    [readme, /semver/i, 'README.md does not refer to semver'],
    [readme, /engines\.dsh/, 'README.md does not explain the engines.dsh coupling'],
    [readme, /vX\.Y\.Z/, 'README.md does not name the tag form'],
    [readme, /GitHub Release/i, 'README.md does not mention the GitHub Release'],
  ]
  for (const [document, pattern, message] of required) {
    assert.match(document, pattern, message)
  }
})

test('stops before publishing and has no publish invocation, credential or 2FA step', () => {
  const shell = readRepositoryFile('user-scripts/release.sh')
  const batch = readRepositoryFile('user-scripts/release.bat')
  const engine = readRepositoryFile('user-scripts/release.mjs')

  for (const [name, text] of [
    ['release.sh', shell],
    ['release.bat', batch],
  ]) {
    assert.doesNotMatch(text, /\bnpm\s+publish\b/, `${name} contains a publish invocation`)
  }

  assert.equal(
    (engine.match(/npm publish/g) ?? []).length,
    1,
    'the engine mentions npm publish outside the printed command',
  )
  assert.match(
    engine,
    /const PUBLISH_COMMAND = 'npm publish --access public'/,
    'the engine does not print the exact publish command',
  )
  assert.doesNotMatch(engine, /['"]publish['"]/, 'the engine passes publish as an argument')
  assert.doesNotMatch(
    engine,
    /--otp|_authToken|NPM_TOKEN|\.npmrc|npm whoami|process\.env/i,
    'the engine reads a credential or asks for a one-time code',
  )
  assert.doesNotMatch(
    shell + batch,
    /--otp|_authToken|NPM_TOKEN|\.npmrc|npm whoami/i,
    'an entry point reads a credential',
  )
})

test('agrees on the version between package.json and package-lock.json', () => {
  const manifest = JSON.parse(readRepositoryFile('package.json'))
  const lock = JSON.parse(readRepositoryFile('package-lock.json'))

  assert.match(manifest.version, /^\d+\.\d+\.\d+$/, 'package.json has no strict X.Y.Z version')
  assert.equal(lock.version, manifest.version, 'the lockfile top-level version disagrees')
  assert.equal(
    lock.packages?.['']?.version,
    manifest.version,
    'the lockfile root package version disagrees',
  )
})

const behaviouralSkip =
  process.platform === 'win32'
    ? 'release.bat is checked statically and delegates to the shared engine; the disposable-clone run uses release.sh on POSIX'
    : false

const proofSkip =
  behaviouralSkip ||
  (process.env.DSH_PORTAL_RELEASE_PROOF_CHILD === '1'
    ? 'the disposable-copy proof does not recurse into its own copy'
    : false)

/**
 * @param {string} command
 * @param {string[]} args
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} [env]
 */
function mustRun(command, args, cwd, env = process.env) {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8' })
  assert.equal(
    result.status,
    0,
    `${command} ${args.join(' ')} failed with ${result.status}: ${result.stderr}`,
  )
  return result
}

const FAKE_NPM = `#!/usr/bin/env node
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs')

const args = process.argv.slice(2)
appendFileSync(process.env.RELEASE_TEST_NPM_LOG, args.join(' ') + '\\n')

if (args[0] === 'publish') {
  process.stderr.write('fake npm: npm publish must not be invoked\\n')
  process.exit(97)
}

if (args[0] === 'version') {
  if (process.env.RELEASE_TEST_FAIL_BUMP === '1') {
    process.stderr.write('fake npm: version bump failed\\n')
    process.exit(98)
  }
  const version = args[1]
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
  manifest.version = version
  writeFileSync('package.json', JSON.stringify(manifest, null, 2) + '\\n')
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
  lock.version = version
  if (lock.packages !== undefined && lock.packages[''] !== undefined) {
    lock.packages[''].version = version
  }
  writeFileSync('package-lock.json', JSON.stringify(lock, null, 2) + '\\n')
  process.exit(0)
}

if (process.env.RELEASE_TEST_FAIL_POST_BUMP_GATE === '1') {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
  if (manifest.version !== process.env.RELEASE_TEST_INITIAL_VERSION) {
    process.stderr.write('fake npm: post-bump gate failed\\n')
    process.exit(99)
  }
}

process.exit(0)
`

/**
 * Build a disposable clone with a local bare origin and a fake npm.
 */
function createFixture() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-portal-release-'))
  const repository = join(root, 'repository')
  const origin = join(root, 'origin.git')
  const bin = join(root, 'bin')
  const npmLog = join(root, 'npm.log')

  mkdirSync(join(repository, 'user-scripts'), { recursive: true })
  mkdirSync(bin, { recursive: true })

  const manifest = {
    name: 'release-fixture',
    version: '0.1.0',
    private: true,
    scripts: {
      test: 'node -e "process.exit(0)"',
      lint: 'node -e "process.exit(0)"',
      'format:check': 'node -e "process.exit(0)"',
      typecheck: 'node -e "process.exit(0)"',
    },
  }
  const lock = {
    name: manifest.name,
    version: manifest.version,
    lockfileVersion: 3,
    requires: true,
    packages: { '': { name: manifest.name, version: manifest.version } },
  }

  writeFileSync(join(repository, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  writeFileSync(join(repository, 'package-lock.json'), `${JSON.stringify(lock, null, 2)}\n`)
  writeFileSync(join(repository, 'README.md'), '# Release fixture\n')
  for (const name of RELEASE_FILES.map((file) => file.split('/').pop())) {
    copyFileSync(
      new URL(`user-scripts/${name}`, repositoryUrl),
      join(repository, 'user-scripts', name),
    )
  }
  chmodSync(join(repository, 'user-scripts', 'release.sh'), 0o755)

  writeFileSync(join(bin, 'npm'), FAKE_NPM, { mode: 0o755 })
  chmodSync(join(bin, 'npm'), 0o755)

  mustRun('git', ['init'], repository)
  mustRun('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], repository)
  mustRun('git', ['config', 'user.name', 'Release Test'], repository)
  mustRun('git', ['config', 'user.email', 'release-test@example.com'], repository)
  mustRun('git', ['add', '.'], repository)
  mustRun('git', ['commit', '-m', 'Fixture'], repository)
  mustRun('git', ['init', '--bare', origin], root)
  mustRun('git', ['remote', 'add', 'origin', origin], repository)
  mustRun('git', ['push', '-u', 'origin', 'main'], repository)

  const env = {
    ...process.env,
    PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
    RELEASE_TEST_NPM_LOG: npmLog,
  }

  return { root, repository, origin, npmLog, env }
}

/**
 * @param {ReturnType<typeof createFixture>} fixture
 * @param {string} version
 */
function runRelease(fixture, version) {
  return spawnSync('sh', ['user-scripts/release.sh', version], {
    cwd: fixture.repository,
    env: fixture.env,
    encoding: 'utf8',
  })
}

/**
 * @param {ReturnType<typeof createFixture>} fixture
 * @returns {string[]}
 */
function npmCalls(fixture) {
  if (!existsSync(fixture.npmLog)) return []
  return readFileSync(fixture.npmLog, 'utf8').split('\n').filter(Boolean)
}

/**
 * @param {ReturnType<typeof createFixture>} fixture
 * @returns {string}
 */
function head(fixture) {
  return mustRun('git', ['rev-parse', 'HEAD'], fixture.repository).stdout.trim()
}

/**
 * @param {{ status: number | null, stdout: string, stderr: string }} result
 * @param {RegExp} pattern
 */
function assertRefused(result, pattern) {
  assert.ok(result.status !== 0, `the release should have been refused:\n${result.stdout}`)
  assert.match(`${result.stdout}${result.stderr}`, pattern)
}

test('cuts, refuses and reruns a release in a disposable clone', {
  skip: behaviouralSkip,
}, async (t) => {
  const fixture = createFixture()
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }))

  const versionIn = (file) =>
    JSON.parse(readFileSync(join(fixture.repository, file), 'utf8')).version

  await t.test('refuses a version that is not strict X.Y.Z', () => {
    for (const version of ['1.2', '1.2.3.4', 'v1.2', '01.2.3', '1.2.x', 'v', 'V1.2.3']) {
      const result = runRelease(fixture, version)
      assertRefused(result, /X\.Y\.Z/)
    }
    assert.equal(versionIn('package.json'), '0.1.0')
    assert.deepEqual(npmCalls(fixture), [], 'a malformed version reached npm')
  })

  await t.test('refuses a branch other than main', () => {
    mustRun('git', ['checkout', '-b', 'feature'], fixture.repository)
    const result = runRelease(fixture, '0.2.0')
    assertRefused(result, /main/)
    mustRun('git', ['checkout', 'main'], fixture.repository)
    assert.equal(versionIn('package.json'), '0.1.0')
    assert.deepEqual(npmCalls(fixture), [], 'a wrong branch reached npm')
  })

  await t.test('refuses a dirty working tree', () => {
    writeFileSync(join(fixture.repository, 'scratch.txt'), 'uncommitted\n')
    const result = runRelease(fixture, '0.2.0')
    assertRefused(result, /not clean/)
    rmSync(join(fixture.repository, 'scratch.txt'))
    assert.equal(versionIn('package.json'), '0.1.0')
    assert.deepEqual(npmCalls(fixture), [], 'a dirty tree reached npm')
  })

  await t.test('refuses a version that does not increase', () => {
    for (const version of ['0.1.0', '0.0.9']) {
      const result = runRelease(fixture, version)
      assertRefused(result, /not greater/)
    }
    assert.equal(versionIn('package.json'), '0.1.0')
    assert.deepEqual(npmCalls(fixture), [], 'a non-increasing version reached npm')
  })

  await t.test('refuses a tag that exists locally or on origin', () => {
    mustRun('git', ['tag', '-a', 'v0.2.0', '-m', 'taken'], fixture.repository)
    assertRefused(runRelease(fixture, '0.2.0'), /already exists locally/)

    mustRun('git', ['push', 'origin', 'refs/tags/v0.2.0'], fixture.repository)
    mustRun('git', ['tag', '-d', 'v0.2.0'], fixture.repository)
    assertRefused(runRelease(fixture, '0.2.0'), /already exists on origin/)
    mustRun('git', ['push', 'origin', ':refs/tags/v0.2.0'], fixture.repository)

    assert.equal(versionIn('package.json'), '0.1.0')
    assert.deepEqual(npmCalls(fixture), [], 'a taken tag reached npm')
  })

  await t.test('cuts the release and stops before publishing', () => {
    rmSync(fixture.npmLog, { force: true })
    const result = runRelease(fixture, 'v0.2.0')
    assert.equal(result.status, 0, `the release failed:\n${result.stdout}\n${result.stderr}`)

    let previous = -1
    for (const marker of [
      'npm test',
      'npm run lint',
      'npm run format:check',
      'npm run typecheck',
      'git diff --check',
    ]) {
      const index = result.stdout.indexOf(marker)
      assert.ok(index > previous, `the gates did not run in order at ${marker}`)
      previous = index
    }
    assert.ok(
      result.stdout.includes('npm publish --access public'),
      'the exact publish command was not printed',
    )
    assert.match(result.stdout, /manual step/, 'the owner reminder was not printed')

    assert.deepEqual(
      npmCalls(fixture),
      [
        'test',
        'run lint',
        'run format:check',
        'run typecheck',
        'version 0.2.0 --no-git-tag-version',
        'test',
        'run lint',
        'run format:check',
        'run typecheck',
      ],
      'the helper did not run the gates again after the version bump',
    )
    assert.ok(
      npmCalls(fixture).every((call) => !call.startsWith('publish')),
      'the helper invoked npm publish',
    )

    assert.equal(versionIn('package.json'), '0.2.0')
    assert.equal(versionIn('package-lock.json'), '0.2.0')
    const lock = JSON.parse(readFileSync(join(fixture.repository, 'package-lock.json'), 'utf8'))
    assert.equal(lock.packages[''].version, '0.2.0')

    const releaseHead = head(fixture)
    assert.equal(
      mustRun('git', ['log', '-1', '--format=%s'], fixture.repository).stdout.trim(),
      'Release 0.2.0',
    )
    assert.equal(
      Number(mustRun('git', ['rev-list', '--count', 'HEAD'], fixture.repository).stdout.trim()),
      2,
      'the release did not create exactly one commit',
    )
    assert.equal(
      mustRun('git', ['cat-file', '-t', 'v0.2.0'], fixture.repository).stdout.trim(),
      'tag',
      'the release tag is not annotated',
    )
    assert.equal(
      mustRun('git', ['rev-parse', 'v0.2.0^{commit}'], fixture.repository).stdout.trim(),
      releaseHead,
    )

    const remoteHead = mustRun(
      'git',
      ['ls-remote', 'origin', 'refs/heads/main'],
      fixture.repository,
    )
      .stdout.trim()
      .split(/\s+/)[0]
    assert.equal(remoteHead, releaseHead, 'the branch was not pushed')
    assert.ok(
      mustRun('git', ['ls-remote', 'origin', 'refs/tags/v0.2.0'], fixture.repository).stdout.trim(),
      'the tag was not pushed',
    )
  })

  await t.test('reruns a completed release without a second commit or tag', () => {
    const releaseHead = head(fixture)
    const tagCommit = mustRun(
      'git',
      ['rev-parse', 'v0.2.0^{commit}'],
      fixture.repository,
    ).stdout.trim()
    const count = mustRun('git', ['rev-list', '--count', 'HEAD'], fixture.repository).stdout.trim()
    const calls = npmCalls(fixture).length

    const result = runRelease(fixture, '0.2.0')
    assert.equal(result.status, 0, `the rerun failed:\n${result.stdout}\n${result.stderr}`)
    assert.match(result.stdout, /already cut/)
    assert.equal(head(fixture), releaseHead, 'the rerun created a commit')
    assert.equal(
      mustRun('git', ['rev-parse', 'v0.2.0^{commit}'], fixture.repository).stdout.trim(),
      tagCommit,
      'the rerun moved the tag',
    )
    assert.equal(
      mustRun('git', ['rev-list', '--count', 'HEAD'], fixture.repository).stdout.trim(),
      count,
    )
    assert.equal(npmCalls(fixture).length, calls, 'the rerun ran the gates again')
  })

  await t.test('recovers an interrupted release without rewriting history', () => {
    const releaseHead = head(fixture)
    const count = mustRun('git', ['rev-list', '--count', 'HEAD'], fixture.repository).stdout.trim()
    mustRun('git', ['tag', '-d', 'v0.2.0'], fixture.repository)
    mustRun('git', ['push', 'origin', ':refs/tags/v0.2.0'], fixture.repository)

    const result = runRelease(fixture, '0.2.0')
    assert.equal(result.status, 0, `the recovery failed:\n${result.stdout}\n${result.stderr}`)
    assert.match(result.stdout, /Creating the missing v0\.2\.0 tag/)
    assert.equal(head(fixture), releaseHead, 'the recovery created a commit')
    assert.equal(
      mustRun('git', ['rev-list', '--count', 'HEAD'], fixture.repository).stdout.trim(),
      count,
    )
    assert.equal(
      mustRun('git', ['rev-parse', 'v0.2.0^{commit}'], fixture.repository).stdout.trim(),
      releaseHead,
    )
    assert.ok(
      mustRun('git', ['ls-remote', 'origin', 'refs/tags/v0.2.0'], fixture.repository).stdout.trim(),
      'the recovered tag was not pushed',
    )
  })

  await t.test('reports a completed release after later commits without pushing them', () => {
    const releaseHead = mustRun(
      'git',
      ['rev-parse', 'v0.2.0^{commit}'],
      fixture.repository,
    ).stdout.trim()
    mustRun('git', ['commit', '--allow-empty', '-m', 'After release'], fixture.repository)
    const laterHead = head(fixture)

    const result = runRelease(fixture, '0.2.0')
    assert.equal(result.status, 0, `the report failed:\n${result.stdout}\n${result.stderr}`)
    assert.match(result.stdout, /already cut/)
    assert.equal(head(fixture), laterHead, 'the rerun created or moved a commit')
    assert.equal(
      mustRun('git', ['ls-remote', 'origin', 'refs/heads/main'], fixture.repository)
        .stdout.trim()
        .split(/\s+/)[0],
      releaseHead,
      'the rerun pushed commits made after the release',
    )
  })
})

/**
 * @param {ReturnType<typeof createFixture>} fixture
 * @param {string} file
 * @returns {string}
 */
function versionInFile(fixture, file) {
  return JSON.parse(readFileSync(join(fixture.repository, file), 'utf8')).version
}

test('leaves no release commit when the version bump fails', { skip: behaviouralSkip }, (t) => {
  const fixture = createFixture()
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }))
  fixture.env.RELEASE_TEST_FAIL_BUMP = '1'
  const before = head(fixture)

  const result = runRelease(fixture, '0.2.0')
  assertRefused(result, /npm version 0\.2\.0 failed/)
  assert.equal(head(fixture), before, 'a bump failure created a release commit')
  assert.equal(versionInFile(fixture, 'package.json'), '0.1.0')
  assert.equal(versionInFile(fixture, 'package-lock.json'), '0.1.0')
  assert.equal(
    mustRun('git', ['status', '--porcelain'], fixture.repository).stdout.trim(),
    '',
    'a bump failure left changes behind',
  )
  assert.equal(
    mustRun('git', ['tag', '--list', 'v0.2.0'], fixture.repository).stdout.trim(),
    '',
    'a bump failure created the release tag',
  )
  assert.deepEqual(
    npmCalls(fixture),
    ['test', 'run lint', 'run format:check', 'run typecheck', 'version 0.2.0 --no-git-tag-version'],
    'the bump failure did not stop before the post-bump gates',
  )
})

test('leaves no release commit when a gate fails after the version bump', {
  skip: behaviouralSkip,
}, (t) => {
  const fixture = createFixture()
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }))
  fixture.env.RELEASE_TEST_FAIL_POST_BUMP_GATE = '1'
  fixture.env.RELEASE_TEST_INITIAL_VERSION = '0.1.0'
  const before = head(fixture)

  const result = runRelease(fixture, '0.2.0')
  assertRefused(result, /gate failed/)
  assert.equal(head(fixture), before, 'a post-bump gate failure created a release commit')
  assert.equal(versionInFile(fixture, 'package.json'), '0.1.0')
  assert.equal(versionInFile(fixture, 'package-lock.json'), '0.1.0')
  assert.equal(
    mustRun('git', ['status', '--porcelain'], fixture.repository).stdout.trim(),
    '',
    'a post-bump gate failure left the bumped files behind',
  )
  assert.equal(
    mustRun('git', ['tag', '--list', 'v0.2.0'], fixture.repository).stdout.trim(),
    '',
    'a post-bump gate failure created the release tag',
  )
  assert.deepEqual(
    npmCalls(fixture),
    [
      'test',
      'run lint',
      'run format:check',
      'run typecheck',
      'version 0.2.0 --no-git-tag-version',
      'test',
    ],
    'the post-bump gate did not run after the version bump',
  )
})

test('a disposable release commit with a bumped version passes the post-bump checks', {
  skip: proofSkip,
}, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-portal-release-proof-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const copy = join(root, 'repository')
  cpSync(fileURLToPath(repositoryUrl), copy, {
    recursive: true,
    filter: (source) => !['.git', 'node_modules'].includes(basename(source)),
  })

  const version = '0.3.0'
  const manifestPath = join(copy, 'package.json')
  const lockPath = join(copy, 'package-lock.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  manifest.version = version
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
  lock.version = version
  if (lock.packages?.[''] !== undefined) lock.packages[''].version = version
  writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`)

  mustRun('git', ['init'], copy)
  writeFileSync(join(copy, '.git', 'info', 'exclude'), 'node_modules\n')
  mustRun('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], copy)
  mustRun('git', ['config', 'user.name', 'Release Proof'], copy)
  mustRun('git', ['config', 'user.email', 'release-proof@example.com'], copy)
  mustRun('git', ['add', '.'], copy)
  mustRun('git', ['commit', '-m', `Release ${version}`], copy)

  const nodeModules = fileURLToPath(new URL('../node_modules', import.meta.url))
  assert.ok(
    existsSync(nodeModules),
    'the release proof needs the installed dev dependency; run npm install first',
  )
  symlinkSync(nodeModules, join(copy, 'node_modules'), 'dir')

  const childEnv = { ...process.env, DSH_PORTAL_RELEASE_PROOF_CHILD: '1' }
  delete childEnv.NODE_TEST_CONTEXT
  mustRun(process.execPath, ['--test', 'test/package.test.mjs'], copy, childEnv)
  mustRun('npm', ['test'], copy, childEnv)
  mustRun('npm', ['run', 'lint'], copy, childEnv)
  mustRun('npm', ['run', 'format:check'], copy, childEnv)
  mustRun('npm', ['run', 'typecheck'], copy, childEnv)
  mustRun('git', ['diff', '--check'], copy, childEnv)
  assert.equal(
    mustRun('git', ['status', '--porcelain'], copy, childEnv).stdout.trim(),
    '',
    'the post-bump checks changed the release commit',
  )
})
