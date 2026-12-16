/**
 * Install standalone HeySimp modules directly from a GitHub repository
 * (`owner/repo` or `https://github.com/owner/repo`).
 *
 * Fetches only bounded `.heymod` release bytes (<= 256 KiB) over HTTPS from
 * GitHub's official domains and passes them into HeySimp's normal module
 * validation & review flow (never auto-executes code on install).
 */
import { packByteLimit } from '../packs/index.ts'
import { selectConnectorName } from '../connectors/store.ts'

const REPO_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,98}$/
const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'raw.githubusercontent.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
])

export interface ParsedGithubRepo {
  readonly owner: string
  readonly repo: string
  readonly slug: string
}

export interface GithubModuleFetchResult {
  readonly repo: ParsedGithubRepo
  readonly bytes: Uint8Array
  readonly filename: string
  readonly releaseTag?: string
  readonly connectorAsset?: { readonly name: string; readonly url: string; readonly size: number }
}

/** Parse `owner/repo` or `https://github.com/owner/repo[.git]` into a validated slug. */
export function parseGithubRepo(input: string): ParsedGithubRepo | null {
  const trimmed = input.trim()
  if (!trimmed || trimmed.length > 240) return null
  let rawPath = trimmed
  if (/^https?:\/\//i.test(trimmed)) {
    let url: URL
    try {
      url = new URL(trimmed)
    } catch {
      return null
    }
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'github.com') return null
    rawPath = url.pathname.replace(/^\/+/, '')
  }
  const parts = rawPath.split('/').filter(Boolean)
  if (parts.length < 2) return null
  const owner = parts[0]
  const repo = parts[1].replace(/\.git$/i, '')
  if (!REPO_SEGMENT.test(owner) || !REPO_SEGMENT.test(repo)) return null
  if (owner === '.' || owner === '..' || repo === '.' || repo === '..') return null
  return { owner, repo, slug: `${owner}/${repo}` }
}

function isAllowedGithubUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'https:' && ALLOWED_DOWNLOAD_HOSTS.has(parsed.hostname.toLowerCase())
  } catch {
    return false
  }
}

const GITHUB_FETCH_TIMEOUT_MS = 15_000

async function fetchAllowedGithub(
  initialUrl: string,
  fetcher: typeof fetch,
  headers: Record<string, string>,
  signal?: AbortSignal,
  maxRedirects = 5,
): Promise<Response> {
  let currentUrl = initialUrl
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!isAllowedGithubUrl(currentUrl)) {
      throw Error('Download URL must stay on verified GitHub HTTPS hosts.')
    }
    const timeoutSignal = AbortSignal.timeout(GITHUB_FETCH_TIMEOUT_MS)
    const hopSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
    const res = await fetcher(currentUrl, { headers, signal: hopSignal, redirect: 'manual' })
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location')
      if (!loc) throw Error('GitHub redirect missing destination.')
      const nextUrl = new URL(loc, currentUrl).toString()
      if (!isAllowedGithubUrl(nextUrl)) {
        throw Error('Blocked redirect to an unverified host.')
      }
      currentUrl = nextUrl
      continue
    }
    return res
  }
  throw Error('Too many redirects while downloading from GitHub.')
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const len = Number(response.headers.get('content-length') ?? 0)
  if (Number.isFinite(len) && len > maxBytes) {
    throw Error('Module file exceeds the 256 KiB limit.')
  }
  const reader = response.body?.getReader()
  if (!reader) {
    const buf = new Uint8Array(await response.arrayBuffer())
    if (buf.byteLength > maxBytes) throw Error('Module file exceeds the 256 KiB limit.')
    return buf
  }
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => {})
      throw Error('Module file exceeds the 256 KiB limit.')
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

interface ReleaseAsset {
  name?: unknown
  browser_download_url?: unknown
  size?: unknown
}

export interface FetchGithubOptions {
  /** Require a published GitHub Release (never fall back to unreleased files on `main`). */
  readonly releaseOnly?: boolean
}

function manifestRequiresConnector(bytes: Uint8Array): boolean {
  try {
    const parsed = JSON.parse(Buffer.from(bytes).toString('utf8')) as {
      recipe?: { reader?: { inputs?: unknown } }
    }
    const inputs = parsed?.recipe?.reader?.inputs
    return Array.isArray(inputs) && inputs.includes('connector')
  } catch {
    return false
  }
}

/**
 * Fetch the `.heymod` module file from a GitHub repository's latest release,
 * falling back to `dist/<short>.heymod` or `module.json` on `main` only when
 * GitHub explicitly returns 404 (no release has been tagged yet) and the caller
 * did not request `releaseOnly`.
 */
export async function fetchGithubModule(
  input: string,
  fetcher: typeof fetch = fetch,
  signal?: AbortSignal,
  options?: FetchGithubOptions,
): Promise<GithubModuleFetchResult> {
  const repo = parseGithubRepo(input)
  if (!repo) {
    throw Error('Enter a GitHub repository like owner/repo or https://github.com/owner/repo.')
  }

  const headers = {
    accept: 'application/vnd.github+json',
    'user-agent': 'HeySimp-Desktop',
  }

  // 1. Try latest GitHub Release assets first.
  const releaseUrl = `https://api.github.com/repos/${repo.owner}/${repo.repo}/releases/latest`
  const releaseRes = await fetchAllowedGithub(releaseUrl, fetcher, headers, signal)
  if (releaseRes.ok) {
    const data = (await releaseRes.json()) as { tag_name?: unknown; assets?: ReleaseAsset[] }
    const assets = Array.isArray(data.assets) ? data.assets : []
    const heymods = assets.filter(
      (a): a is ReleaseAsset & { name: string; browser_download_url: string } =>
        typeof a.name === 'string' && a.name.toLowerCase().endsWith('.heymod')
        && typeof a.browser_download_url === 'string' && isAllowedGithubUrl(a.browser_download_url),
    )
    if (heymods.length > 1) {
      throw Error(`Release contains multiple .heymod files (${heymods.map((a) => a.name).join(', ')}). Publish one module per release.`)
    }
    const heymod = heymods[0]
    if (!heymod) {
      throw Error(`Latest GitHub release in ${repo.slug} does not include a .heymod asset.`)
    }
    const fileRes = await fetchAllowedGithub(heymod.browser_download_url, fetcher, { 'user-agent': 'HeySimp-Desktop' }, signal)
    if (!fileRes.ok) throw Error(`Could not download ${heymod.name} from ${repo.slug}.`)
    const bytes = await readBoundedBytes(fileRes, packByteLimit)
    let moduleId: string | undefined
    try {
      const parsed = JSON.parse(Buffer.from(bytes).toString('utf8')) as { moduleId?: unknown }
      if (typeof parsed.moduleId === 'string' && parsed.moduleId.trim()) moduleId = parsed.moduleId.trim()
    } catch { /* fall back to filename stem */ }
    if (!moduleId && heymod.name.toLowerCase().endsWith('.heymod')) {
      moduleId = heymod.name.slice(0, -'.heymod'.length) || undefined
    }
    const validConnectors = assets.filter(
      (a): a is ReleaseAsset & { name: string; browser_download_url: string } =>
        typeof a.name === 'string' && /connector\.(cjs|mjs)$/i.test(a.name)
        && typeof a.browser_download_url === 'string' && isAllowedGithubUrl(a.browser_download_url)
        && (typeof a.size !== 'number' || a.size <= 4 * 1024 * 1024),
    )
    const chosenConnectorName = selectConnectorName(validConnectors.map((a) => a.name), moduleId)
    const conn = chosenConnectorName ? validConnectors.find((a) => a.name === chosenConnectorName) : undefined
    if (manifestRequiresConnector(bytes) && !conn) {
      throw Error(`Release ${typeof data.tag_name === 'string' ? data.tag_name : 'latest'} in ${repo.slug} requires a connector, but no matching connector asset was found.`)
    }
    return {
      repo,
      bytes,
      filename: heymod.name,
      ...(typeof data.tag_name === 'string' ? { releaseTag: data.tag_name } : {}),
      ...(conn
        ? { connectorAsset: { name: conn.name, url: conn.browser_download_url, size: Number(conn.size) || 0 } }
        : {}),
    }
  }

  // Never fall back to unreleased `main` on API rate limits or server errors.
  if (releaseRes.status === 403 || releaseRes.status === 429) {
    throw Error(`GitHub API rate limit reached while checking ${repo.slug}. Wait a moment and try again.`)
  }
  if (releaseRes.status !== 404) {
    throw Error(`Could not check GitHub releases for ${repo.slug} (HTTP ${releaseRes.status}). Try again later.`)
  }
  if (options?.releaseOnly) {
    throw Error(`No published GitHub release found in ${repo.slug}.`)
  }

  // 2. Explicit draft fallback: raw dist/<short>.heymod or root module.json on `main` (data-only modules without a release yet).
  const short = repo.repo.replace(/^heysimp-/i, '')
  const candidates = [
    `dist/${short}.heymod`,
    `${short}.heymod`,
    'module.json',
  ]
  for (const rel of candidates) {
    const rawUrl = `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/main/${rel}`
    const res = await fetchAllowedGithub(rawUrl, fetcher, { 'user-agent': 'HeySimp-Desktop' }, signal)
    if (res.ok) {
      const bytes = await readBoundedBytes(res, packByteLimit)
      if (manifestRequiresConnector(bytes)) {
        throw Error(`${repo.slug} requires a connector, which can only be installed from a published GitHub Release.`)
      }
      return { repo, bytes, filename: rel.split('/').pop() ?? rel }
    }
  }

  throw Error(`No .heymod release or module.json found in ${repo.slug}.`)
}

/** Download a module's optional `*-connector.cjs` release asset from GitHub (bounded to 4 MiB). */
export async function downloadGithubConnector(
  url: string,
  fetcher: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (!isAllowedGithubUrl(url)) {
    throw Error('Connector download URL must be a verified GitHub HTTPS release host.')
  }
  const res = await fetchAllowedGithub(url, fetcher, { 'user-agent': 'HeySimp-Desktop' }, signal)
  if (!res.ok) throw Error('Could not download the module connector from GitHub.')
  return readBoundedBytes(res, 4 * 1024 * 1024)
}
