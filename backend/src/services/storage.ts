import dotenv from 'dotenv'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { randomUUID } from 'crypto'
import * as s3 from './s3.js'
import * as disk from './diskStorage.js'

dotenv.config()

export type StorageMode = 'online' | 'local'

/** A stored file available on disk, e.g. as input for ffmpeg. Call release() when done with it. */
export interface LocalFile {
  path: string
  /** Deletes the file if it's a temporary download; does nothing if it's the stored file itself */
  release: () => void
}

export interface StorageService {
  save(key: string, data: string | Buffer, contentType?: string): Promise<void>
  /** Saves a file from disk without loading it into memory. The file is moved: it's gone afterwards. */
  saveFile(key: string, sourcePath: string, contentType?: string): Promise<void>
  /** A stored file as a file on disk, without loading it into memory; null if there's no such file */
  openAsFile(key: string): Promise<LocalFile | null>
  /** Copies a stored file to another key without loading it into memory; its size, or null if there's no such file */
  copy(sourceKey: string, destKey: string, contentType?: string): Promise<number | null>
  load(key: string): Promise<string | null>
  loadAsBuffer(key: string): Promise<Buffer | null>
  list(prefix: string): Promise<string[]>
  listWithSizes(prefix: string): Promise<Array<{ key: string; size: number }>>
  delete(key: string): Promise<void>
  exists(key: string): Promise<boolean>
  getPublicUrl(key: string): string
}

// Config file path for persisting storage mode (only used when env var not set)
const CONFIG_DIR = process.env.LOCAL_STORAGE_PATH || path.join(os.homedir(), '.gsworkspace')
const CONFIG_FILE = path.join(CONFIG_DIR, '.storage-config.json')

// Check if STORAGE_MODE was explicitly set in environment
// If set, env var is authoritative (for cloud deployments)
// If not set, we can use/persist config file (for local development)
const ENV_STORAGE_MODE = process.env.STORAGE_MODE

// Allow runtime changes to storage mode
let runtimeStorageMode: StorageMode | null = null

// Load persisted storage mode from config file
function loadPersistedStorageMode(): StorageMode | null {
  // Don't load from file if env var is explicitly set
  if (ENV_STORAGE_MODE) {
    return null
  }

  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const data = fs.readFileSync(CONFIG_FILE, 'utf-8')
      const config = JSON.parse(data)
      if (config.storageMode === 'local' || config.storageMode === 'online') {
        console.log(`Loaded persisted storage mode: ${config.storageMode}`)
        return config.storageMode
      }
    }
  } catch (error) {
    console.warn('Failed to load persisted storage mode:', error)
  }
  return null
}

// Persist storage mode to config file
function persistStorageMode(mode: StorageMode): void {
  // Don't persist if env var is set (cloud deployment)
  if (ENV_STORAGE_MODE) {
    console.log(`Storage mode set to ${mode} (not persisted - STORAGE_MODE env var is set)`)
    return
  }

  try {
    // Ensure config directory exists
    if (!fs.existsSync(CONFIG_DIR)) {
      fs.mkdirSync(CONFIG_DIR, { recursive: true })
    }
    fs.writeFileSync(CONFIG_FILE, JSON.stringify({ storageMode: mode }, null, 2))
    console.log(`Storage mode persisted: ${mode}`)
  } catch (error) {
    console.warn('Failed to persist storage mode:', error)
  }
}

// Initialize from persisted config (only if env var not set)
runtimeStorageMode = loadPersistedStorageMode()

export function getStorageMode(): StorageMode {
  if (runtimeStorageMode) {
    return runtimeStorageMode
  }
  const mode = ENV_STORAGE_MODE || 'online'
  if (mode === 'local') {
    return 'local'
  }
  return 'online'
}

export function setStorageMode(mode: StorageMode): void {
  runtimeStorageMode = mode
  persistStorageMode(mode)
}

// S3 storage adapter
const s3Storage: StorageService = {
  async save(key: string, data: string | Buffer, contentType?: string): Promise<void> {
    return s3.saveToS3(key, data, contentType)
  },
  async saveFile(key: string, sourcePath: string, contentType?: string): Promise<void> {
    return s3.saveFileToS3(key, sourcePath, contentType)
  },
  async openAsFile(key: string): Promise<LocalFile | null> {
    // Streamed down to a temp file, which release() deletes
    const file = path.join(getUploadTempDir(), `download-${randomUUID()}${path.extname(key)}`)
    if (!(await s3.downloadFromS3ToFile(key, file))) return null
    return { path: file, release: () => fs.rmSync(file, { force: true }) }
  },
  async copy(sourceKey: string, destKey: string, contentType?: string): Promise<number | null> {
    // Down to a temp file and back up, which works at any size (a single S3 copy stops at 5 GB)
    const file = await this.openAsFile(sourceKey)
    if (!file) return null
    try {
      const { size } = fs.statSync(file.path)
      await s3.saveFileToS3(destKey, file.path, contentType)
      return size
    } finally {
      file.release()
    }
  },
  async load(key: string): Promise<string | null> {
    return s3.loadFromS3(key)
  },
  async loadAsBuffer(key: string): Promise<Buffer | null> {
    // S3 doesn't have a native loadAsBuffer, so load as string and convert
    // For binary files, we need to fetch directly
    const url = s3.getPublicUrl(key)
    try {
      const response = await fetch(url)
      if (!response.ok) {
        if (response.status === 404 || response.status === 403) {
          return null
        }
        throw new Error(`S3 fetch failed: ${response.status}`)
      }
      const arrayBuffer = await response.arrayBuffer()
      return Buffer.from(arrayBuffer)
    } catch {
      return null
    }
  },
  async list(prefix: string): Promise<string[]> {
    return s3.listFromS3(prefix)
  },
  async listWithSizes(prefix: string): Promise<Array<{ key: string; size: number }>> {
    return s3.listFromS3WithSizes(prefix)
  },
  async delete(key: string): Promise<void> {
    return s3.deleteFromS3(key)
  },
  async exists(key: string): Promise<boolean> {
    return s3.existsInS3(key)
  },
  getPublicUrl(key: string): string {
    return s3.getPublicUrl(key)
  },
}

// Disk storage adapter
const diskStorage: StorageService = {
  async save(key: string, data: string | Buffer, contentType?: string): Promise<void> {
    return disk.saveToDisk(key, data, contentType)
  },
  async saveFile(key: string, sourcePath: string): Promise<void> {
    return disk.saveFileToDisk(key, sourcePath)
  },
  async openAsFile(key: string): Promise<LocalFile | null> {
    // The stored file itself: nothing is copied, and there's nothing to clean up
    const file = await disk.findOnDisk(key)
    return file ? { path: file, release: () => {} } : null
  },
  async copy(sourceKey: string, destKey: string): Promise<number | null> {
    return disk.copyOnDisk(sourceKey, destKey)
  },
  async load(key: string): Promise<string | null> {
    return disk.loadFromDisk(key)
  },
  async loadAsBuffer(key: string): Promise<Buffer | null> {
    return disk.loadFromDiskAsBuffer(key)
  },
  async list(prefix: string): Promise<string[]> {
    return disk.listFromDisk(prefix)
  },
  async listWithSizes(prefix: string): Promise<Array<{ key: string; size: number }>> {
    return disk.listFromDiskWithSizes(prefix)
  },
  async delete(key: string): Promise<void> {
    return disk.deleteFromDisk(key)
  },
  async exists(key: string): Promise<boolean> {
    return disk.existsOnDisk(key)
  },
  getPublicUrl(key: string): string {
    return disk.getLocalUrl(key)
  },
}

export function getStorageService(): StorageService {
  const mode = getStorageMode()
  return mode === 'local' ? diskStorage : s3Storage
}

// Convenience functions that use the current storage service
export async function save(
  key: string,
  data: string | Buffer,
  contentType?: string
): Promise<void> {
  return getStorageService().save(key, data, contentType)
}

/** Saves a file from disk without loading it into memory. The file is moved: it's gone afterwards. */
export async function saveFile(
  key: string,
  sourcePath: string,
  contentType?: string
): Promise<void> {
  return getStorageService().saveFile(key, sourcePath, contentType)
}

/**
 * A stored file as a file on disk, without loading it into memory (for ffmpeg and the like). With
 * local storage it's the stored file itself, so treat it as read-only; otherwise a temporary
 * download. Null if there's no such file. Call release() on the result when done with it.
 */
export async function openAsFile(key: string): Promise<LocalFile | null> {
  return getStorageService().openAsFile(key)
}

/** Copies a stored file to another key without loading it into memory. Returns its size, or null if there's no such file. */
export async function copy(sourceKey: string, destKey: string, contentType?: string): Promise<number | null> {
  return getStorageService().copy(sourceKey, destKey, contentType)
}

/** A path for a new temp file that saveFile can then move into storage cheaply */
export function tempFilePath(label: string, ext: string): string {
  return path.join(getUploadTempDir(), `${label}-${randomUUID()}.${ext}`)
}

/**
 * Where uploads are written while they arrive (and transcoded), and other temp files that end up
 * in storage. With local storage it's inside the
 * storage folder, so saving one is a rename rather than a copy; otherwise the system temp folder.
 */
export function getUploadTempDir(): string {
  const dir = getStorageMode() === 'local'
    ? path.join(disk.getStoragePath(), 'temp', 'uploads')
    : path.join(os.tmpdir(), 'gsworkspace-uploads')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** Removes uploads left behind by a server that stopped mid-upload. Call at startup only. */
export function clearUploadTempDir(): void {
  try {
    const dir = getUploadTempDir()
    for (const name of fs.readdirSync(dir)) {
      fs.rmSync(path.join(dir, name), { force: true })
    }
  } catch (error) {
    console.warn('Failed to clear the upload temp folder:', error)
  }
}

export async function load(key: string): Promise<string | null> {
  return getStorageService().load(key)
}

export async function loadAsBuffer(key: string): Promise<Buffer | null> {
  return getStorageService().loadAsBuffer(key)
}

export async function list(prefix: string): Promise<string[]> {
  return getStorageService().list(prefix)
}

export async function listWithSizes(
  prefix: string
): Promise<Array<{ key: string; size: number }>> {
  return getStorageService().listWithSizes(prefix)
}

export async function del(key: string): Promise<void> {
  return getStorageService().delete(key)
}

export async function exists(key: string): Promise<boolean> {
  return getStorageService().exists(key)
}

export function getPublicUrl(key: string): string {
  return getStorageService().getPublicUrl(key)
}
