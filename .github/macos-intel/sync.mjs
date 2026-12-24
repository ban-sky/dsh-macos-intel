#!/usr/bin/env node
/**
 * Resolve an official dsh release (stable or rc, never alpha), keep this fork's
 * source tree aligned with that tag, and report whether a macOS build is needed.
 *
 * The fork-specific files live in RUNNER_TEMP/dsh-overlay, copied there by the
 * workflow before this script replaces the working tree. Source changes that are
 * not whole-file overlays are kept as patches under macos-intel/patches.
 */

import { execFileSync } from 'node:child_process'
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const upstreamRepo = 'deepseek-ai/deepseek-harness'
const apiBase = 'https://api.github.com'
const repository = process.env.GITHUB_REPOSITORY ?? ''
const token = process.env.GITHUB_TOKEN ?? ''
const branch = process.env.GITHUB_REF_NAME ?? 'main'
const requestedVersion = (process.env.REQUESTED_VERSION ?? '').trim()
const force = (process.env.FORCE_BUILD ?? '').toLowerCase() === 'true'
const overlayDir = process.env.RUNNER_TEMP ? join(process.env.RUNNER_TEMP, 'dsh-overlay') : ''
const root = process.cwd()

if (repository === '') throw new Error('GITHUB_REPOSITORY is required')
if (overlayDir === '' || !existsSync(overlayDir)) throw new Error('RUNNER_TEMP/dsh-overlay is required')

function git(args, options = {}) {
  return execFileSync('git', args, {
    cwd: root, encoding: 'utf8', stdio: options.stdio ?? 'pipe', env: process.env,
    maxBuffer: 64 * 1024 * 1024,
  })
}

function annotation(message, file = undefined) {
  const safe = String(message).replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
  process.stdout.write(`::error${file ? ` file=${file}` : ''}::${safe}\n`)
}

function parseVersion(raw) {
  const match = /^(?:dsh-v|v)?(\d+)\.(\d+)\.(\d+)(?:-(rc)\.(\d+))?$/u.exec(raw.trim())
  if (match === null) return undefined
  return {
    raw: raw.trim().replace(/^(?:dsh-v|v)/u, ''),
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    rc: match[4] === 'rc' ? Number(match[5]) : undefined,
  }
}

function compareVersions(left, right) {
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] - right[key]
  }
  if (left.rc === undefined && right.rc !== undefined) return 1
  if (left.rc !== undefined && right.rc === undefined) return -1
  return (left.rc ?? 0) - (right.rc ?? 0)
}

function githubHeaders() {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'dsh-macos-intel-sync',
    'X-GitHub-Api-Version': '2022-11-28',
  }
  if (token !== '') headers.Authorization = `Bearer ${token}`
  return headers
}

async function github(path) {
  const response = await fetch(`${apiBase}${path}`, { headers: githubHeaders() })
  if (response.status === 404) return undefined
  if (!response.ok) throw new Error(`GitHub API ${path}: ${response.status} ${response.statusText}`)
  return response.json()
}

async function upstreamReleases() {
  const releases = []
  for (let page = 1;; page++) {
    const batch = await fetch(`${apiBase}/repos/${upstreamRepo}/releases?per_page=100&page=${page}`, {
      headers: githubHeaders(),
    }).then(async response => {
      if (!response.ok) throw new Error(`upstream releases: ${response.status} ${response.statusText}`)
      return response.json()
    })
    for (const release of batch) {
      if (release.draft || typeof release.tag_name !== 'string' || !release.tag_name.startsWith('dsh-v')) continue
      const version = parseVersion(release.tag_name)
      if (version === undefined) continue
      releases.push({ release, version })
    }
    if (batch.length < 100) return releases
  }
}

async function currentPackageVersion() {
  return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
}

async function hasCompleteRelease(tag) {
  const release = await github(`/repos/${repository}/releases/tags/${encodeURIComponent(tag)}`)
  if (release === undefined || release.draft) return false
  const names = new Set(release.assets.map(asset => asset.name))
  return names.has('stable-mac.yml') && [...names].some(name => name.endsWith('.dmg'))
    && [...names].some(name => name.endsWith('.zip'))
}

async function applySourceSync(version, tag) {
  console.log(`syncing source to ${tag}`)
  git(['rm', '-rq', '--ignore-unmatch', '--', '.'])
  git(['clean', '-fdx', '-q'])
  git(['fetch', '--depth=1', `https://github.com/${upstreamRepo}.git`, `refs/tags/${tag}`], { stdio: 'inherit' })
  git(['checkout', 'FETCH_HEAD', '--', '.'])
  rmSync(join(root, '.github', 'workflows'), { recursive: true, force: true })
  mkdirSync(join(root, '.github', 'workflows'), { recursive: true })
  rmSync(join(root, '.github', 'macos-intel'), { recursive: true, force: true })
  cpSync(join(overlayDir, 'macos-intel'), join(root, '.github', 'macos-intel'), { recursive: true })
  cpSync(join(overlayDir, 'macos-intel-unsigned.yml'), join(root, '.github', 'workflows', 'macos-intel-unsigned.yml'))
  copyFileSync(join(overlayDir, 'MACOS-INTEL-BUILD.md'), join(root, 'MACOS-INTEL-BUILD.md'))
  const patches = join(root, '.github', 'macos-intel', 'patches')
  for (const patch of readdirSync(patches).filter(name => name.endsWith('.patch')).sort()) {
    git(['apply', '--check', join(patches, patch)])
  }
  for (const patch of readdirSync(patches).filter(name => name.endsWith('.patch')).sort()) {
    git(['apply', join(patches, patch)])
  }
  const actual = await currentPackageVersion()
  if (actual !== version) {
    throw new Error(`source tree reports ${actual}, expected ${version}`)
  }
  git(['add', '-A'])
  const changed = git(['status', '--porcelain']).trim() !== ''
  if (changed) {
    git(['config', 'user.name', 'github-actions[bot]'])
    git(['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com'])
    git(['commit', '-m', `sync: dsh ${version} for macOS Intel`])
    git(['push', 'origin', `HEAD:${branch}`], { stdio: 'inherit' })
  }
  return changed
}

async function main() {
  const releases = await upstreamReleases()
  const candidates = releases.filter(({ version }) => version !== undefined).sort((left, right) => compareVersions(left.version, right.version))
  const latest = candidates.at(-1)
  if (latest === undefined) throw new Error('no stable or rc dsh releases found upstream')
  let selected
  if (requestedVersion !== '') {
    const parsed = parseVersion(requestedVersion)
    if (parsed === undefined) throw new Error(`invalid dsh version: ${requestedVersion} (expected x.y.z or x.y.z-rc.N)`)
    selected = candidates.find(({ version }) => compareVersions(version, parsed) === 0)
    if (selected === undefined) throw new Error(`dsh ${parsed.raw} is not a published stable or rc release`)
  }
  else {
    selected = latest
  }
  const version = selected.version.raw
  const upstreamTag = `dsh-v${version}`
  const releaseTag = upstreamTag
  const current = await currentPackageVersion()
  let changed = false
  if (compareVersions(selected.version, parseVersion(current) ?? { major: -1, minor: 0, patch: 0 }) !== 0) {
    changed = await applySourceSync(version, upstreamTag)
  }
  const exists = await hasCompleteRelease(releaseTag)
  const shouldBuild = force || !exists
  const head = git(['rev-parse', 'HEAD']).trim()
  const outputs = {
    version,
    upstream_tag: upstreamTag,
    release_tag: releaseTag,
    should_build: String(shouldBuild),
    source_changed: String(changed),
    commit: head,
  }
  for (const [name, value] of Object.entries(outputs)) {
    process.stdout.write(`${name}=${value}\n`)
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`)
  }
}

main().catch(error => {
  annotation(error instanceof Error ? error.message : String(error))
  console.error(error)
  process.exitCode = 1
})
