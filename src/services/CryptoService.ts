export interface WrappedEncryptedPayload {
  encryptedPayloadB64: string;
  encryptedKeyB64: string;
  ivB64: string;
}

function toB64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function fromB64(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), c => c.charCodeAt(0));
}

export const CryptoService = {
  async generateKeyPair(): Promise<CryptoKeyPair> {
    return crypto.subtle.generateKey(
      {
        name: 'RSA-OAEP',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['encrypt', 'decrypt']
    );
  },

  async encryptData(data: string, publicKey: CryptoKey): Promise<WrappedEncryptedPayload> {
    const aesKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const payload = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, new TextEncoder().encode(data));
    const rawAes = await crypto.subtle.exportKey('raw', aesKey);
    const wrapped = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, publicKey, rawAes);

    return {
      encryptedPayloadB64: toB64(new Uint8Array(payload)),
      encryptedKeyB64: toB64(new Uint8Array(wrapped)),
      ivB64: toB64(iv),
    };
  },

  async decryptData(encryptedData: ArrayBuffer, privateKey: CryptoKey, encryptedKey: ArrayBuffer, iv: Uint8Array): Promise<string> {
    const rawAes = await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, privateKey, new Uint8Array(encryptedKey));
    const aesKey = await crypto.subtle.importKey('raw', rawAes, { name: 'AES-GCM' }, false, ['decrypt']);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(iv) }, aesKey, new Uint8Array(encryptedData));
    return new TextDecoder().decode(plain);
  },

  async hashSHA256(data: string): Promise<string> {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  },

  async deriveKeyFromPassphrase(passphrase: string): Promise<CryptoKey> {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode('mcqsmind-sync-salt'), iterations: 120000 },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  },

  fromB64,
  toB64,
};
