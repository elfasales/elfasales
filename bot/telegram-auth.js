import { createHmac, timingSafeEqual } from "node:crypto";

// Maximum age of a Telegram Mini App authentication payload, not a session cookie.
export const MAX_AUTH_AGE_SECONDS = 24 * 60 * 60;
const CLOCK_SKEW_SECONDS = 60;

export function verifyTelegramUser(initData, token, now = Math.floor(Date.now() / 1000)) {
  if (typeof initData !== "string" || !initData || typeof token !== "string" || !token) return null;
  const params = new URLSearchParams(initData);
  const keys = new Set();
  for (const key of params.keys()) {
    if (keys.has(key)) return null;
    keys.add(key);
  }
  const hash = params.get("hash");
  if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) return null;
  const pairs = [...params.entries()]
    .filter(([key]) => key !== "hash")
    .map(([key, value]) => `${key}=${value}`)
    .sort();
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  const expected = createHmac("sha256", secret).update(pairs.join("\n")).digest();
  if (!timingSafeEqual(expected, Buffer.from(hash, "hex"))) return null;
  const rawDate = params.get("auth_date");
  if (!rawDate || !/^\d+$/.test(rawDate)) return null;
  const authDate = Number(rawDate);
  if (!Number.isSafeInteger(authDate) || authDate <= 0 ||
      authDate > now + CLOCK_SKEW_SECONDS || now - authDate > MAX_AUTH_AGE_SECONDS) return null;
  try {
    const user = JSON.parse(params.get("user") || "null");
    return user && Number.isSafeInteger(user.id) && user.id > 0 ? user : null;
  } catch {
    return null;
  }
}
