import { execFile } from 'child_process'
import ffmpegStatic from 'ffmpeg-static'

/**
 * Which H.264 encoder videos are encoded with: software x264, unless a GPU's hardware encoder is
 * asked for. Software is the default because on a fast CPU it's quicker than a GPU and gives
 * smaller files for the same picture (measured against AMD AMF on a 4K recording); a GPU is worth
 * turning on for a server with a slow CPU.
 *
 * GSWS_VIDEO_ENCODER picks it: "cpu" (the default) uses software, "auto" uses the first hardware
 * encoder that works, and "nvenc", "amf", "qsv" or "videotoolbox" asks for that one. A hardware
 * encoder that doesn't work falls back to software.
 */

/** standard: everyday encodes (uploads, edits). high: results that get re-encoded again later. */
export type EncodeQuality = 'standard' | 'high'

interface HardwareEncoder {
  /** Its name in GSWS_VIDEO_ENCODER */
  id: string
  label: string
  /** ffmpeg output options for the video stream. level is a quality level on x264's CRF scale. */
  options: (level: number) => string[]
}

// Every encoder is given 8-bit 4:2:0 frames: it's all the hardware ones take, and all browsers
// play. Their quality levels aren't the same measure as x264's CRF, just the nearest thing: at
// the same level the picture is close to x264's (a little worse, measured with AMF on a 4K
// recording) and the file somewhat larger. Raising the level to match x264's file size costs
// visible quality, so it's left alone.
// In order of preference: a discrete GPU's encoder before an integrated one's.
const HARDWARE_ENCODERS: HardwareEncoder[] = [
  {
    id: 'nvenc',
    label: 'NVIDIA NVENC',
    options: (q) => ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', String(q), '-b:v', '0', '-pix_fmt', 'yuv420p'],
  },
  {
    id: 'amf',
    label: 'AMD AMF',
    options: (q) => [
      '-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'cqp',
      '-qp_i', String(q), '-qp_p', String(q), '-qp_b', String(q + 2), '-pix_fmt', 'yuv420p',
    ],
  },
  {
    id: 'qsv',
    label: 'Intel Quick Sync',
    options: (q) => ['-c:v', 'h264_qsv', '-preset', 'medium', '-global_quality', String(q), '-pix_fmt', 'nv12'],
  },
  {
    id: 'videotoolbox',
    label: 'Apple VideoToolbox',
    // Its scale runs the other way: 1-100, higher is better
    options: (q) => ['-c:v', 'h264_videotoolbox', '-q:v', String(Math.round(100 - q * 1.75)), '-pix_fmt', 'yuv420p'],
  },
]

const QUALITY: Record<EncodeQuality, { level: number; x264Preset: string }> = {
  standard: { level: 23, x264Preset: 'veryfast' },
  high: { level: 18, x264Preset: 'medium' },
}

function softwareOptions(quality: EncodeQuality): string[] {
  const { level, x264Preset } = QUALITY[quality]
  return ['-c:v', 'libx264', '-preset', x264Preset, '-crf', String(level), '-pix_fmt', 'yuv420p']
}

/** Whether a hardware encoder works here: it's in this ffmpeg, and there's a device and driver for it */
function works(encoder: HardwareEncoder): Promise<boolean> {
  return new Promise((resolve) => {
    if (!ffmpegStatic) return resolve(false)
    const args = [
      '-hide_banner', '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30',
      '-frames:v', '10',
      ...encoder.options(QUALITY.standard.level),
      '-f', 'null', '-',
    ]
    execFile(ffmpegStatic, args, { timeout: 20000, windowsHide: true }, (error) => resolve(!error))
  })
}

async function detect(): Promise<HardwareEncoder | null> {
  const wanted = (process.env.GSWS_VIDEO_ENCODER || 'cpu').trim().toLowerCase()
  if (wanted === 'cpu' || wanted === 'software' || wanted === 'none') {
    console.log('[Video] Encoding with software x264')
    return null
  }
  let candidates = HARDWARE_ENCODERS
  if (wanted !== 'auto') {
    candidates = HARDWARE_ENCODERS.filter((e) => e.id === wanted)
    if (candidates.length === 0) {
      console.warn(`[Video] Unknown GSWS_VIDEO_ENCODER "${wanted}": detecting instead`)
      candidates = HARDWARE_ENCODERS
    }
  }
  for (const encoder of candidates) {
    if (await works(encoder)) {
      console.log(`[Video] Encoding on the GPU with ${encoder.label}`)
      return encoder
    }
  }
  console.log('[Video] No working GPU encoder found: encoding with software x264')
  return null
}

let detected: Promise<HardwareEncoder | null> | null = null

/** Finds the encoder to use (once). Called at startup so the first encode doesn't wait for it. */
export function detectVideoEncoder(): Promise<unknown> {
  if (!detected) detected = detect().catch(() => null)
  return detected
}

/**
 * Runs an H.264 encode, giving it the ffmpeg output options for the video stream. On the GPU
 * where there is one; if that encode fails it's run again in software, since hardware encoders
 * refuse things software takes (very large or very small frames, too many encodes at once), and
 * a failure for any other reason just fails again. shouldRetry can rule the second run out, for
 * an encode that was stopped on purpose.
 */
export async function encodeH264(
  quality: EncodeQuality,
  run: (videoOptions: string[]) => Promise<void>,
  shouldRetry: () => boolean = () => true
): Promise<void> {
  if (!detected) detected = detect().catch(() => null)
  const hardware = await detected
  if (hardware) {
    try {
      return await run(hardware.options(QUALITY[quality].level))
    } catch (error) {
      if (!shouldRetry()) throw error
      const reason = error instanceof Error ? error.message.split('\n')[0] : String(error)
      console.warn(`[Video] ${hardware.label} encode failed (${reason}): encoding again in software`)
    }
  }
  await run(softwareOptions(quality))
}
