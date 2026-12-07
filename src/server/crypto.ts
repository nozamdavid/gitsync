import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Directory where GitSync stores its database, master key, and other state. */
export function getDataDir(): string {
  return process.env.GITSYNC_DATA_DIR || path.join(process.cwd(), '.gitsync');
}

function getMasterKey(dataDir?: string): Buffer {
  const dir = dataDir ?? getDataDir();
  fs.mkdirSync(dir, { recursive: true });
  const keyPath = path.join(dir, 'master.key');
  try {
    const existing = fs.readFileSync(keyPath);
    if (existing.length === 32) {
      return existing;
    }
    // Wrong-length key file: fall through and regenerate.
  } catch {
    // No key yet: generate one below.
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(keyPath, key, { mode: 0o600 });
  try {
    fs.chmodSync(keyPath, 0o600);
  } catch {
    // chmod can fail on exotic filesystems; best effort only.
  }
  return key;
}

/**
 * Encrypt a JSON-serializable value with AES-256-GCM.
 * Output format: base64(iv[12] || authTag[16] || ciphertext).
 */
export function encryptJson(obj: unknown, dataDir?: string): string {
  const key = getMasterKey(dataDir);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(obj), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64');
}

/** Decrypt a value produced by {@link encryptJson} back into an object. */
export function decryptJson<T>(ciphertext: string, dataDir?: string): T {
  const key = getMasterKey(dataDir);
  const raw = Buffer.from(ciphertext, 'base64');
  if (raw.length < 29) {
    throw new Error('Invalid ciphertext: too short');
  }
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const data = raw.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(data), decipher.final()]);
  return JSON.parse(plaintext.toString('utf8')) as T;
}
