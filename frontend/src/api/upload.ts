/**
 * Sending files to the server as multipart/form-data. Files are streamed from disk by the browser
 * and to disk by the server, so there is no size limit (unlike a data URL in a JSON body).
 */
const KEEPALIVE_HEADER = 'X-Keepalive'

/** What's uploaded: a file or blob, or a data URL (or blob URL) of one */
export type UploadSource = Blob | string

export async function toUploadBlob(source: UploadSource): Promise<Blob> {
  if (typeof source !== 'string') return source
  const response = await fetch(source)
  return response.blob()
}

/** Builds the form for an upload: the file under `field`, named `filename`, then the other fields */
export async function buildUploadForm(
  field: string,
  source: UploadSource,
  filename: string,
  fields: Record<string, string | boolean | undefined>,
): Promise<FormData> {
  const formData = new FormData()
  formData.append(field, await toUploadBlob(source), filename)
  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined && value !== false) formData.append(name, String(value))
  }
  return formData
}

/** POSTs an upload form and returns the JSON response; throws if the server refuses it */
export async function postUploadForm<T>(url: string, formData: FormData, what: string): Promise<T> {
  // No Content-Type header: the browser sets it, with the multipart boundary
  const response = await fetch(url, { method: 'POST', body: formData })
  if (!response.ok) {
    throw new Error(`Failed to upload ${what}: ${response.statusText}`)
  }
  return response.json()
}

/** What a slow request reports as it goes; each fraction runs from 0 to 1 */
export interface RequestProgress {
  /** How much of the request body (the file) has been sent */
  onUpload?: (fraction: number) => void
  /** How far along the server is with processing it (encoding a video), where it says */
  onProcessing?: (fraction: number) => void
  /** Aborting it cancels the request: the server stops what it was doing for it */
  signal?: AbortSignal
}

/**
 * POSTs a form or a JSON body and returns the JSON response, reporting progress as it goes, for
 * requests long enough to want a progress display. Uses XMLHttpRequest, as fetch can't report
 * upload progress. Throws `${failure}: reason` if the request fails.
 *
 * The server sends its processing progress as lines of `{"_progress":0.42}` ahead of the result
 * on the last line (see the backend's middleware/keepAlive.ts).
 */
export function postWithProgress<T>(
  url: string,
  body: FormData | object,
  failure: string,
  { onUpload, onProcessing, signal }: RequestProgress,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    if (signal?.aborted) return reject(new Error(`${failure}: cancelled`))
    signal?.addEventListener('abort', () => xhr.abort())
    xhr.open('POST', url)
    xhr.setRequestHeader('X-Progress', '1')
    if (onUpload) {
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && e.total > 0) onUpload(e.loaded / e.total)
      }
      xhr.upload.onload = () => onUpload(1)
    }
    if (onProcessing) {
      // Lines read so far: only complete ones are looked at, the newest progress line wins
      let read = 0
      xhr.onprogress = () => {
        const text = xhr.responseText
        const end = text.lastIndexOf('\n')
        if (end < read) return
        const lines = text.slice(read, end).split('\n')
        read = end + 1
        for (let i = lines.length - 1; i >= 0; i--) {
          const line = lines[i].trim()
          if (!line.startsWith('{"_progress"')) continue
          try {
            const fraction = JSON.parse(line)._progress
            if (typeof fraction === 'number') onProcessing(fraction)
          } catch { /* not a progress line after all */ }
          break
        }
      }
    }
    xhr.onerror = () => reject(new Error(`${failure}: the connection was lost`))
    xhr.onabort = () => reject(new Error(`${failure}: cancelled`))
    xhr.onload = () => {
      // The result is the last line; any before it are progress
      let result: (T & { _status?: number; error?: string }) | null = null
      try {
        const lines = xhr.responseText.trim().split('\n')
        result = JSON.parse(lines[lines.length - 1])
      } catch { /* not JSON: an error page, or a connection that ended early */ }
      // A response the server kept alive is sent as 200, with the real status in the body (see
      // api/keepAlive.ts, which does this for fetch)
      let status = xhr.status
      if (xhr.getResponseHeader(KEEPALIVE_HEADER) === '1') {
        status = result === null ? 502 : typeof result._status === 'number' ? result._status : 200
      }
      if (status < 200 || status >= 300 || result === null) {
        reject(new Error(`${failure}: ${result?.error ?? (xhr.statusText || `status ${status}`)}`))
      } else {
        resolve(result)
      }
    }
    if (body instanceof FormData) {
      // No Content-Type header: the browser sets it, with the multipart boundary
      xhr.send(body)
    } else {
      xhr.setRequestHeader('Content-Type', 'application/json')
      xhr.send(JSON.stringify(body))
    }
  })
}

/** Like postUploadForm, but reporting progress as it goes */
export function postUploadFormWithProgress<T>(
  url: string,
  formData: FormData,
  what: string,
  progress: RequestProgress,
): Promise<T> {
  return postWithProgress<T>(url, formData, `Failed to upload ${what}`, progress)
}
