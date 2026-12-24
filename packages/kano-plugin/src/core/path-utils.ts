import { BridgeError } from '@kano-agent-bridge/protocol'

export function normalizeSlashPath(raw: string): string {
  const unified = raw.replace(/\\/g, '/').trim()
  const driveMatch = /^([a-zA-Z]:)(\/.*)?$/.exec(unified)
  const prefix = driveMatch ? driveMatch[1]! : unified.startsWith('/') ? '/' : ''
  const rest = driveMatch ? (driveMatch[2] ?? '') : prefix === '/' ? unified.slice(1) : unified

  const stack: string[] = []
  for (const part of rest.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop()
      } else if (!prefix) {
        stack.push('..')
      }
    } else {
      stack.push(part)
    }
  }

  if (driveMatch) {
    return `${prefix}/${stack.join('/')}`.replace(/\/+$/, '') || `${prefix}/`
  }
  if (prefix === '/') {
    return `/${stack.join('/')}`
  }
  return stack.join('/')
}

export function joinSlashPath(base: string, ...segments: string[]): string {
  const parts = [base, ...segments].filter(Boolean).join('/')
  return normalizeSlashPath(parts)
}

export function assertPathInsideRoot(targetPath: string, rootPath: string): string {
  const normRoot = normalizeSlashPath(rootPath)
  const normTarget = normalizeSlashPath(targetPath)

  const isWinDrive = /^[a-zA-Z]:/.test(normRoot)
  const cmpRoot = isWinDrive ? normRoot.toLowerCase() : normRoot
  const cmpTarget = isWinDrive ? normTarget.toLowerCase() : normTarget

  if (cmpTarget === cmpRoot || cmpTarget.startsWith(`${cmpRoot}/`)) {
    return normTarget
  }

  throw new BridgeError(
    'PATH_FORBIDDEN',
    `目标路径 "${targetPath}" 超出允许的应用根目录 "${rootPath}"`,
    { targetPath: normTarget, rootPath: normRoot }
  )
}

export function sanitizeFolderName(name: string): string {
  const cleaned = name
    .trim()
    .replace(/\.git$/i, '')
    .replace(/[^a-zA-Z0-9._-]/g, '-')
    .replace(/^\.+/, '')
  if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.includes('/') || cleaned.includes('\\')) {
    throw new BridgeError('VALIDATION_ERROR', `不安全的目录名称: "${name}"`)
  }
  return cleaned
}
