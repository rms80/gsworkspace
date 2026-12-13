import ffmpeg from 'fluent-ffmpeg'
import * as fs from 'fs'
import { fileURLToPath } from 'url'
import { encodeH264 } from './videoEncoder.js'

/**
 * The font the timer is drawn in (the video editor shows it in the same one, from
 * /api/fonts/timer.ttf): DejaVu Sans Bold's digits, with the colon centred on their height.
 * Built by assets/fonts/make-timer-font.py.
 */
export const TIMER_FONT_PATH = fileURLToPath(new URL('../../assets/fonts/GswsTimer-Bold.ttf', import.meta.url))

/**
 * A running timer drawn on the video, showing the time in the original video. It's placed relative
 * to the top-right corner of the crop (or of the frame), in source video pixels.
 */
export interface VideoTimer {
  /** From the crop's right edge to the right edge of the text */
  right: number
  /** From the crop's top edge to the top of the digits */
  top: number
  fontSize: number
  /** #rrggbb */
  color: string
}

/** Where an adaptive retime changes the video's speed: from `time` (seconds in the original) on */
export interface RetimePoint {
  time: number
  speed: number
}

export interface VideoEdits {
  cropRect?: { x: number; y: number; width: number; height: number }
  speed?: number
  removeAudio?: boolean
  trim?: { start: number; end: number }
  timer?: VideoTimer
  /**
   * An adaptive retime: the speed changes at these points, the first of them at the start. It's
   * an edit of its own kind, in place of all the others (which are ignored when it's given).
   */
  retime?: RetimePoint[]
}

export function hasVideoEdits(edits: VideoEdits): boolean {
  const hasTrim = !!edits.trim && (edits.trim.start > 0 || edits.trim.end > 0)
  return !!edits.cropRect || (!!edits.speed && edits.speed !== 1) || !!edits.removeAudio || hasTrim || !!edits.timer ||
    !!edits.retime
}

const MAX_RETIME_POINTS = 64

/**
 * Retime points from a request body, in order and starting at 0, or undefined if there are none,
 * they aren't valid, or they leave the whole video at normal speed.
 */
export function parseRetime(input: unknown): RetimePoint[] | undefined {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_RETIME_POINTS) return undefined
  const points: RetimePoint[] = []
  for (const p of input) {
    const { time, speed } = (p ?? {}) as Record<string, unknown>
    if (typeof time !== 'number' || typeof speed !== 'number') return undefined
    if (!Number.isFinite(time) || time < 0 || !(speed >= 0.1 && speed <= 64)) return undefined
    points.push({ time, speed })
  }
  points.sort((a, b) => a.time - b.time)
  if (points[0].time > 0) points.unshift({ time: 0, speed: 1 })
  // Of points at the same time, the last one given stands
  const distinct = points.filter((p, i) => i === points.length - 1 || points[i + 1].time - p.time > 0.001)
  return distinct.some((p) => p.speed !== 1) ? distinct : undefined
}

/** The parts of a video a retime plays at each speed, up to the end of the video */
function retimeSegments(points: RetimePoint[], duration: number) {
  const within = points.filter((p) => p.time < duration)
  let outputStart = 0
  return within.map((p, i) => {
    const end = i + 1 < within.length ? within[i + 1].time : duration
    const segment = { start: p.time, end, speed: p.speed, outputStart }
    outputStart += (end - p.time) / p.speed
    return segment
  })
}

/** Renders an adaptive retime of inputPath to outputPath (mp4): video and audio both change speed */
async function renderRetime(
  inputPath: string,
  outputPath: string,
  points: RetimePoint[],
  videoOptions: string[],
  onProgress?: ProgressCallback,
  signal?: AbortSignal
): Promise<void> {
  const probe = await probeVideo(inputPath)
  const segments = retimeSegments(points, probe.duration)
  if (segments.length === 0) throw new Error('The video has no length to retime')
  const last = segments[segments.length - 1]
  const outputDuration = last.outputStart + (last.end - last.start) / last.speed
  const n = (value: number) => String(Math.round(value * 1e6) / 1e6)

  // Video: each frame's time is mapped through the speeds (T is its time in seconds), then frames
  // are dropped or repeated to hold the original frame rate
  let mapped = ''
  for (let i = segments.length - 1; i >= 0; i--) {
    const s = segments[i]
    const here = `${n(s.outputStart)}+(T-${n(s.start)})/${n(s.speed)}`
    mapped = mapped ? `if(lt(T,${n(s.end)}),${here},${mapped})` : here
  }
  const graph = [`[0:v]setpts=PTS-STARTPTS,setpts='(${mapped})/TB',fps=${n(Math.min(probe.fps, 120))}[v]`]

  // Audio: cut at the same points, each piece played at its speed (pitch kept), joined back up
  if (probe.hasAudio) {
    const pieces = segments.map((_, i) => `[a${i}]`).join('')
    if (segments.length > 1) graph.push(`[0:a]asplit=${segments.length}${pieces}`)
    segments.forEach((s, i) => {
      const source = segments.length > 1 ? `[a${i}]` : '[0:a]'
      const target = segments.length > 1 ? `[b${i}]` : '[a]'
      graph.push(`${source}atrim=start=${n(s.start)}:end=${n(s.end)},asetpts=PTS-STARTPTS,${atempoChain(s.speed).join(',')}${target}`)
    })
    if (segments.length > 1) {
      graph.push(`${segments.map((_, i) => `[b${i}]`).join('')}concat=n=${segments.length}:v=0:a=1[a]`)
    }
  }

  const cmd = ffmpeg(inputPath)
    .complexFilter(graph)
    .outputOptions([
      '-map', '[v]',
      ...(probe.hasAudio ? ['-map', '[a]', '-c:a', 'aac', '-b:a', '128k'] : []),
      ...videoOptions,
      '-movflags', '+faststart',
    ])
  await runCommand(cmd, outputPath, outputDuration, onProgress, signal)
}

/** A timer from a request body, or undefined if there is none or it isn't valid */
export function parseTimer(input: unknown): VideoTimer | undefined {
  if (!input || typeof input !== 'object') return undefined
  const { right, top, fontSize, color } = input as Record<string, unknown>
  if (![right, top, fontSize].every((n) => typeof n === 'number' && Number.isFinite(n))) return undefined
  if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) return undefined
  if ((fontSize as number) < 1 || (fontSize as number) > 4000) return undefined
  return { right: right as number, top: top as number, fontSize: fontSize as number, color }
}

/** A path as a value in an ffmpeg filter description */
const filterPath = (p: string) => `'${p.replace(/\\/g, '/').replace(/:/g, '\\:')}'`

/**
 * The drawtext filter for a timer, and the text file it reads (written here; the caller deletes
 * it). The text is the time in the original video: the frame's time plus timeOffset (what was
 * trimmed off the start). It reads minutes:seconds:hundredths, or seconds:hundredths for a
 * video under a minute, matching formatTimerText in the frontend's VideoTimerBox.
 */
function timerFilter(timer: VideoTimer, timeOffset: number, videoDuration: number, textFile: string): string {
  // Whole hundredths of a second, nudged so a time like 1.01 doesn't fall to 1.00 in floating point
  const hundredths = `floor((t+${timeOffset})*100+0.0001)`
  let text = `%{eif:mod(floor(${hundredths}/100),60):d:2}:%{eif:mod(${hundredths},100):d:2}`
  if (videoDuration >= 60) {
    const minuteDigits = Math.max(2, String(Math.floor(videoDuration / 60)).length)
    text = `%{eif:floor(${hundredths}/6000):d:${minuteDigits}}:${text}`
  }
  // In a file, so the expressions don't need escaping for the filter description
  fs.writeFileSync(textFile, text)
  return [
    `drawtext=fontfile=${filterPath(TIMER_FONT_PATH)}`,
    `textfile=${filterPath(textFile)}`,
    `fontsize=${Math.max(1, Math.round(timer.fontSize))}`,
    `fontcolor=0x${timer.color.slice(1)}`,
    `x=w-text_w-${Math.round(timer.right)}`,
    `y=${Math.round(timer.top)}`,
  ].join(':')
}

/** atempo only supports 0.5-2.0 per filter, so chain filters for extreme speeds */
function atempoChain(speed: number): string[] {
  const filters: string[] = []
  let remaining = speed
  while (remaining > 2.0) {
    filters.push('atempo=2.0')
    remaining /= 2.0
  }
  while (remaining < 0.5) {
    filters.push('atempo=0.5')
    remaining /= 0.5
  }
  filters.push(`atempo=${remaining}`)
  return filters
}

/** Crop filter with H.264-friendly (even) dimensions */
function cropFilter(cropRect: NonNullable<VideoEdits['cropRect']>): string {
  const x = Math.round(cropRect.x)
  const y = Math.round(cropRect.y)
  const width = Math.round(cropRect.width / 2) * 2
  const height = Math.round(cropRect.height / 2) * 2
  return `crop=${width}:${height}:${x}:${y}`
}

export type ProgressCallback = (fraction: number) => void

/** Seconds in an ffmpeg time mark, HH:MM:SS.xx */
function timemarkSeconds(timemark: unknown): number {
  if (typeof timemark !== 'string') return NaN
  const parts = timemark.split(':').map(Number)
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return NaN
  return parts[0] * 3600 + parts[1] * 60 + parts[2]
}

/**
 * Reports an ffmpeg command's progress, as the fraction of outputDuration (seconds of video it
 * will write) written so far.
 */
export function reportProgress(cmd: ffmpeg.FfmpegCommand, outputDuration: number, onProgress?: ProgressCallback): void {
  if (!onProgress || !(outputDuration > 0)) return
  cmd.on('progress', (progress: { timemark?: string }) => {
    const seconds = timemarkSeconds(progress.timemark)
    if (seconds >= 0) onProgress(Math.min(1, seconds / outputDuration))
  })
}

/** Runs an ffmpeg command writing to output. Aborting the signal kills it, and the run fails. */
function runCommand(
  cmd: ffmpeg.FfmpegCommand, output: string, outputDuration = 0, onProgress?: ProgressCallback, signal?: AbortSignal
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Cancelled'))
    const kill = () => cmd.kill('SIGKILL')
    signal?.addEventListener('abort', kill)
    reportProgress(cmd, outputDuration, onProgress)
    cmd.output(output)
      .on('end', () => { signal?.removeEventListener('abort', kill); resolve() })
      .on('error', (err) => { signal?.removeEventListener('abort', kill); reject(err) })
      .run()
  })
}

/**
 * Renders a video's edits (trim, crop, timer, speed, audio removal) from inputPath to outputPath
 * (mp4). intermediatePath is used when trim is combined with a speed change. onProgress is told
 * how far along the whole render is, from 0 to 1. Aborting the signal stops the render (killing
 * ffmpeg) and fails it; the caller removes outputPath and intermediatePath as after any failure.
 */
export async function applyVideoEdits(
  inputPath: string,
  outputPath: string,
  intermediatePath: string,
  edits: VideoEdits,
  onProgress?: ProgressCallback,
  signal?: AbortSignal
): Promise<void> {
  const timerTextFile = `${intermediatePath}.timer.txt`
  try {
    await encodeH264('standard', (videoOptions) =>
      renderVideoEdits(inputPath, outputPath, intermediatePath, timerTextFile, edits, videoOptions, onProgress, signal),
    // A render that was stopped isn't tried again in software
    () => !signal?.aborted)
  } finally {
    fs.rmSync(timerTextFile, { force: true })
  }
}

async function renderVideoEdits(
  inputPath: string,
  outputPath: string,
  intermediatePath: string,
  timerTextFile: string,
  edits: VideoEdits,
  videoOptions: string[],
  onProgress?: ProgressCallback,
  signal?: AbortSignal
): Promise<void> {
  if (edits.retime) {
    return renderRetime(inputPath, outputPath, edits.retime, videoOptions, onProgress, signal)
  }

  const { cropRect, speed, removeAudio, trim, timer } = edits
  const hasTrim = !!trim && (trim.start > 0 || trim.end > 0)
  const effectiveSpeed = speed && speed !== 1 ? speed : null

  // The crop and the timer, in that order: the timer is placed in the cropped frame, and drawn
  // before any speed change so it counts the original video's time. Trimming restarts the frame
  // times at 0, so what was trimmed off the start is added back.
  const frameFilters: string[] = []
  if (cropRect) frameFilters.push(cropFilter(cropRect))
  // The video's length: the timer's format depends on it, and progress is measured against it
  let videoDuration = 0
  if (timer) {
    videoDuration = (await probeVideo(inputPath)).duration
  } else if (onProgress) {
    videoDuration = await probeVideo(inputPath).then((probe) => probe.duration, () => 0)
  }
  const trimmedOff = hasTrim && trim && trim.start > 0 ? trim.start : 0
  if (timer) {
    frameFilters.push(timerFilter(timer, trimmedOff, videoDuration, timerTextFile))
  }
  // How much video is kept, before any speed change
  const keptEnd = hasTrim && trim && trim.end > 0 ? Math.min(trim.end, videoDuration || trim.end) : videoDuration
  const keptDuration = Math.max(0, keptEnd - trimmedOff)

  const applyTrim = (cmd: ffmpeg.FfmpegCommand) => {
    if (!trim) return
    if (trim.start > 0) {
      cmd.inputOptions(['-ss', String(trim.start)])
    }
    if (trim.end > 0) {
      const duration = trim.end - (trim.start || 0)
      if (duration > 0) {
        cmd.inputOptions(['-t', String(duration)])
      }
    }
  }

  // Use multi-pass approach when we have trim combined with crop or speed
  // This avoids synchronization issues between input seeking and video filters
  // Pass 1: crop + trim -> intermediate file (or output if no speed)
  // Pass 2: speed change -> output file (only if speed is needed)
  const needsTrimPass = hasTrim && (effectiveSpeed || cropRect)
  const needsSpeedPass = hasTrim && effectiveSpeed

  if (needsTrimPass) {
    // PASS 1: Crop and trim
    // Output to intermediate if we need speed pass, otherwise directly to output
    const cmd = ffmpeg(inputPath)
    applyTrim(cmd)
    if (frameFilters.length > 0) {
      cmd.videoFilter(frameFilters)
    }
    cmd.outputOptions([...videoOptions, '-movflags', '+faststart'])
    if (removeAudio) {
      cmd.noAudio()
    } else {
      cmd.outputOptions(['-c:a', 'aac', '-b:a', '128k'])
    }
    // The first of two passes counts as the first half
    const passes = needsSpeedPass ? 2 : 1
    await runCommand(cmd, needsSpeedPass ? intermediatePath : outputPath, keptDuration,
      onProgress && ((fraction) => onProgress(fraction / passes)), signal)

    // PASS 2: Apply speed change (only if needed)
    if (needsSpeedPass && effectiveSpeed) {
      const cmd2 = ffmpeg(intermediatePath)
      cmd2.videoFilter([`setpts=PTS/${effectiveSpeed}`])
      if (!removeAudio) {
        cmd2.audioFilter(atempoChain(effectiveSpeed))
        cmd2.outputOptions(['-c:a', 'aac', '-b:a', '128k'])
      } else {
        cmd2.noAudio()
      }
      cmd2.outputOptions([...videoOptions, '-movflags', '+faststart'])
      await runCommand(cmd2, outputPath, keptDuration / effectiveSpeed,
        onProgress && ((fraction) => onProgress(0.5 + fraction / 2)), signal)
    }
    return
  }

  // Single pass: no trim, or no speed change
  const videoFilters: string[] = [...frameFilters]
  const audioFilters: string[] = []
  if (effectiveSpeed) {
    videoFilters.push(`setpts=PTS/${effectiveSpeed}`)
    audioFilters.push(...atempoChain(effectiveSpeed))
  }

  const cmd = ffmpeg(inputPath)
  // Apply trim as input options for efficiency (seeks before decoding)
  if (hasTrim) applyTrim(cmd)
  if (videoFilters.length > 0) {
    cmd.videoFilter(videoFilters)
  }
  cmd.outputOptions([...videoOptions, '-movflags', '+faststart'])

  // Handle audio: remove, re-encode for speed change, or copy
  if (removeAudio) {
    cmd.noAudio()
  } else if (audioFilters.length > 0 || hasTrim) {
    if (audioFilters.length > 0) {
      cmd.audioFilter(audioFilters)
    }
    cmd.outputOptions(['-c:a', 'aac', '-b:a', '128k'])
  } else {
    cmd.outputOptions(['-c:a', 'copy'])
  }
  await runCommand(cmd, outputPath, keptDuration / (effectiveSpeed ?? 1), onProgress, signal)
}

export interface VideoProbe {
  width: number
  height: number
  duration: number
  fps: number
  hasAudio: boolean
}

function parseFrameRate(rate: string | undefined): number | null {
  if (!rate) return null
  const [num, den] = rate.split('/').map(Number)
  const fps = den ? num / den : num
  return Number.isFinite(fps) && fps > 0 ? fps : null
}

export function probeVideo(filePath: string): Promise<VideoProbe> {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(filePath, (err, metadata) => {
      if (err) return reject(err)
      const video = metadata.streams.find((s) => s.codec_type === 'video')
      if (!video?.width || !video?.height) {
        return reject(new Error('Could not determine video dimensions'))
      }
      const duration = Number(metadata.format.duration ?? video.duration)
      resolve({
        width: video.width,
        height: video.height,
        duration: Number.isFinite(duration) ? duration : 0,
        fps: parseFrameRate(video.avg_frame_rate) ?? parseFrameRate(video.r_frame_rate) ?? 30,
        hasAudio: metadata.streams.some((s) => s.codec_type === 'audio'),
      })
    })
  })
}

/** Scales a video to exactly width×height (even dimensions for H.264). Audio is copied. */
export async function resizeVideo(
  inputPath: string, outputPath: string, width: number, height: number, nearest: boolean,
  onProgress?: ProgressCallback, signal?: AbortSignal
): Promise<void> {
  // Only needed to tell how far along the encode is
  const duration = onProgress ? await probeVideo(inputPath).then((probe) => probe.duration, () => 0) : 0
  await encodeH264('high', (videoOptions) => {
    const cmd = ffmpeg(inputPath)
      .videoFilter([`scale=${width}:${height}:flags=${nearest ? 'neighbor' : 'lanczos'}`, 'setsar=1'])
      .outputOptions([...videoOptions, '-movflags', '+faststart', '-c:a', 'copy'])
    return runCommand(cmd, outputPath, duration, onProgress, signal)
  }, () => !signal?.aborted)
}

export type ClipTransition = 'cut' | 'crossfade' | 'dip'

export interface ConcatClip {
  path: string
  probe: VideoProbe
}

/**
 * Builds the ffmpeg filter graph that appends clips with transitions between them.
 * Every clip is scaled to fit width×height (uniformly, up or down) and letterboxed with black.
 * Clips without audio get silence so audio stays continuous. Returns the graph, the output stream
 * labels, and the resulting duration.
 */
export function buildConcatFilterGraph(
  clips: ConcatClip[],
  transitions: ClipTransition[],
  transitionDuration: number,
  width: number,
  height: number,
  fps: number,
  scaleFlags: string
): { graph: string; outputs: string[]; duration: number } {
  const anyAudio = clips.some((c) => c.probe.hasAudio)
  const parts: string[] = []

  clips.forEach((clip, i) => {
    const d = clip.probe.duration
    parts.push(
      `[${i}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=${scaleFlags},` +
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=${fps},format=yuv420p,` +
      `trim=duration=${d},setpts=PTS-STARTPTS[v${i}]`
    )
    if (anyAudio) {
      parts.push(clip.probe.hasAudio
        ? `[${i}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${d},asetpts=PTS-STARTPTS[a${i}]`
        : `anullsrc=r=48000:cl=stereo,atrim=duration=${d},asetpts=PTS-STARTPTS[a${i}]`)
    }
  })

  let vCur = 'v0'
  let aCur = 'a0'
  let length = clips[0].probe.duration
  for (let i = 1; i < clips.length; i++) {
    const vNext = `vx${i}`
    const aNext = `ax${i}`
    const d = clips[i].probe.duration
    const transition = transitions[i - 1] ?? 'cut'
    // A transition can't be longer than half of either clip
    const t = Math.min(transitionDuration, length / 2, d / 2)
    if (transition === 'cut' || t < 0.04) {
      parts.push(`[${vCur}][v${i}]concat=n=2:v=1:a=0[${vNext}]`)
      if (anyAudio) parts.push(`[${aCur}][a${i}]concat=n=2:v=0:a=1[${aNext}]`)
      length += d
    } else {
      const xfade = transition === 'dip' ? 'fadeblack' : 'fade'
      parts.push(`[${vCur}][v${i}]xfade=transition=${xfade}:duration=${t}:offset=${length - t}[${vNext}]`)
      if (anyAudio) parts.push(`[${aCur}][a${i}]acrossfade=d=${t}[${aNext}]`)
      length += d - t
    }
    vCur = vNext
    aCur = aNext
  }

  return { graph: parts.join(';'), outputs: anyAudio ? [vCur, aCur] : [vCur], duration: length }
}
