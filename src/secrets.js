// Encryption at rest for customers' WhatsApp tokens and app secrets (AES-256-GCM).
import crypto from 'node:crypto';
import { getPlatformSetting, setPlatformSetting } from './db.js';

let key;

export async function initSecrets() {
  const fromEnv = process.env.ENCRYPTION_KEY;
  if (fromEnv) {
    key = Buffer.from(fromEnv, 'base64');
    if (key.length !== 32) throw new Error('ENCRYPTION_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32)');
    return;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('ENCRYPTION_KEY is required in production (openssl rand -base64 32)');
  }
  // Development only: keep a generated key in the database.
  let stored = await getPlatformSetting('dev_encryption_key');
  if (!stored) {
    stored = crypto.randomBytes(32).toString('base64');
    await setPlatformSetting('dev_encryption_key', stored);
  }
  key = Buffer.from(stored, 'base64');
  console.warn('[secrets] ENCRYPTION_KEY not set: using a development key stored in the database. Set ENCRYPTION_KEY in production.');
}

export function encrypt(plain) {
  if (plain == null) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
}

export function decrypt(blob) {
  if (!blob) return null;
  const [v, iv, tag, ct] = blob.split(':');
  if (v !== 'v1') throw new Error('Unknown secret format');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64')), decipher.final()]).toString('utf8');
}

export const randomToken = (bytes = 24) => crypto.randomBytes(bytes).toString('base64url');
