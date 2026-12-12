import type { Request, Response, NextFunction } from 'express'

/**
 * Keeps slow JSON requests (uploads, video processing, LLM calls) alive through reverse proxies.
 *
 * Proxies and load balancers (nginx, AWS ALB, Cloudflare, ...) drop a connection that sends no bytes
 * for a while, often 60s. If a request hasn't responded within KEEPALIVE_DELAY_MS of its body being
 * received, this sends the response headers (status 200) and then a space every KEEPALIVE_INTERVAL_MS
 * until the handler responds. Leading whitespace is valid JSON, so the final body still parses.
 *
 * Once the headers are sent the real status code can't be, so a non-200 status is put in the body
 * as `_status`, and the response is marked with the KEEPALIVE_HEADER header. The frontend's fetch
 * wrapper (frontend/src/api/keepAlive.ts) restores the status, so callers see a normal response.
 * Only res.json responses are supported, which is what the routes this is mounted on use.
 *
 * A request sent with the PROGRESS_HEADER header can also be told how far along it is: the handler
 * calls progressReporter(res) with a fraction, and each report goes out as a line of its own,
 * `{"_progress":0.42}`, ahead of the final body on the last line. Only callers that ask get these
 * (the whole response is then lines of JSON rather than one JSON value); the frontend reads them
 * in api/upload.ts.
 */
export const KEEPALIVE_HEADER = 'X-Keepalive'
const KEEPALIVE_DELAY_MS = 5000
const KEEPALIVE_INTERVAL_MS = 10000
const PROGRESS_HEADER = 'x-progress'
const PROGRESS_INTERVAL_MS = 250

/** Reports how far along (0 to 1) a slow request is; undefined if the caller didn't ask to be told */
export function progressReporter(res: Response): ((fraction: number) => void) | undefined {
  return res.locals.reportProgress
}

export function keepAlive() {
  return (req: Request, res: Response, next: NextFunction) => {
    let streaming = false
    let delayTimer: ReturnType<typeof setTimeout> | null = null
    let intervalTimer: ReturnType<typeof setInterval> | null = null

    const stop = () => {
      if (delayTimer) clearTimeout(delayTimer)
      if (intervalTimer) clearInterval(intervalTimer)
      delayTimer = intervalTimer = null
    }

    const startStreaming = () => {
      if (res.headersSent || res.writableEnded || res.destroyed) return
      streaming = true
      res.status(200)
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Cache-Control', 'no-cache')
      res.setHeader(KEEPALIVE_HEADER, '1')
      // Cross-origin callers can only read the marker header if it's exposed
      const exposed = res.getHeader('Access-Control-Expose-Headers')
      res.setHeader('Access-Control-Expose-Headers', exposed ? `${exposed}, ${KEEPALIVE_HEADER}` : KEEPALIVE_HEADER)
      // Ask nginx not to buffer the response, so the keep-alive bytes reach any proxy in front of it
      res.setHeader('X-Accel-Buffering', 'no')
      res.flushHeaders()
      res.write(' ')
      intervalTimer = setInterval(() => res.write(' '), KEEPALIVE_INTERVAL_MS)
    }

    if (req.headers[PROGRESS_HEADER] === '1') {
      let lastReport = 0
      let lastValue = ''
      res.locals.reportProgress = (fraction: number) => {
        if (res.writableEnded || res.destroyed || !Number.isFinite(fraction)) return
        const now = Date.now()
        const value = Math.max(0, Math.min(1, fraction)).toFixed(3)
        if (now - lastReport < PROGRESS_INTERVAL_MS || value === lastValue) return
        if (!streaming) {
          if (delayTimer) clearTimeout(delayTimer)
          delayTimer = null
          startStreaming()
          if (!streaming) return
        }
        lastReport = now
        lastValue = value
        res.write(`\n{"_progress":${value}}\n`)
      }
    }

    // Start counting once the request body has arrived, so nothing is sent while still uploading
    const arm = () => {
      if (!res.writableEnded) delayTimer = setTimeout(startStreaming, KEEPALIVE_DELAY_MS)
    }
    if (req.complete) arm()
    else req.once('end', arm)

    res.on('finish', stop)
    res.on('close', stop)

    const json = res.json.bind(res)
    res.json = (body?: unknown) => {
      stop()
      if (!streaming) return json(body)
      const status = res.statusCode
      const payload = status !== 200 && body !== null && typeof body === 'object' && !Array.isArray(body)
        ? { ...body, _status: status }
        : body
      // On a line of its own, after any progress lines
      res.end(`\n${JSON.stringify(payload)}`)
      return res
    }

    next()
  }
}
