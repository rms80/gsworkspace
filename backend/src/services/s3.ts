import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  DeleteObjectCommand,
  HeadObjectCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
} from '@aws-sdk/client-s3'
import * as fs from 'fs'
import { Readable } from 'stream'
import { pipeline } from 'stream/promises'
import dotenv from 'dotenv'

// Ensure env is loaded (may be called before index.ts loads it)
dotenv.config()

const BUCKET_NAME = process.env.S3_BUCKET_NAME || ''
const REGION = process.env.AWS_REGION || 'us-east-1'

const hasCredentials =
  process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY

// Check if a value looks like a placeholder
function isPlaceholder(value: string | undefined): boolean {
  if (!value) return true
  const lower = value.toLowerCase()
  return lower.includes('your_') || lower.includes('your-') ||
         lower === 'xxx' || lower === 'placeholder' ||
         lower.startsWith('your ') || lower.endsWith('_here')
}

// Check if S3 is properly configured for online mode
export function getS3ConfigStatus(): { configured: boolean; message?: string } {
  if (!BUCKET_NAME || isPlaceholder(BUCKET_NAME)) {
    return { configured: false, message: 'S3_BUCKET_NAME not configured' }
  }
  if (!process.env.AWS_ACCESS_KEY_ID || isPlaceholder(process.env.AWS_ACCESS_KEY_ID)) {
    return { configured: false, message: 'AWS_ACCESS_KEY_ID not configured' }
  }
  if (!process.env.AWS_SECRET_ACCESS_KEY || isPlaceholder(process.env.AWS_SECRET_ACCESS_KEY)) {
    return { configured: false, message: 'AWS_SECRET_ACCESS_KEY not configured' }
  }
  return { configured: true }
}

// For authenticated requests, use the SDK
const s3Client = hasCredentials
  ? new S3Client({
      region: REGION,
      credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
      },
    })
  : null

// Build the S3 URL for direct HTTP access
function getS3Url(key: string): string {
  return `https://${BUCKET_NAME}.s3.${REGION}.amazonaws.com/${key}`
}

// Get public URL for an object
export function getPublicUrl(key: string): string {
  return getS3Url(key)
}

export async function saveToS3(
  key: string,
  data: string | Buffer,
  contentType = 'application/json'
): Promise<void> {
  if (s3Client) {
    await s3Client.send(
      new PutObjectCommand({
        Bucket: BUCKET_NAME,
        Key: key,
        Body: data,
        ContentType: contentType,
      })
    )
  } else {
    // Use direct HTTP PUT for public bucket
    const response = await fetch(getS3Url(key), {
      method: 'PUT',
      body: data,
      headers: {
        'Content-Type': contentType,
      },
    })
    if (!response.ok) {
      throw new Error(`S3 PUT failed: ${response.status} ${response.statusText}`)
    }
  }
}

// Files up to this size go up in one request; larger ones in parts of at least this size
const S3_PART_SIZE = 64 * 1024 * 1024
// S3 allows at most this many parts in an upload
const S3_MAX_PARTS = 10000

/**
 * Uploads a file from disk without reading it all into memory, then deletes it. Large files go up
 * as a multipart upload, a part at a time (S3 takes at most 5 GB in a single request).
 */
export async function saveFileToS3(
  key: string,
  sourcePath: string,
  contentType = 'application/octet-stream'
): Promise<void> {
  const { size } = await fs.promises.stat(sourcePath)

  if (!s3Client) {
    // Direct HTTP PUT for a public bucket, streamed from disk (a single request, so 5 GB at most)
    const response = await fetch(getS3Url(key), {
      method: 'PUT',
      body: await fs.openAsBlob(sourcePath),
      headers: { 'Content-Type': contentType },
    })
    if (!response.ok) {
      throw new Error(`S3 PUT failed: ${response.status} ${response.statusText}`)
    }
  } else if (size <= S3_PART_SIZE) {
    await s3Client.send(
      new PutObjectCommand({
        Bucket: BUCKET_NAME,
        Key: key,
        Body: fs.createReadStream(sourcePath),
        ContentLength: size,
        ContentType: contentType,
      })
    )
  } else {
    const partSize = Math.max(S3_PART_SIZE, Math.ceil(size / S3_MAX_PARTS))
    const { UploadId } = await s3Client.send(
      new CreateMultipartUploadCommand({ Bucket: BUCKET_NAME, Key: key, ContentType: contentType })
    )
    const handle = await fs.promises.open(sourcePath, 'r')
    try {
      const parts: Array<{ ETag?: string; PartNumber: number }> = []
      const buffer = Buffer.alloc(partSize)
      for (let offset = 0, partNumber = 1; offset < size; offset += partSize, partNumber++) {
        const length = Math.min(partSize, size - offset)
        let filled = 0
        while (filled < length) {
          const { bytesRead } = await handle.read(buffer, filled, length - filled, offset + filled)
          if (bytesRead === 0) throw new Error(`Unexpected end of file: ${sourcePath}`)
          filled += bytesRead
        }
        const { ETag } = await s3Client.send(
          new UploadPartCommand({
            Bucket: BUCKET_NAME,
            Key: key,
            UploadId,
            PartNumber: partNumber,
            Body: buffer.subarray(0, length),
            ContentLength: length,
          })
        )
        parts.push({ ETag, PartNumber: partNumber })
      }
      await s3Client.send(
        new CompleteMultipartUploadCommand({
          Bucket: BUCKET_NAME,
          Key: key,
          UploadId,
          MultipartUpload: { Parts: parts },
        })
      )
    } catch (error) {
      // Don't leave the parts sent so far stored (and billed) in the bucket
      await s3Client.send(new AbortMultipartUploadCommand({ Bucket: BUCKET_NAME, Key: key, UploadId })).catch(() => {})
      throw error
    } finally {
      await handle.close()
    }
  }

  await fs.promises.unlink(sourcePath)
}

/** Downloads an object to a file without holding it in memory. Returns false if there's no such object. */
export async function downloadFromS3ToFile(key: string, destPath: string): Promise<boolean> {
  // Objects are publicly readable (as loadAsBuffer relies on too)
  const response = await fetch(getS3Url(key))
  if (response.status === 404 || response.status === 403) return false
  if (!response.ok || !response.body) {
    throw new Error(`S3 GET failed: ${response.status} ${response.statusText}`)
  }
  try {
    await pipeline(Readable.fromWeb(response.body as import('stream/web').ReadableStream), fs.createWriteStream(destPath))
  } catch (error) {
    await fs.promises.rm(destPath, { force: true })
    throw error
  }
  return true
}

export async function loadFromS3(key: string): Promise<string | null> {
  if (s3Client) {
    try {
      const response = await s3Client.send(
        new GetObjectCommand({
          Bucket: BUCKET_NAME,
          Key: key,
        })
      )
      return (await response.Body?.transformToString()) ?? null
    } catch (error: unknown) {
      if ((error as { name?: string }).name === 'NoSuchKey') {
        return null
      }
      throw error
    }
  } else {
    // Use direct HTTP GET for public bucket
    const response = await fetch(getS3Url(key))
    if (response.status === 404 || response.status === 403) {
      return null
    }
    if (!response.ok) {
      throw new Error(`S3 GET failed: ${response.status} ${response.statusText}`)
    }
    return await response.text()
  }
}

export async function listFromS3(prefix: string): Promise<string[]> {
  if (s3Client) {
    const response = await s3Client.send(
      new ListObjectsV2Command({
        Bucket: BUCKET_NAME,
        Prefix: prefix,
      })
    )
    return response.Contents?.map((item) => item.Key || '').filter(Boolean) || []
  } else {
    // Use S3 REST API for listing (public bucket)
    const url = `https://${BUCKET_NAME}.s3.${REGION}.amazonaws.com/?list-type=2&prefix=${encodeURIComponent(prefix)}`
    const response = await fetch(url)
    if (!response.ok) {
      throw new Error(`S3 LIST failed: ${response.status} ${response.statusText}`)
    }
    const xml = await response.text()
    // Parse keys from XML response
    const keys: string[] = []
    const keyRegex = /<Key>([^<]+)<\/Key>/g
    let match
    while ((match = keyRegex.exec(xml)) !== null) {
      keys.push(match[1])
    }
    return keys
  }
}

export async function listFromS3WithSizes(prefix: string): Promise<Array<{ key: string; size: number }>> {
  if (s3Client) {
    const response = await s3Client.send(
      new ListObjectsV2Command({
        Bucket: BUCKET_NAME,
        Prefix: prefix,
      })
    )
    return (response.Contents || [])
      .filter((item) => item.Key)
      .map((item) => ({ key: item.Key!, size: item.Size ?? 0 }))
  } else {
    // Use S3 REST API for listing (public bucket)
    const url = `https://${BUCKET_NAME}.s3.${REGION}.amazonaws.com/?list-type=2&prefix=${encodeURIComponent(prefix)}`
    const response = await fetch(url)
    if (!response.ok) {
      throw new Error(`S3 LIST failed: ${response.status} ${response.statusText}`)
    }
    const xml = await response.text()
    // Parse <Contents>…</Contents> blocks, pulling Key and Size from each
    const results: Array<{ key: string; size: number }> = []
    const contentsRegex = /<Contents>([\s\S]*?)<\/Contents>/g
    let block
    while ((block = contentsRegex.exec(xml)) !== null) {
      const keyMatch = /<Key>([^<]+)<\/Key>/.exec(block[1])
      const sizeMatch = /<Size>(\d+)<\/Size>/.exec(block[1])
      if (keyMatch) {
        results.push({ key: keyMatch[1], size: sizeMatch ? parseInt(sizeMatch[1], 10) : 0 })
      }
    }
    return results
  }
}

export async function deleteFromS3(key: string): Promise<void> {
  if (s3Client) {
    await s3Client.send(
      new DeleteObjectCommand({
        Bucket: BUCKET_NAME,
        Key: key,
      })
    )
  } else {
    // Use direct HTTP DELETE for public bucket
    const response = await fetch(getS3Url(key), {
      method: 'DELETE',
    })
    if (!response.ok && response.status !== 404) {
      throw new Error(`S3 DELETE failed: ${response.status} ${response.statusText}`)
    }
  }
}

export async function existsInS3(key: string): Promise<boolean> {
  if (s3Client) {
    try {
      await s3Client.send(
        new HeadObjectCommand({
          Bucket: BUCKET_NAME,
          Key: key,
        })
      )
      return true
    } catch (error: unknown) {
      if ((error as { name?: string }).name === 'NotFound') {
        return false
      }
      throw error
    }
  } else {
    // Use direct HTTP HEAD for public bucket
    const response = await fetch(getS3Url(key), {
      method: 'HEAD',
    })
    return response.ok
  }
}
