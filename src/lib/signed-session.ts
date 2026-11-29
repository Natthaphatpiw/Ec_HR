const encoder = new TextEncoder();

export type SessionPurpose = "dashboard" | "liff" | "line-login";
export type SessionRole = "owner" | "member" | "liff" | "oauth";

export interface SignedSessionPayload {
  sub: string;
  purpose: SessionPurpose;
  role: SessionRole;
  iat: number;
  exp: number;
  orgId?: string;
  nonce?: string;
  codeVerifier?: string;
  nextPath?: string;
  loginSessionId?: string;
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;

  try {
    const padding = "=".repeat((4 - (value.length % 4)) % 4);
    const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/") + padding);
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}

async function importHmacKey(secret: string, usage: KeyUsage[]): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    usage,
  );
}

export async function createSignedSession(
  input: Omit<SignedSessionPayload, "iat" | "exp"> & { expiresInSeconds: number },
  secret: string,
): Promise<string> {
  if (!secret) throw new Error("A session signing secret is required");

  const now = Math.floor(Date.now() / 1000);
  const payload: SignedSessionPayload = {
    sub: input.sub,
    purpose: input.purpose,
    role: input.role,
    iat: now,
    exp: now + input.expiresInSeconds,
    ...(input.orgId ? { orgId: input.orgId } : {}),
    ...(input.nonce ? { nonce: input.nonce } : {}),
    ...(input.codeVerifier ? { codeVerifier: input.codeVerifier } : {}),
    ...(input.nextPath ? { nextPath: input.nextPath } : {}),
    ...(input.loginSessionId ? { loginSessionId: input.loginSessionId } : {}),
  };
  const encodedPayload = encodeBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(encodedPayload));

  return `${encodedPayload}.${encodeBase64Url(new Uint8Array(signature))}`;
}

export async function verifySignedSession(
  token: string | undefined,
  secret: string,
  expectedPurpose: SessionPurpose,
): Promise<SignedSessionPayload | null> {
  if (!token || !secret || token.length > 4096) return null;

  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encodedPayload, encodedSignature] = parts;
  const signature = decodeBase64Url(encodedSignature);
  const payloadBytes = decodeBase64Url(encodedPayload);
  if (!signature || !payloadBytes) return null;

  try {
    const key = await importHmacKey(secret, ["verify"]);
    const signatureBuffer = Uint8Array.from(signature).buffer;
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      signatureBuffer,
      encoder.encode(encodedPayload),
    );
    if (!valid) return null;

    const payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as Partial<SignedSessionPayload>;
    const now = Math.floor(Date.now() / 1000);
    if (
      typeof payload.sub !== "string" ||
      payload.sub.length === 0 ||
      payload.sub.length > 255 ||
      payload.purpose !== expectedPurpose ||
      !["owner", "member", "liff", "oauth"].includes(payload.role ?? "") ||
      !Number.isInteger(payload.iat) ||
      !Number.isInteger(payload.exp) ||
      (payload.iat as number) > now + 60 ||
      (payload.exp as number) <= now
    ) {
      return null;
    }

    if (payload.purpose === "dashboard" && payload.role !== "owner" && payload.role !== "member") return null;
    if (payload.purpose === "liff" && payload.role !== "liff") return null;
    if (payload.purpose === "line-login" && payload.role !== "oauth") return null;
    if (payload.role === "member" && (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payload.sub) ||
      typeof payload.orgId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payload.orgId)
    )) return null;
    if (payload.loginSessionId !== undefined && (
      payload.role !== "member" || typeof payload.loginSessionId !== "string" || !/^[a-f0-9]{64}$/.test(payload.loginSessionId)
    )) return null;
    if (payload.role === "oauth" && (
      typeof payload.nonce !== "string" || !/^[a-f0-9]{32,64}$/.test(payload.nonce) ||
      typeof payload.codeVerifier !== "string" || !/^[A-Za-z0-9_-]{43,128}$/.test(payload.codeVerifier) ||
      typeof payload.nextPath !== "string" || payload.nextPath.length > 512
    )) return null;

    return payload as SignedSessionPayload;
  } catch {
    return null;
  }
}
