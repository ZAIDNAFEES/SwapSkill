import crypto from "crypto";

// Server-only PKCS8 DER/PEM RSA-2048 Private Key loaded strictly from environment variables.
// Never store private keys inside source control or bundled assets.

export interface EncryptedEnvelopeInput {
  v?: number;
  alg?: string;
  encryptedKey: string;
  iv: string;
  ciphertext: string;
  sha256?: string;
}

function getServerPrivateKey(): crypto.KeyObject {
  const envKey = process.env.VERIFICATION_RSA_PRIVATE_KEY?.trim();
  if (!envKey) {
    throw new Error(
      "Server configuration error: VERIFICATION_RSA_PRIVATE_KEY environment variable is not set."
    );
  }

  if (envKey.includes("BEGIN PRIVATE KEY")) {
    return crypto.createPrivateKey({
      key: envKey.replace(/\\n/g, "\n"),
      format: "pem",
    });
  }
  return crypto.createPrivateKey({
    key: Buffer.from(envKey, "base64"),
    format: "der",
    type: "pkcs8",
  });
}

export function decryptVerificationEnvelope(envelope: EncryptedEnvelopeInput): {
  dossier: any;
  integrityVerified: boolean;
} {
  if (!envelope || !envelope.encryptedKey || !envelope.iv || !envelope.ciphertext) {
    throw new Error("Malformed encrypted verification envelope.");
  }

  const privateKey = getServerPrivateKey();

  // 1. Unwrap 256-bit AES session key using RSA-OAEP SHA-256
  const aesKeyBytes = crypto.privateDecrypt(
    {
      key: privateKey,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: "sha256",
    },
    Buffer.from(envelope.encryptedKey, "base64")
  );

  // 2. Web Crypto AES-GCM appends the 16-byte auth tag to the end of ciphertext
  const ivBytes = Buffer.from(envelope.iv, "base64");
  const combined = Buffer.from(envelope.ciphertext, "base64");
  if (combined.length < 17) {
    throw new Error("Invalid AES-GCM ciphertext length.");
  }

  const tagLength = 16;
  const encryptedBytes = combined.subarray(0, combined.length - tagLength);
  const authTag = combined.subarray(combined.length - tagLength);

  const decipher = crypto.createDecipheriv("aes-256-gcm", aesKeyBytes, ivBytes);
  decipher.setAuthTag(authTag);

  const plaintextBuf = Buffer.concat([
    decipher.update(encryptedBytes),
    decipher.final(),
  ]);

  const computedHash = crypto.createHash("sha256").update(plaintextBuf).digest("hex");
  const integrityVerified = envelope.sha256
    ? computedHash.toLowerCase() === envelope.sha256.toLowerCase()
    : true;

  const dossier = JSON.parse(plaintextBuf.toString("utf8"));
  return { dossier, integrityVerified };
}
