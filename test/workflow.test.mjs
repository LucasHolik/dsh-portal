import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'

const workflowUrl = new URL('../.github/workflows/ci.yml', import.meta.url)
const source = readFileSync(workflowUrl, 'utf8').replace(/\r\n?/g, '\n')
const lines = source.split('\n')

const attributesUrl = new URL('../.gitattributes', import.meta.url)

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
 * @returns {string[]}
 */
function topLevelBlock(key) {
  const pattern = new RegExp(`^${key}:(?:\\s.*)?$`)
  const start = lines.findIndex((line) => pattern.test(line))
  assert.notEqual(start, -1, `the workflow has no top-level ${key}`)
  return nestedLines(lines, start, 0)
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
 * @returns {string[]}
 */
function jobNames() {
  return entriesAt(topLevelBlock('jobs'), 2).map((entry) => entry.key)
}

/**
 * @param {string} name
 * @returns {string[]}
 */
function jobBlock(name) {
  return subsection(topLevelBlock('jobs'), name, 2)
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
