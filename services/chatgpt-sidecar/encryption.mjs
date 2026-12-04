import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export function createCredentialEncryption(entry) {
  // The devkit holds its storage lock while it reads or creates this key.
  async function key(create) {
    const saved = await entry.getSecret(AbortSignal.timeout(5000));
    if (saved !== null) {
      if (saved.length !== 32) throw new Error('Invalid credential key');
      return Buffer.from(saved);
    }
    if (!create) throw new Error('Credential key unavailable');
    const generated = randomBytes(32);
    await entry.setSecret(generated, AbortSignal.timeout(5000));
    return generated;
  }

  return {
    id: 'wren-keychain-aes256gcm-v1',
    async isAvailable() {
      try {
        await entry.getSecret(AbortSignal.timeout(5000));
        return true;
      } catch {
        return false;
      }
    },
    async encrypt(plaintext) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', await key(true), iv);
      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
    },
    async decrypt(ciphertext) {
      const bytes = Buffer.from(ciphertext);
      if (bytes.length < 28) throw new Error('Invalid encrypted credentials');
      const decipher = createDecipheriv('aes-256-gcm', await key(false), bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
}
