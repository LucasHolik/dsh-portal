import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'

const workflowUrl = new URL('../.github/workflows/ci.yml', import.meta.url)
const source = readFileSync(workflowUrl, 'utf8').replace(/\r\n?/g, '\n')
const lines = source.split('\n')

const attributesUrl = new URL('../.gitattributes', import.meta.url)

const workflowDirectory = new URL('../.github/workflows/', import.meta.url)
const COMPAT_WORKFLOW = 'compat.yml'
const E2E_WORKFLOW = 'e2e.yml'
const HELPER_PATH = 'user-scripts/host-smoke.mjs'

/** @type {Map<string, string[]>} */
const workflowCache = new Map()

const TEST_COMBINATIONS = [
  { os: 'ubuntu-latest', node: '24' },
  { os: 'ubuntu-latest', node: '26' },
  { os: 'windows-latest', node: '26' },
  { os: 'macos-latest', node: '26' },
]

/**
 * Return the name and inline value of every mapping entry at exactly `indent`
 * inside `block`, ignoring blank lines and comments. The workflow is read as
 * text because adding a YAML parser would mean a new dependency (section 2).
 *
 * @param {string[]} block
 * @param {number} indent
 * @returns {{ key: string, value: string }[]}
 */
function entriesAt(block, indent) {
  const pattern = new RegExp(`^ {${indent}}([A-Za-z0-9_-]+):(.*)$`)
  const entries = []
  for (const line of block) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    const match = pattern.exec(line)
    if (match) entries.push({ key: match[1], value: match[2].trim() })
  }
  return entries
}

/**
 * Return the lines nested under the mapping that starts at `start`, stopping
 * at the next line indented no deeper than `indent`.
 *
 * @param {string[]} block
 * @param {number} start
 * @param {number} indent
 * @returns {string[]}
 */
function nestedLines(block, start, indent) {
  const nested = []
  for (let index = start + 1; index < block.length; index++) {
    const line = block[index]
    if (!line.trim() || line.trimStart().startsWith('#')) {
      nested.push(line)
      continue
    }
    if (line.length - line.trimStart().length <= indent) break
    nested.push(line)
  }
  return nested
}

/**
 * Return the lines nested under the top-level `key:` mapping.
 *
 * @param {string} key
 * @param {string[]} [sourceLines]
 * @returns {string[]}
 */
function topLevelBlock(key, sourceLines = lines) {
  const pattern = new RegExp(`^${key}:(?:\\s.*)?$`)
  const start = sourceLines.findIndex((line) => pattern.test(line))
  assert.notEqual(start, -1, `the workflow has no top-level ${key}`)
  return nestedLines(sourceLines, start, 0)
}

/**
 * Return the lines nested under `key:` at exactly `indent` inside `block`.
 *
 * @param {string[]} block
 * @param {string} key
 * @param {number} indent
 * @returns {string[]}
 */
function subsection(block, key, indent) {
  const pattern = new RegExp(`^ {${indent}}${key}:(?:\\s.*)?$`)
  const start = block.findIndex((line) => pattern.test(line))
  assert.notEqual(start, -1, `the workflow has no ${key} under the expected block`)
  return nestedLines(block, start, indent)
}

/**
 * @param {{ key: string, value: string }[]} entries
 * @param {string} key
 * @returns {string | undefined}
 */
function valueFor(entries, key) {
  return entries.find((entry) => entry.key === key)?.value
}

/**
 * @param {string[]} [sourceLines]
 * @returns {string[]}
 */
function jobNames(sourceLines = lines) {
  return entriesAt(topLevelBlock('jobs', sourceLines), 2).map((entry) => entry.key)
}

/**
 * @param {string} name
 * @param {string[]} [sourceLines]
 * @returns {string[]}
 */
function jobBlock(name, sourceLines = lines) {
  return subsection(topLevelBlock('jobs', sourceLines), name, 2)
}

/**
 * Split a job's `steps:` list into one array of trimmed lines per step.
 *
 * @param {string[]} block
 * @returns {string[][]}
 */
function jobSteps(block) {
  const steps = []
  let current = null
  for (const line of subsection(block, 'steps', 4)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    if (/^ {6}- /.test(line)) {
      current = [line.slice(8).trim()]
      steps.push(current)
      continue
    }
    if (current) current.push(line.trim())
  }
  return steps
}

/**
 * Return the values of the `property` key in each step, in step order.
 *
 * @param {string[][]} steps
 * @param {string} property
 * @returns {string[]}
 */
function stepValues(steps, property) {
  return steps.flatMap((step) =>
    step
      .filter((line) => line.startsWith(`${property}:`))
      .map((line) => line.slice(property.length + 1).trim()),
  )
}

/**
 * Return the key of every `key: value` line in one step. The lines are already
 * trimmed and indentation-free, so a nested `with:` input would be reported
 * too; none exist in the current workflow.
 *
 * @param {string[]} step
 * @returns {string[]}
 */
function stepKeys(step) {
  return step.flatMap((line) => {
    const match = /^([A-Za-z0-9_-]+):/.exec(line)
    return match ? [match[1]] : []
  })
}

/**
 * @param {string[][]} steps
 * @returns {string[]}
 */
function setupNodeStep(steps) {
  const step = steps.find((candidate) =>
    candidate.some((line) => line.startsWith('uses: actions/setup-node@')),
  )
  assert.ok(step, 'the job does not set up Node')
  return step
}

/**
 * Read the `strategy.matrix.include` list as operating system and Node pairs.
 *
 * @param {string[]} block
 * @returns {{ os: string, node: string | undefined }[]}
 */
function testCombinations(block) {
  const matrix = subsection(subsection(block, 'strategy', 4), 'matrix', 6)
  const combinations = []
  let current = null
  for (const line of matrix) {
    const os = /^\s+- os:\s*(\S+)\s*$/.exec(line)
    if (os) {
      current = { os: os[1], node: undefined }
      combinations.push(current)
      continue
    }
    const node = /^\s+node:\s*['"]?(\d+)['"]?\s*$/.exec(line)
    if (node) {
      assert.ok(current, 'the matrix declares a Node version before any operating system')
      current.node = node[1]
    }
  }
  return combinations
}

/**
 * @param {{ os: string, node: string | undefined }[]} combinations
 * @returns {{ os: string, node: string | undefined }[]}
 */
function sortedCombinations(combinations) {
  return [...combinations].sort(
    (left, right) => left.os.localeCompare(right.os) || left.node.localeCompare(right.node),
  )
}

test('triggers on push and pull request with no filters', () => {
  const onBlock = topLevelBlock('on')
  assert.deepEqual(
    entriesAt(onBlock, 2)
      .map((entry) => entry.key)
      .sort(),
    ['pull_request', 'push'],
  )
  assert.deepEqual(
    entriesAt(onBlock, 2).map((entry) => entry.value),
    ['', ''],
    'the triggers carry branch or path filters',
  )
  assert.equal(
    onBlock.filter((line) => line.trim() && !line.trimStart().startsWith('#')).length,
    2,
    'the trigger block has more than the two triggers',
  )
  assert.doesNotMatch(source, /pull_request_target/)
})

test('grants read-only access to the repository contents', () => {
  assert.deepEqual(entriesAt(topLevelBlock('permissions'), 2), [{ key: 'contents', value: 'read' }])
  assert.equal((source.match(/^\s*permissions:/gm) ?? []).length, 1, 'a job overrides permissions')
  assert.doesNotMatch(source, /\bwrite\b/, 'the workflow requests a write permission')
})

test('references no secret', () => {
  assert.doesNotMatch(source, /\bsecrets\b/i, 'the workflow references secrets')
  assert.doesNotMatch(source, /\$\{\{\s*secret/i, 'the workflow interpolates a secret')
})

test('cancels superseded runs in a concurrency group', () => {
  const concurrency = entriesAt(topLevelBlock('concurrency'), 2)
  assert.deepEqual(concurrency.map((entry) => entry.key).sort(), ['cancel-in-progress', 'group'])
  const group = valueFor(concurrency, 'group')
  assert.ok(group && group.length > 0, 'the concurrency group is empty')
  assert.match(group, /github\.ref/, 'the concurrency group does not distinguish refs')
  assert.equal(valueFor(concurrency, 'cancel-in-progress'), 'true')
})

test('runs the four platform combinations and times out every job', () => {
  assert.deepEqual(jobNames().sort(), ['quality', 'test'])

  for (const name of jobNames()) {
    const timeout = valueFor(entriesAt(jobBlock(name), 4), 'timeout-minutes')
    assert.match(timeout ?? '', /^\d+$/, `job ${name} has no integer timeout-minutes`)
    assert.ok(
      Number(timeout) > 0 && Number(timeout) <= 60,
      `job ${name} has an implausible timeout`,
    )
  }

  const testJob = jobBlock('test')
  assert.match(valueFor(entriesAt(testJob, 4), 'runs-on') ?? '', /^\$\{\{ matrix\.os \}\}$/)
  assert.deepEqual(
    sortedCombinations(testCombinations(testJob)),
    sortedCombinations(TEST_COMBINATIONS),
    'the test matrix does not cover the four platform combinations',
  )

  const steps = jobSteps(testJob)
  assert.deepEqual(stepValues(steps, 'run'), ['npm ci', 'npm test'])
  const setup = setupNodeStep(steps)
  assert.match(
    setup.join('\n'),
    /node-version: \$\{\{ matrix\.node \}\}/,
    'the test job does not use the matrix Node version',
  )
  assert.ok(setup.includes('cache: npm'), 'the test job does not cache npm')
})

test('runs the lint, format and typecheck gates on Ubuntu', () => {
  const quality = jobBlock('quality')
  assert.equal(valueFor(entriesAt(quality, 4), 'runs-on'), 'ubuntu-latest')

  const steps = jobSteps(quality)
  assert.deepEqual(stepValues(steps, 'run'), [
    'npm ci',
    'npm run lint',
    'npm run format:check',
    'npm run typecheck',
  ])

  const setup = setupNodeStep(steps)
  assert.ok(setup.includes("node-version: '26'"), 'the quality job does not use Node 26')
  assert.ok(setup.includes('cache: npm'), 'the quality job does not cache npm')
})

test('uses only checkout and setup-node, each pinned to a major version', () => {
  for (const name of jobNames()) {
    const actions = stepValues(jobSteps(jobBlock(name)), 'uses')
    assert.equal(actions.length, 2, `job ${name} does not use exactly two actions`)
    assert.match(actions[0], /^actions\/checkout@v\d+$/, `job ${name} does not use checkout`)
    assert.match(actions[1], /^actions\/setup-node@v\d+$/, `job ${name} does not use setup-node`)
  }
})

test('installs no runtime dependency and runs no DSH, browser or tailnet step', () => {
  assert.doesNotMatch(source, /\btailscale\b/i, 'the workflow runs a tailnet step')
  assert.doesNotMatch(source, /\b(?:playwright|puppeteer|chromium|webdriver)\b/i)
  assert.doesNotMatch(source, /\bnpx\b/, 'the workflow runs npx')
  assert.doesNotMatch(source, /\bnpm (?:install|i|add)\b/, 'the workflow installs with npm install')
  assert.doesNotMatch(source, /\bdsh\b/i, 'the workflow references DSH')
})

test('keeps every job and step from softening or redirecting a gate', () => {
  const forbidden = ['continue-on-error', 'if', 'working-directory']

  for (const name of jobNames()) {
    const block = jobBlock(name)
    const jobKeys = entriesAt(block, 4).map((entry) => entry.key)
    const steps = jobSteps(block)

    for (const key of forbidden) {
      assert.ok(!jobKeys.includes(key), `job ${name} sets ${key}`)
      for (const step of steps) {
        assert.ok(!stepKeys(step).includes(key), `a step in job ${name} sets ${key}`)
      }
    }
  }
})

test('pins LF for the repository and CRLF for the batch scripts', () => {
  assert.ok(existsSync(attributesUrl), '.gitattributes is missing')

  const rules = readFileSync(attributesUrl, 'utf8')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))

  const lfRule = rules.indexOf('* text=auto eol=lf')
  const batchRule = rules.indexOf('*.bat text eol=crlf')
  assert.notEqual(lfRule, -1, 'the repository is not pinned to LF')
  assert.notEqual(batchRule, -1, 'the batch scripts are not pinned to CRLF')
  assert.ok(batchRule > lfRule, 'the batch override must follow the catch-all rule')
})

/**
 * Read one workflow as normalised lines, failing with a clear message when the
 * file is missing. The text is parsed by hand because adding a YAML parser
 * would mean a new dependency (section 2).
 *
 * @param {string} name
 * @returns {string[]}
 */
function workflowLines(name) {
  if (!workflowCache.has(name)) {
    const url = new URL(name, workflowDirectory)
    assert.ok(existsSync(url), `the ${name} workflow is missing`)
    workflowCache.set(name, readFileSync(url, 'utf8').replace(/\r\n?/g, '\n').split('\n'))
  }
  return workflowCache.get(name)
}

/**
 * @param {string} name
 * @returns {string}
 */
function workflowText(name) {
  return workflowLines(name).join('\n')
}

/**
 * @param {string} name
 * @param {string} job
 * @returns {string[][]}
 */
function workflowSteps(name, job) {
  return jobSteps(jobBlock(job, workflowLines(name)))
}

/**
 * @param {string[][]} steps
 * @returns {string}
 */
function stepText(steps) {
  return steps.map((step) => step.join('\n')).join('\n')
}

test('defines the compatibility workflow on push and pull request', () => {
  const compat = workflowLines(COMPAT_WORKFLOW)
  const onBlock = topLevelBlock('on', compat)

  assert.deepEqual(
    entriesAt(onBlock, 2)
      .map((entry) => entry.key)
      .sort(),
    ['pull_request', 'push'],
  )
  assert.deepEqual(
    entriesAt(onBlock, 2).map((entry) => entry.value),
    ['', ''],
    'the compatibility triggers carry branch or path filters',
  )
  assert.equal(
    onBlock.filter((line) => line.trim() && !line.trimStart().startsWith('#')).length,
    2,
    'the compatibility trigger block has more than the two triggers',
  )
  assert.doesNotMatch(workflowText(COMPAT_WORKFLOW), /pull_request_target/)
})

test('runs the end-to-end workflow only on dispatch and a weekly schedule', () => {
  const e2e = workflowLines(E2E_WORKFLOW)
  const onBlock = topLevelBlock('on', e2e)

  assert.deepEqual(
    entriesAt(onBlock, 2)
      .map((entry) => entry.key)
      .sort(),
    ['schedule', 'workflow_dispatch'],
  )
  assert.deepEqual(
    entriesAt(onBlock, 2).map((entry) => entry.value),
    ['', ''],
    'a trigger carries a branch or path filter',
  )

  const schedule = subsection(onBlock, 'schedule', 2)
  const crons = schedule
    .map((line) => /^\s*- cron:\s*(?:'([^']+)'|([0-9*/, -]+))\s*$/.exec(line))
    .filter((match) => match !== null)
    .map((match) => match[1] ?? match[2].trim())
  assert.deepEqual(crons, ['0 6 * * 1'], 'the schedule is not one weekly cron entry')

  const text = workflowText(E2E_WORKFLOW)
  assert.doesNotMatch(text, /^\s*(?:push|pull_request)\s*:/m, 'the e2e workflow runs on a push')
  assert.doesNotMatch(text, /pull_request_target/)
})

test('keeps both matrix workflows read-only and free of secrets', () => {
  for (const name of [COMPAT_WORKFLOW, E2E_WORKFLOW]) {
    const source = workflowText(name)
    const sourceLines = workflowLines(name)

    assert.deepEqual(
      entriesAt(topLevelBlock('permissions', sourceLines), 2),
      [{ key: 'contents', value: 'read' }],
      `${name} does not grant read-only contents`,
    )
    assert.equal(
      (source.match(/^\s*permissions:/gm) ?? []).length,
      1,
      `${name} overrides permissions in a job`,
    )
    assert.doesNotMatch(source, /\bwrite\b/, `${name} requests a write permission`)
    assert.doesNotMatch(source, /\bsecrets\b/i, `${name} references secrets`)
    assert.doesNotMatch(source, /\$\{\{\s*secret/i, `${name} interpolates a secret`)
  }
})

test('cancels superseded matrix runs and times out every matrix job', () => {
  for (const name of [COMPAT_WORKFLOW, E2E_WORKFLOW]) {
    const sourceLines = workflowLines(name)
    const concurrency = entriesAt(topLevelBlock('concurrency', sourceLines), 2)
    assert.deepEqual(concurrency.map((entry) => entry.key).sort(), ['cancel-in-progress', 'group'])
    const group = valueFor(concurrency, 'group')
    assert.ok(group && group.length > 0, `${name} has an empty concurrency group`)
    assert.match(group, /github\.ref/, `${name} does not distinguish refs`)
    assert.equal(valueFor(concurrency, 'cancel-in-progress'), 'true')

    for (const job of jobNames(sourceLines)) {
      const timeout = valueFor(entriesAt(jobBlock(job, sourceLines), 4), 'timeout-minutes')
      assert.match(timeout ?? '', /^\d+$/, `${name} job ${job} has no integer timeout-minutes`)
      assert.ok(
        Number(timeout) > 0 && Number(timeout) <= 60,
        `${name} job ${job} has an implausible timeout`,
      )
    }
  }
})

test('selects the floor and supported DSH for the blocking jobs and probes above the range', () => {
  const sourceLines = workflowLines(COMPAT_WORKFLOW)
  assert.deepEqual(jobNames(sourceLines).sort(), ['floor', 'probe', 'supported'])

  const helper = HELPER_PATH.replace(/\./g, '\\.')
  const floor = stepText(workflowSteps(COMPAT_WORKFLOW, 'floor'))
  assert.match(
    floor,
    new RegExp(`${helper} --mode floor`),
    'the blocking floor job does not select the declared floor',
  )
  assert.doesNotMatch(
    floor,
    /--mode (?:latest|supported|probe)/,
    'the floor job selects a version other than the declared floor',
  )

  const supported = stepText(workflowSteps(COMPAT_WORKFLOW, 'supported'))
  assert.match(
    supported,
    new RegExp(`${helper} --mode supported`),
    'the blocking job does not select the supported version',
  )
  assert.doesNotMatch(
    supported,
    /--mode (?:latest|floor|probe)/,
    'the blocking supported job selects a version other than the supported release',
  )

  const probe = stepText(workflowSteps(COMPAT_WORKFLOW, 'probe'))
  assert.match(
    probe,
    new RegExp(`${helper} --mode probe`),
    'the probe does not select the newest out-of-range release',
  )
  assert.doesNotMatch(
    probe,
    /--mode (?:latest|floor|supported)/,
    'the probe selects a supported or older selector instead of the out-of-range release',
  )

  const e2e = stepText(workflowSteps(E2E_WORKFLOW, 'host'))
  assert.match(
    e2e,
    new RegExp(`${helper} --mode supported`),
    'the end-to-end workflow does not install the newest supported release',
  )
  assert.doesNotMatch(
    e2e,
    /--mode latest/,
    'the end-to-end workflow selects the newest published 0.2.x instead of the supported release',
  )
})

test('marks exactly the probe job as non-blocking', () => {
  const compat = workflowLines(COMPAT_WORKFLOW)
  for (const job of jobNames(compat)) {
    const value = valueFor(entriesAt(jobBlock(job, compat), 4), 'continue-on-error')
    if (job === 'probe') {
      assert.equal(value, 'true', 'the probe job does not tolerate the known 0.2.x break')
    } else {
      assert.equal(value, undefined, `job ${job} loosens a blocking gate`)
    }
  }

  for (const name of [COMPAT_WORKFLOW, E2E_WORKFLOW]) {
    for (const job of jobNames(workflowLines(name))) {
      for (const step of workflowSteps(name, job)) {
        assert.ok(
          !stepKeys(step).includes('continue-on-error'),
          `${name} job ${job} loosens a step`,
        )
      }
    }
  }
})

test('records the probe version, outcome and token-free failure reason', () => {
  const steps = workflowSteps(COMPAT_WORKFLOW, 'probe')
  const summary = steps.find((step) => step.join('\n').includes('GITHUB_STEP_SUMMARY'))
  assert.ok(summary, 'the probe records nothing in the job summary')
  const text = summary.join('\n')

  assert.ok(
    summary.some((line) => line === 'if: always()'),
    'the probe summary must still run when the smoke fails',
  )
  assert.match(text, /\$\{\{ steps\.smoke\.outcome \}\}/, 'the probe does not record its outcome')
  assert.match(text, /failure reason/i, 'the probe does not record a failure reason')
  assert.match(
    text,
    /incompatible DeepSeek Harness|dsh-portal smoke failed:/,
    'the probe does not extract the named contract error',
  )
  assert.match(text, /DSH_VERSION/, 'the probe does not record the tested version')
  assert.match(
    text,
    /if \[ "\$\{DSH_VERSION:-\}" = "none" \]/,
    'the probe summary does not distinguish the no-out-of-range-release case',
  )
  assert.match(
    text,
    /no out-of-range DSH release exists/i,
    'the probe summary does not record that no out-of-range release exists',
  )
  assert.doesNotMatch(text, /\btoken\b/i, 'the probe summary mentions the launch token')
})

test('skips the probe install and Host smoke when no out-of-range release exists', () => {
  const steps = workflowSteps(COMPAT_WORKFLOW, 'probe')

  const resolve = steps.find((step) => step.join('\n').includes(`${HELPER_PATH} --mode probe`))
  assert.ok(resolve, 'the probe job does not resolve the out-of-range version')
  assert.ok(
    !stepKeys(resolve).includes('if'),
    'the probe version resolution must run unconditionally',
  )

  for (const marker of ['npm install --prefix', `${HELPER_PATH} --mode smoke`]) {
    const step = steps.find((candidate) => candidate.join('\n').includes(marker))
    assert.ok(step, `the probe job has no step for ${marker}`)
    assert.ok(
      step.includes("if: env.DSH_VERSION != 'none'"),
      `the probe step for ${marker} is not skipped when no out-of-range release exists`,
    )
  }
})

test('installs a pinned pnpm before the smoke helper in every Compatibility job', () => {
  const compat = workflowLines(COMPAT_WORKFLOW)
  assert.deepEqual(jobNames(compat).sort(), ['floor', 'probe', 'supported'])

  const versions = new Set()
  for (const job of jobNames(compat)) {
    const steps = workflowSteps(COMPAT_WORKFLOW, job)
    const helperStep = steps.find((step) => step.join('\n').includes(`${HELPER_PATH} --mode smoke`))
    assert.ok(helperStep, `the ${job} job does not run the smoke helper`)
    const helperIndex = steps.indexOf(helperStep)

    const pnpmIndex = steps.findIndex((step) =>
      stepValues([step], 'run').some((command) => command.startsWith('npm install --global pnpm@')),
    )
    assert.notEqual(pnpmIndex, -1, `the ${job} job does not install pnpm`)
    assert.ok(pnpmIndex < helperIndex, `the ${job} job installs pnpm after the smoke helper`)

    const pnpmStep = steps[pnpmIndex]
    assert.deepEqual(
      stepValues([pnpmStep], 'uses'),
      [],
      `the ${job} job installs pnpm with an action`,
    )
    assert.ok(
      !stepKeys(pnpmStep).includes('if'),
      `the ${job} job makes the pnpm install conditional`,
    )
    const command = stepValues([pnpmStep], 'run').find((candidate) =>
      candidate.startsWith('npm install --global pnpm@'),
    )
    const pinned = /^npm install --global pnpm@(\d+\.\d+\.\d+) --no-audit --no-fund$/.exec(
      command ?? '',
    )
    assert.ok(pinned, `the ${job} job does not pin an exact pnpm version`)
    versions.add(pinned[1])
  }
  assert.equal(versions.size, 1, 'the Compatibility jobs install different pnpm versions')

  // The added plain run step keeps the action restrictions, blocking split,
  // probe no-release gating and token-free workflow intact.
  for (const job of jobNames(compat)) {
    const steps = workflowSteps(COMPAT_WORKFLOW, job)
    const actions = stepValues(steps, 'uses')
    assert.deepEqual(
      actions.map((action) => action.replace(/@v\d+$/, '')),
      ['actions/checkout', 'actions/setup-node'],
      `the ${job} job uses an action beyond checkout and setup-node`,
    )
    assert.match(actions[0], /^actions\/checkout@v\d+$/)
    assert.match(actions[1], /^actions\/setup-node@v\d+$/)
    assert.equal(
      valueFor(entriesAt(jobBlock(job, compat), 4), 'continue-on-error'),
      job === 'probe' ? 'true' : undefined,
      `the ${job} job changes its blocking status`,
    )
  }

  const probeHelper = workflowSteps(COMPAT_WORKFLOW, 'probe').find((step) =>
    step.join('\n').includes(`${HELPER_PATH} --mode smoke`),
  )
  assert.ok(probeHelper, 'the probe does not run the smoke helper')
  assert.ok(
    probeHelper.includes("if: env.DSH_VERSION != 'none'"),
    'the probe smoke is no longer gated on an out-of-range release',
  )

  const source = workflowText(COMPAT_WORKFLOW)
  assert.doesNotMatch(source, /\bsecrets\b/i, 'the compatibility workflow references secrets')
  assert.doesNotMatch(source, /DSH_PORTAL_E2E_TOKEN|DSH_PORTAL_E2E_ORIGIN/)
  for (const line of source.split('\n')) {
    if (!/GITHUB_STEP_SUMMARY|echo\b/.test(line)) continue
    assert.doesNotMatch(
      line,
      /\btoken\b/i,
      'a compatibility summary or echo line mentions the token',
    )
  }
})

test('boots a disposable Host with the permitted actions in every job', () => {
  for (const [name, expectedJobs] of [
    [COMPAT_WORKFLOW, ['floor', 'supported', 'probe']],
    [E2E_WORKFLOW, ['host']],
  ]) {
    assert.deepEqual(jobNames(workflowLines(name)), expectedJobs)

    for (const job of expectedJobs) {
      const steps = workflowSteps(name, job)
      const actions = stepValues(steps, 'uses')
      assert.deepEqual(
        actions.map((action) => action.replace(/@v\d+$/, '')),
        ['actions/checkout', 'actions/setup-node'],
        `${name} job ${job} uses an action beyond checkout and setup-node`,
      )
      assert.match(actions[0], /^actions\/checkout@v\d+$/)
      assert.match(actions[1], /^actions\/setup-node@v\d+$/)

      const setup = setupNodeStep(steps)
      assert.ok(setup.includes("node-version: '26'"), `${name} job ${job} does not use Node 26`)
      assert.ok(setup.includes('cache: npm'), `${name} job ${job} does not cache npm`)

      const text = stepText(steps)
      assert.ok(
        stepValues(steps, 'run').includes('npm ci'),
        `${name} job ${job} does not run npm ci`,
      )
      assert.match(
        text,
        /npm install --prefix "\$RUNNER_TEMP\//,
        `${name} job ${job} installs DSH outside the runner temp directory`,
      )
      assert.match(
        text,
        /@deepseek-ai\/dsh@\$DSH_VERSION/,
        `${name} job ${job} does not install the resolved DSH version`,
      )
      assert.match(
        text,
        /--dsh-prefix "\$DSH_PREFIX"/,
        `${name} job ${job} does not pass the installed CLI`,
      )
      assert.match(
        text,
        /--work-dir "\$RUNNER_TEMP\//,
        `${name} job ${job} has no disposable work directory`,
      )
      assert.match(text, /DSH_VERSION/, `${name} job ${job} records no tested version`)

      const helperStep = steps.find((step) => step.join('\n').includes(HELPER_PATH))
      assert.ok(helperStep, `${name} job ${job} does not invoke ${HELPER_PATH}`)
      assert.ok(
        !stepKeys(helperStep).includes('if'),
        `${name} job ${job} makes the helper step conditional`,
      )
    }
  }
})

test('never echoes the launch token in a compatibility or end-to-end workflow', () => {
  for (const name of [COMPAT_WORKFLOW, E2E_WORKFLOW]) {
    const source = workflowText(name)

    assert.doesNotMatch(source, /DSH_PORTAL_E2E_TOKEN|DSH_PORTAL_E2E_ORIGIN/)
    assert.doesNotMatch(source, /echo[^\n]*\btoken\b/i, `${name} echoes the token`)
    assert.doesNotMatch(source, /\$\{\{\s*secrets/)

    for (const line of source.split('\n')) {
      if (!/GITHUB_STEP_SUMMARY|echo\b/.test(line)) continue
      assert.doesNotMatch(line, /\btoken\b/i, `a ${name} summary or echo line mentions the token`)
    }
  }
})

test('uses a disposable DSH_HOME in both workflows through the helper', () => {
  const helper = readFileSync(new URL('../user-scripts/host-smoke.mjs', import.meta.url), 'utf8')

  assert.match(helper, /DSH_HOME: join\(state\.work, 'home'\)/, 'the helper has no disposable home')
  assert.match(helper, /rmSync\(state\.work/, 'the helper does not remove its disposable directory')
  assert.doesNotMatch(helper, /homedir\(\)/, 'the helper derives a home from the user profile')

  for (const name of [COMPAT_WORKFLOW, E2E_WORKFLOW]) {
    for (const job of jobNames(workflowLines(name))) {
      const text = stepText(workflowSteps(name, job))
      assert.match(
        text,
        /--work-dir "\$RUNNER_TEMP\//,
        `${name} job ${job} has no disposable work directory`,
      )
    }
    assert.doesNotMatch(
      workflowText(name),
      /~\/\.dsh|\$HOME\/\.dsh/,
      `${name} touches a real DSH home`,
    )
  }
})

test('does not soften or skip a step outside the explicit probe exception', () => {
  for (const name of [COMPAT_WORKFLOW, E2E_WORKFLOW]) {
    const sourceLines = workflowLines(name)
    for (const job of jobNames(sourceLines)) {
      const block = jobBlock(job, sourceLines)
      const jobKeys = entriesAt(block, 4).map((entry) => entry.key)
      const probe = name === COMPAT_WORKFLOW && job === 'probe'

      if (probe) {
        assert.equal(
          valueFor(entriesAt(block, 4), 'continue-on-error'),
          'true',
          'the probe must be the only tolerant job',
        )
      } else {
        assert.ok(!jobKeys.includes('continue-on-error'), `${name} job ${job} softens a gate`)
      }

      for (const step of workflowSteps(name, job)) {
        const keys = stepKeys(step)
        assert.ok(!keys.includes('continue-on-error'), `${name} softens a step`)
        assert.ok(!keys.includes('working-directory'), `${name} redirects a step`)
        if (!keys.includes('if')) continue
        const condition = step
          .find((line) => line.startsWith('if:'))
          .slice(3)
          .trim()
        const allowed =
          /^(?:\$\{\{\s*)?(?:always\(\)|!cancelled\(\))(?:\s*\}\})?$/.test(condition) ||
          (probe && condition === "env.DSH_VERSION != 'none'")
        assert.ok(allowed, `${name} skips a step or ignores a failure`)
      }
    }
  }
})
