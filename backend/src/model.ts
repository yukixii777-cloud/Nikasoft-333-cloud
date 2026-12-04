import type { PushSubscription } from "@block65/webcrypto-web-push";

export const ZONE = "Asia/Yekaterinburg";
export const CLASS = "7 «И»";
export const GROUPS = ["all", "1 группа", "2 группа"] as const;
export type Group = typeof GROUPS[number];
export const KINDS = ["reminder", "change", "end", "morning", "evening", "cancel"] as const;
export type Kind = typeof KINDS[number] | "test";
export type Payload = { title: string; body: string; route: string; tag: string };
export type Env = {
  DB: D1Database;
  API_LIMIT: RateLimit;
  SITE_ORIGIN: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
};

export const DEFAULTS = {
  reminder: true, change: true, end: false, morning: false, evening: false, cancel: true,
  lead: 10, morningTime: "08:00", eveningTime: "19:00", quiet: false, quietStart: "22:00", quietEnd: "07:00",
};
export type Preferences = typeof DEFAULTS;

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected object");
  return value as Record<string, unknown>;
}

export function preferences(input: unknown): Preferences {
  const value = record(input);
  if (Object.keys(value).length !== Object.keys(DEFAULTS).length ||
      [...KINDS, "quiet"].some(key => typeof value[key] !== "boolean") ||
      typeof value.lead !== "number" || ![1, 5, 10, 15, 30].includes(value.lead) ||
      ["morningTime", "eveningTime", "quietStart", "quietEnd"].some(key =>
        typeof value[key] !== "string" || !/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value[key]))) {
    throw new Error("Invalid preferences");
  }
  return Object.fromEntries(Object.keys(DEFAULTS).map(key => [key, value[key]])) as Preferences;
}

const hosts = new Set(["web.push.apple.com", "fcm.googleapis.com", "android.googleapis.com",
  "updates.push.services.mozilla.com", "push.services.mozilla.com"]);

export function providerEndpoint(value: unknown): string {
  if (typeof value !== "string" || value.length > 2048 || !/^https:\/\/[a-z0-9.-]+\//.test(value) ||
      !/^[!-~]+$/.test(value) || value.includes("\\")) throw new Error("Invalid endpoint");
  const url = new URL(value);
  if (url.username || url.password || url.port || url.hash || value.includes("#") || !(
    hosts.has(url.hostname) || /^[a-z0-9-]+\.(?:notify\.windows\.com|push\.apple\.com)$/.test(url.hostname)
  )) throw new Error("Unsupported push provider");
  return url.href;
}

export function decodeKey(key: unknown, size: number): Uint8Array<ArrayBuffer> {
  if (typeof key !== "string" || key.length > 90 || !/^[A-Za-z0-9_-]+={0,2}$/.test(key)) {
    throw new Error("Invalid key");
  }
  const data = Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), char => char.charCodeAt(0));
  if (data.byteLength !== size) throw new Error("Invalid key size");
  return data;
}

export async function subscription(input: unknown): Promise<PushSubscription> {
  const value = record(input);
  const endpoint = providerEndpoint(value.endpoint);
  const keys = record(value.keys);
  const point = decodeKey(keys.p256dh, 65);
  await crypto.subtle.importKey("raw", point, { name: "ECDH", namedCurve: "P-256" }, false, []);
  decodeKey(keys.auth, 16);
  return { endpoint, expirationTime: null, keys: { p256dh: keys.p256dh as string, auth: keys.auth as string } };
}

export async function digest(value: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

export const clockText = (minute: number): string =>
  String(Math.floor(minute / 60)).padStart(2, "0") + ":" + String(minute % 60).padStart(2, "0");

const schoolFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function schoolClock(epoch: number): { day: string; minute: number } {
  const parts = Object.fromEntries(schoolFormatter.formatToParts(epoch * 1000).map(({type, value}) => [type, value]));
  return { day: parts.year + "-" + parts.month + "-" + parts.day, minute: Number(parts.hour) * 60 + Number(parts.minute) };
}

export function addDays(day: string, delta: number): string {
  return new Date(Date.parse(day) + delta * 86_400_000).toISOString().slice(0, 10);
}

export async function readText(response: Response, limit: number): Promise<string> {
  if (Number(response.headers.get("Content-Length")) > limit) throw new Error("Body exceeds limit");
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return text + decoder.decode();
      size += chunk.value.byteLength;
      if (size > limit) throw new Error("Body exceeds limit");
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
