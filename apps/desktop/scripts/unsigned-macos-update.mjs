/** Feed and signature policy for the locally built Intel (unsigned) macOS app. */

import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)

/**
 * Resolve the generic STABLE feed for an unsigned build from a GitHub-style URL.
 * Deliberately accepts only HTTPS and no credentials, query, or fragment.
 * @param {string | undefined} value - Public update directory, for example a Releases latest download URL.
 * @returns {{ publicUrl: string, channel: 'stable' } | undefined} Feed, or undefined when updates are disabled.
 */
export function resolveUnsignedMacOSUpdateFeed(value) {
  const raw = value?.trim() ?? ''
  if (raw === '') return undefined
  let parsed
  try {
    parsed = new URL(raw)
  }
  catch {
    throw new Error('desktop unsigned update: DSH_DESKTOP_UPDATE_URL must be an absolute HTTPS URL')
  }
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== ''
    || parsed.search !== '' || parsed.hash !== '') {
    throw new Error('desktop unsigned update: DSH_DESKTOP_UPDATE_URL must be an HTTPS URL without credentials, query, or fragment')
  }
  if (!parsed.pathname.endsWith('/')) parsed.pathname += '/'
  return { publicUrl: parsed.toString(), channel: 'stable' }
}

/**
 * Pin the installed app's designated requirement to its bundle identifier so a later
 * build signed with the same ad-hoc identity satisfies Squirrel.Mac's update check.
 * Only the outer app is re-signed; nested Electron helpers keep their existing signatures.
 * @param {string} appPath - Assembled application bundle.
 * @param {string} appId - Bundle identifier used by every build of this app.
 * @param {string} entitlementsPath - Entitlements used by the packaging configuration.
 * @returns {Promise<void>} Resolves after codesign verifies the new requirement.
 */
export async function resignMacOSAppForUnsignedUpdate(appPath, appId, entitlementsPath) {
  if (appId === '') throw new Error('desktop unsigned update: app id must not be empty')
  const requirement = `designated => identifier "${appId}"`
  const directory = await mkdtemp(join(tmpdir(), 'dsh-unsigned-requirement-'))
  const requirementFile = join(directory, 'requirement.txt')
  try {
    await writeFile(requirementFile, `${requirement}\n`, 'utf8')
    await execute('/usr/bin/codesign', [
      '--force', '--sign', '-', '--timestamp=none', '--options', 'runtime',
      '--entitlements', entitlementsPath,
      '--requirements', requirementFile,
      appPath,
    ])
    await execute('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath])
    const requirementDisplay = await execute('/usr/bin/codesign', ['--display', '--requirements', '-', appPath])
    if (!`${requirementDisplay.stdout}\n${requirementDisplay.stderr}`.includes(`identifier "${appId}"`)) {
      throw new Error(`desktop unsigned update: re-signed app does not carry requirement identifier ${appId}`)
    }
    const signatureDisplay = await execute('/usr/bin/codesign', ['--display', '--verbose=4', appPath])
    if (!/flags=.*runtime/u.test(`${signatureDisplay.stdout}\n${signatureDisplay.stderr}`)) {
      throw new Error('desktop unsigned update: re-signed app lost its hardened runtime flag')
    }
  }
  finally {
    await rm(directory, { recursive: true, force: true })
  }
}
