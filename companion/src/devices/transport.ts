import type { DeviceTransport } from '../contracts/index.ts'

export type Provider = 'ollama' | 'pocket'
const endpoints = {
  ollama: { port: 11434, GET: '/api/tags', POST: '/api/chat' },
  pocket: { port: 8000, GET: '/openapi.json', POST: '/tts' },
}

/** A loopback address controls where this process connects. Trust in the server is separate. */
export function createDeviceTransport(provider: Provider, request = fetch): DeviceTransport {
  const endpoint = endpoints[provider]
  return async ({ path, method, body, contentType, signal, maxBytes }) => {
    signal.throwIfAborted()
    if (path !== endpoint[method] || !Number.isSafeInteger(maxBytes) || maxBytes < 1) {
      throw Error('Unsupported local request')
    }
    const response = await request('http://127.0.0.1:' + endpoint.port + path, {
      method, body, signal, headers: contentType ? { 'content-type': contentType } : {},
      credentials: 'omit', redirect: 'error', cache: 'no-store',
    })
    const reader = response.body?.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      if (response.redirected || (response.status >= 300 && response.status < 400)) {
        throw Error('Redirects are disabled')
      }
      if (Number(response.headers.get('content-length')) > maxBytes) throw Error('Response too large')
      while (reader) {
        signal.throwIfAborted()
        const part = await reader.read()
        if (part.done) break
        size += part.value.byteLength
        if (size > maxBytes) throw Error('Response too large')
        chunks.push(part.value)
      }
      signal.throwIfAborted()
      return {
        status: response.status, bytes: new Uint8Array(Buffer.concat(chunks, size)),
        contentType: response.headers.get('content-type') ?? undefined,
      }
    } catch (error) {
      await reader?.cancel()
      throw error
    } finally {
      reader?.releaseLock()
    }
  }
}
