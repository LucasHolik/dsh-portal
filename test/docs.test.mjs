import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'

const guideUrl = new URL('../docs/SECURITY.md', import.meta.url)
const aclUrl = new URL('../docs/tailscale-acl.example.json', import.meta.url)
const readmeUrl = new URL('../README.md', import.meta.url)
const detailUrl = new URL('../docs/DETAIL.md', import.meta.url)

const manifestUrl = new URL('../package.json', import.meta.url)
const manifest = JSON.parse(readFileSync(manifestUrl, 'utf8'))

const guide = readFileSync(guideUrl, 'utf8')
const aclText = readFileSync(aclUrl, 'utf8')
const readme = readFileSync(readmeUrl, 'utf8')
const detail = readFileSync(detailUrl, 'utf8')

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

test('the security guide has the required sections and covers the owner boundary', () => {
  assert.match(guide, /^# Security guidance$/m)

  for (const heading of [
    '## Threat model',
    '## Recommended setups',
    '## Failure modes',
    '## Incident response',
    '## Platform walkthroughs',
    '## Tailscale ACL sample',
    '## Listener status and editing',
  ]) {
    assert.ok(guide.includes(heading), `the guide has no "${heading}" heading`)
  }

  for (const platform of ['### macOS', '### Windows', '### Linux']) {
    assert.ok(guide.includes(platform), `the guide has no "${platform}" walkthrough`)
  }

  assert.match(guide, /owner-level access/, 'the guide does not state the owner-access boundary')
  assert.match(
    guide,
    /cannot separate devices behind `tailscale serve`/,
    'the guide does not state the tailscale serve allowlist limitation',
  )
  assert.match(
    guide,
    /all clients look the same/,
    'the guide does not explain why serve hides devices',
  )

  for (const id of ['E-003', 'E-014', 'E-017', 'E-019']) {
    assert.ok(guide.includes(id), `the guide does not name failure mode ${id}`)
  }

  assert.match(
    guide,
    /does not prove that a listener is reachable/,
    'the guide does not limit the panel to reachability it cannot prove',
  )
  assert.match(
    guide,
    /explicit Edit listeners mode/,
    'the guide does not describe the Edit listeners mode',
  )
  assert.match(
    guide,
    /Every save goes only through the Host's `configEditor\.edit` service/,
    'the guide does not describe the configuration editor write path',
  )
  assert.match(
    guide,
    /page validates only basic input shape/,
    'the guide does not state the validation boundary',
  )
  assert.match(
    guide,
    /page stays read-only and names the reason/,
    'the guide does not describe the read-only fallback',
  )
  assert.match(
    guide,
    /changes configuration only through that route/,
    'the guide does not limit the panel to the configuration route',
  )
})

test('the README and the detail page link the guide, and every link target exists', () => {
  assert.match(readme, /\]\(docs\/SECURITY\.md\)/, 'the README does not link docs/SECURITY.md')
  assert.match(
    readme,
    /\]\(docs\/tailscale-acl\.example\.json\)/,
    'the README does not link the ACL sample',
  )
  assert.match(
    readme,
    /A client that can reach a listener is the owner/,
    'the README lost its warning',
  )

  assert.match(detail, /\]\(SECURITY\.md\)/, 'the detail page does not link the security guide')

  const edgeCasesUrl = 'https://github.com/LucasHolik/dsh-portal/blob/main/docs/edge_cases.md'
  assert.ok(
    guide.includes(`](${edgeCasesUrl})`),
    'the guide does not link the planning record through its canonical repository URL; the record is not shipped, so a relative link would be dead for an installed reader',
  )
  assert.doesNotMatch(
    guide,
    /\]\(edge_cases\.md/,
    'the guide uses a relative edge-case link that is dead in the shipped package',
  )

  const edgeCaseAnchors = {
    'E-014': '#e-014-tailscale-is-running-but-serve-is-not-configured',
    'E-017': '#e-017-the-host-origin-itself-serves-https-with-a-certificate-node-does-not-trust',
    'E-019': '#e-019-the-client-disconnects-during-the-cookie-bootstrap-or-401-refresh',
    'E-035': '#e-035-the-helpers---keep-flag-leaves-the-host-credential-file-behind',
  }
  for (const [id, anchor] of Object.entries(edgeCaseAnchors)) {
    assert.ok(
      guide.includes(`${edgeCasesUrl}${anchor}`),
      `the guide does not link the ${id} anchor through the canonical repository URL; the planning record is not shipped`,
    )
  }

  // E-003 is documented in this guide's own Failure modes section rather than
  // cross-linked to the record, so the heading is its appropriate form.
  assert.match(
    guide,
    /^### E-003:/m,
    'the guide neither documents E-003 locally nor links its anchor through the canonical repository URL',
  )

  assert.match(
    guide,
    /\]\(tailscale-acl\.example\.json\)/,
    'the guide does not link the ACL sample',
  )

  assert.ok(existsSync(guideUrl), 'docs/SECURITY.md is missing')
  assert.ok(existsSync(aclUrl), 'docs/tailscale-acl.example.json is missing')
  assert.ok(existsSync(new URL('SECURITY.md', detailUrl)), 'docs/SECURITY.md is missing')
})

test('ships the guide and the ACL sample with the package documentation', () => {
  assert.ok(Array.isArray(manifest.files), 'package.json files is not an array')

  for (const file of ['docs/SECURITY.md', 'docs/tailscale-acl.example.json']) {
    assert.ok(
      manifest.files.includes(file),
      `${file} is not in package.json files; the shipped README and DETAIL links depend on it`,
    )
  }
})

test('the ACL sample parses and is a least-privilege grant for the documented ports', () => {
  const acl = JSON.parse(aclText)

  assert.deepEqual(Object.keys(acl).sort(), ['grants', 'groups', 'tagOwners'])
  assert.deepEqual(acl.groups, { 'group:operators': ['operator@example.com'] })
  assert.deepEqual(acl.tagOwners, { 'tag:dsh-portal': ['group:operators'] })
  assert.deepEqual(acl.grants, [
    {
      src: ['group:operators'],
      dst: ['tag:dsh-portal'],
      ip: ['tcp:443', 'tcp:4443'],
    },
  ])

  for (const grant of acl.grants) {
    assert.deepEqual(Object.keys(grant).sort(), ['dst', 'ip', 'src'])
    assert.deepEqual(grant.src, ['group:operators'])
    assert.deepEqual(grant.dst, ['tag:dsh-portal'])
    assert.deepEqual(grant.ip, ['tcp:443', 'tcp:4443'])
    for (const port of grant.ip) {
      assert.match(port, /^tcp:(?:443|4443)$/, `the grant uses an undocumented port: ${port}`)
    }
  }

  const text = JSON.stringify(acl)
  assert.doesNotMatch(text, /\*/, 'the sample uses a wildcard')
  assert.doesNotMatch(text, /autogroup:/, 'the sample uses an autogroup')
  assert.doesNotMatch(text, /0\.0\.0\.0\/0|::\/0/, 'the sample grants a default route')
  assert.doesNotMatch(text, /udp:/i, 'the sample grants UDP')
  assert.doesNotMatch(text, /ssh/i, 'the sample grants SSH')
  assert.doesNotMatch(text, /tcp:\d+-\d+/, 'the sample uses a port range')
  assert.doesNotMatch(text, /3088/, 'the sample grants the loopback port')
  assert.doesNotMatch(text, /:22\b/, 'the sample grants the SSH port')
})

test('the guide and the ACL sample contain no credential material', () => {
  const sources = [
    ['docs/SECURITY.md', guide],
    ['docs/tailscale-acl.example.json', aclText],
  ]

  const forbidden = [
    [/tskey-[A-Za-z0-9]/, 'a Tailscale auth key'],
    [/[?&]token=[^\s&)]+/i, 'a token query value'],
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a PEM private key'],
    [/(?:^|\n)\s*(?:set-)?cookie\s*:\s*\S+/i, 'a cookie header value'],
    [/(?:^|\n)\s*authorization\s*:\s*\S+/i, 'an authorization header value'],
    [/\bnpm_[A-Za-z0-9]{20,}/, 'an npm token'],
    [/\bgh[pousr]_[A-Za-z0-9]{20,}/, 'a GitHub token'],
    [/\bgithub_pat_[A-Za-z0-9_]{20,}/, 'a GitHub fine-grained token'],
  ]

  for (const [name, text] of sources) {
    for (const [pattern, description] of forbidden) {
      assert.doesNotMatch(text, pattern, `${name} contains ${description}`)
    }
  }

  // The words themselves are legitimate in prose: the guide must discuss the
  // launch token and the owner cookie without printing a value.
  assert.match(guide, /launch token/, 'the guide no longer explains the launch token')
  assert.match(guide, /owner cookie/, 'the guide no longer explains the owner cookie')
})

test('the guide never recommends the internet, Funnel or port forwarding', () => {
  const sensitive = /(?:funnel|port[- ]forward|internet)/i
  const negative = /\b(?:not|never|avoid|without|cannot|do not|no)\b/i

  const lines = guide.split('\n').filter((line) => sensitive.test(line))
  assert.ok(lines.length > 0, 'the guide does not mention the unsafe routes')

  for (const line of lines) {
    assert.match(line, negative, `the guide may recommend an unsafe route: ${line.trim()}`)
  }

  assert.match(guide, /Do not publish a listener to the internet/)
  assert.match(guide, /port forwarding/)
  assert.match(guide, /tailscale funnel/)
})

test('the guide describes listener editing under Settings and drops the Built-in plugins path', () => {
  assert.match(guide, /## Listener status and editing/)
  assert.match(guide, /page under Settings, Portal listeners \(also on the Plugins page\)/)
  assert.match(guide, /An explicit Edit listeners mode/)
  assert.doesNotMatch(guide, /Built-in plugins/, 'the guide still names the removed path')
})

test('the security guide describes the configuration route boundary and its limits', () => {
  const prose = flat(guide)

  for (const phrase of [
    'The listener configuration route, `/api/dsh-portal/config`, sits on the same `/api` bridge and inherits the same Host and Origin fence and browser authentication',
    "POST validates a candidate, rejects a stale baseline and saves only through the Host's `configEditor.edit` service",
    'The route exists only when the Host provides the exact Fetch seam',
    'without it the plugin keeps its existing surface and registers no configuration route',
    'Responses are uncached and contain no launch token, owner cookie, PEM content or stack trace',
    'A save that restarts the plugin can lose its HTTP response',
    'the page then re-reads the configuration under the same authentication before reporting success or failure',
    'never retries a write automatically while one request is pending',
    'every owner browser session can reach it, including one opened through a listener',
    'it creates no unauthenticated surface',
    'The plugin cannot distinguish a direct owner from a proxied owner without a new trust seam',
    'on DSH 0.3.0-rc.2 a home-patch override may be updated in that home patch, while the older releases reject the override',
    'It reads only the status route and never the configuration route',
  ]) {
    assert.ok(prose.includes(phrase), `the security guide no longer says: ${phrase}`)
  }
})

test('the detail page records the published 0.4.0 release and the higher-layer override behaviour', () => {
  const prose = flat(detail)

  for (const phrase of [
    'The first public release was `0.3.0`',
    'the current release is `0.4.0`, published on 2026-12-20',
    "Immediately after a new release is published, pnpm's minimum release age may keep an unversioned install on the previous version; name the exact version to install `0.4.0` straight away",
    'A higher-layer override or a concurrent edit is refused with its own result',
    'on DSH 0.3.0-rc.2 a home-patch override may be updated in that home patch, while the older releases reject the override',
  ]) {
    assert.ok(prose.includes(phrase), `the detail page no longer says: ${phrase}`)
  }

  assert.doesNotMatch(
    prose,
    /the next release is `0\.4\.0`/,
    'the detail page still records 0.4.0 as a future release',
  )
})
