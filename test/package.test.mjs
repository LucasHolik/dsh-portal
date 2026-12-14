import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'

const manifestUrl = new URL('../package.json', import.meta.url)
const manifest = JSON.parse(readFileSync(manifestUrl, 'utf8'))

const lockUrl = new URL('../package-lock.json', import.meta.url)
const lock = JSON.parse(readFileSync(lockUrl, 'utf8'))

const patchUrl = new URL('../cordis.patch.yml', import.meta.url)
const patch = readFileSync(patchUrl, 'utf8')

const localeUrl = new URL('../locale/en.json', import.meta.url)
const locale = JSON.parse(readFileSync(localeUrl, 'utf8'))

const iconUrl = new URL('../icon.svg', import.meta.url)
const icon = readFileSync(iconUrl, 'utf8')

const detailUrl = new URL('../docs/DETAIL.md', import.meta.url)
const detail = readFileSync(detailUrl, 'utf8')

const readmeUrl = new URL('../README.md', import.meta.url)
const readme = readFileSync(readmeUrl, 'utf8')

const previewUrl = new URL('preview.svg', detailUrl)
const preview = readFileSync(previewUrl, 'utf8')

/**
 * Assert that `svg` is a self-contained image of the declared size with no
 * scripts, styles, external references or other constructs that would make it
 * depend on anything outside the file.
 *
 * @param {string} svg
 * @param {{ width: string, height: string, maxBytes: number, label: string }} expected
 */
function assertPlausibleSvg(svg, { width, height, maxBytes, label }) {
  const bytes = Buffer.byteLength(svg)
  assert.ok(bytes > 0 && bytes < maxBytes, `${label} is ${bytes} bytes, expected under ${maxBytes}`)
  assert.match(svg, /^\s*<svg\b/, `${label} does not start with an svg element`)
  assert.match(svg, /viewBox="0 0 \d+ \d+"/, `${label} has no viewBox`)
  assert.match(svg, new RegExp(`width="${width}"`), `${label} has the wrong width`)
  assert.match(svg, new RegExp(`height="${height}"`), `${label} has the wrong height`)
  assert.match(svg, /<\/svg>\s*$/, `${label} does not end with a closed svg element`)

  const withoutNamespace = svg.replace('xmlns="http://www.w3.org/2000/svg"', '')
  const forbidden = [
    [/<script\b/i, 'a script element'],
    [/<style\b/i, 'a style element'],
    [/<image\b/i, 'an image element'],
    [/<foreignObject\b/i, 'a foreignObject element'],
    [/<text\b/i, 'a text element'],
    [/<animate(?:Transform|Motion)?\b/i, 'animation'],
    [/<set\b/i, 'animation'],
    [/\son[a-z]+\s*=/i, 'an event handler'],
    [/\b(?:xlink:)?href\s*=/i, 'an external reference'],
    [/https?:\/\//i, 'an external URL'],
  ]

  for (const [pattern, description] of forbidden) {
    assert.doesNotMatch(withoutNamespace, pattern, `${label} contains ${description}`)
  }
}

test('declares the bundle manifest and the exact DSH engine range', () => {
  assert.equal(manifest.name, '@lucasholik/dsh-portal')
  assert.equal(manifest.type, 'module')
  assert.equal(manifest.license, 'MIT')
  assert.equal(manifest.author, 'Lucas Holik')
  assert.equal(manifest.repository.url, 'git+https://github.com/LucasHolik/dsh-portal.git')
  assert.equal(manifest.engines.node, '^24.22.3 || >=26.13.1')
  assert.equal(manifest.engines.dsh, '>=0.2.2-rc.5 <0.4.0')
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.deepEqual(manifest.dependencies ?? {}, {})
  assert.deepEqual(manifest.devDependencies, { '@biomejs/biome': '2.6.10' })
})

test('keeps a strict X.Y.Z version that agrees with the lockfile', () => {
  assert.match(
    manifest.version,
    /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/,
    'package.json version is not a strict X.Y.Z version',
  )
  assert.equal(
    lock.version,
    manifest.version,
    'package-lock.json top-level version disagrees with package.json',
  )
  assert.equal(
    lock.packages?.['']?.version,
    manifest.version,
    'package-lock.json packages[""].version disagrees with package.json',
  )
})

test('agrees on the scoped name across the manifest, patch, README and detail page', () => {
  assert.equal(manifest.name, '@lucasholik/dsh-portal')
  assert.deepEqual(manifest.publishConfig, { access: 'public' })
  assert.equal(manifest.homepage, 'https://github.com/LucasHolik/dsh-portal#readme')
  assert.deepEqual(manifest.bugs, { url: 'https://github.com/LucasHolik/dsh-portal/issues' })
  assert.ok(Array.isArray(manifest.keywords), 'keywords is not an array')
  assert.ok(manifest.keywords.includes('dsh-plugin'), 'keywords does not name the plugin')

  assert.ok(patch.includes('- id: dsh-portal'), 'the patch row id is not dsh-portal')
  assert.ok(
    patch.includes(`name: "${manifest.name}"`),
    'the patch does not name the scoped package',
  )

  const installCommand = `dsh plugin --profile desktop add ${manifest.name}`
  assert.ok(readme.includes(installCommand), `the README does not document: ${installCommand}`)
  assert.ok(
    readme.split(`add ${manifest.name}`).length - 1 >= 3,
    'not every README install example uses the scoped spec',
  )
  assert.doesNotMatch(
    readme,
    /add \/path\/to\/dsh-portal/,
    'the README still has the old checkout install',
  )
  assert.ok(detail.includes(installCommand), `the detail page does not document: ${installCommand}`)
})

test('exports the runtime entry, locale, icon, patch and manifest', () => {
  assert.equal(manifest.exports['.'], './src/index.js')
  assert.equal(manifest.exports['./locale/*.json'], './locale/*.json')
  assert.equal(manifest.exports['./icon'], './icon.svg')
  assert.equal(manifest.exports['./cordis.patch.yml'], './cordis.patch.yml')
  assert.equal(manifest.exports['./package.json'], './package.json')

  const runtimeUrl = new URL('../src/index.js', import.meta.url)
  assert.ok(existsSync(runtimeUrl), 'the runtime entry src/index.js is missing')
  assert.ok(existsSync(patchUrl), 'cordis.patch.yml is missing')
  assert.ok(existsSync(localeUrl), 'locale/en.json is missing')
  assert.ok(existsSync(iconUrl), 'icon.svg is missing')
  assert.ok(existsSync(detailUrl), 'docs/DETAIL.md is missing')
  assert.ok(existsSync(previewUrl), 'docs/preview.svg is missing')
})

test('lists the runtime, patch, locale, detail and icon files for packing', () => {
  assert.ok(Array.isArray(manifest.files), 'files is not an array')
  assert.ok(manifest.files.includes('src'), 'files does not cover src')
  assert.ok(manifest.files.includes('cordis.patch.yml'), 'files does not cover the patch')
  assert.ok(manifest.files.includes('locale/*.json'), 'files does not cover the locale files')
  assert.ok(manifest.files.includes('icon.svg'), 'files does not cover the icon')

  const coversDetail =
    manifest.files.includes('docs') ||
    (manifest.files.includes('docs/DETAIL.md') && manifest.files.includes('docs/preview.svg'))
  assert.ok(coversDetail, 'files does not cover docs/DETAIL.md and docs/preview.svg')
})

test('inserts exactly one listener-less row and no top-level override', () => {
  const topLevel = patch
    .split('\n')
    .filter((line) => line.startsWith('- ') || line.startsWith('-'))
    .map((line) => line.trim())
  assert.deepEqual(topLevel, ['- insert:'], 'the patch has a top-level entry that is not insert')

  assert.equal((patch.match(/\binsert:/g) ?? []).length, 1, 'the patch inserts more than once')
  assert.equal(
    (patch.match(/^\s*-\s+id:/gm) ?? []).length,
    1,
    'the patch inserts more than one row',
  )
  assert.match(patch, /^\s*-\s+id:\s*dsh-portal\s*$/m)
  assert.match(patch, /^\s*name:\s*["']?@lucasholik\/dsh-portal["']?\s*$/m)
  assert.match(patch, /^\s*config:\s*$/m)
  assert.match(patch, /^\s+listeners:\s*\[\]\s*$/m)
  assert.match(patch, /config:\s*\n\s+listeners:\s*\[\]/, 'config does not contain only listeners')

  const expected = [
    '- insert:',
    '    - id: dsh-portal',
    '      name: "@lucasholik/dsh-portal"',
    '      config:',
    '        listeners: []',
  ].join('\n')
  assert.equal(patch.trim(), expected, 'the patch has content outside the single inserted row')
})

test('describes the plugin in the English locale', () => {
  assert.equal(locale.meta.title, 'DSH portal')
  assert.equal(typeof locale.meta.description, 'string')
  assert.ok(
    locale.meta.description.length > 40,
    'the description is too short to explain the plugin',
  )
  assert.equal(locale.meta.detail, 'docs/DETAIL.md')
  assert.ok(existsSync(detailUrl), 'the detail document named by the locale is missing')
})

test('ships a small self-contained icon', () => {
  assertPlausibleSvg(icon, { width: '36', height: '36', maxBytes: 256 * 1024, label: 'icon.svg' })
  assert.match(icon, /viewBox="0 0 36 36"/)
})

test('ships a detail document with functionality, usage and limitations', () => {
  const imageLines = detail.split('\n').filter((line) => /!\[[^\]]*\]\([^)]*\)/.test(line))
  assert.equal(imageLines.length, 1, 'the detail document must contain exactly one image line')

  const image = imageLines[0].match(/^!\[([^\]]+)\]\(([^)]+)\)$/)
  assert.ok(image, 'the image line is not a Markdown image')
  assert.ok(image[1].trim().length > 0, 'the image has no alternative text')
  assert.equal(image[2], 'preview.svg', 'the image does not name preview.svg')
  assert.ok(existsSync(previewUrl), 'the preview named by the detail document is missing')

  for (const heading of ['Functionality', 'Usage', 'Limitations']) {
    assert.match(
      detail,
      new RegExp(`^## ${heading}$`, 'm'),
      `the detail document has no ${heading} heading`,
    )
  }

  assert.doesNotMatch(detail, /<[a-z][^>]*>/i, 'the detail document contains raw HTML')
})

test('ships a self-contained preview at the detail-page size', () => {
  assertPlausibleSvg(preview, {
    width: '640',
    height: '300',
    maxBytes: 5 * 1024 * 1024,
    label: 'docs/preview.svg',
  })
  assert.match(preview, /viewBox="0 0 640 300"/)
})

test('exports the browser client and ships its source', () => {
  assert.equal(manifest.exports['./client'], './src/client.js')

  const clientUrl = new URL('../src/client.js', import.meta.url)
  assert.ok(existsSync(clientUrl), 'the client entry src/client.js is missing')
  assert.ok(manifest.files.includes('src'), 'files does not cover the client source')
})

test('declares the client manifest for the Web GUI', () => {
  assert.ok(manifest.dsh.client, 'dsh.client is missing')
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.equal(manifest.dsh.client.immediately, true)
  assert.deepEqual(manifest.dsh.client.inject, [
    '@deepseek-ai/dsh-client-locale',
    '@deepseek-ai/dsh-client-ui-settings-general',
  ])
  assert.ok(
    !manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-settings-plugins'),
    'the removed settings-plugins package must not be injected',
  )
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
})
