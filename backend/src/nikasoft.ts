/* Workers port of scripts/update_schedule.py. Only the public class goes to D1. */
import { addDays, schoolClock, readText } from "./model";

const HOST = "https://raspisanie.nikasoft.ru";
export const SOURCE = HOST + "/52013112.html";
export const CHECK = HOST + "/check/52013112.html";
const EXPORT_PATH = /^\/static\/public\/52013112_\d+\.js$/;

export type Entry = { subject: string; group: string | null; teacher: string; room: string; cancelled: boolean };
export type Lesson = { slot: number; number: number; start: number; end: number; changed: boolean; explicit_cancel: boolean; entries: Entry[] };
export type Day = { holiday: boolean; lessons: Lesson[] };
export type Days = Record<string, Day>;
type Raw = { s: (string | null)[] | "F"; g?: string[]; t?: string[]; r?: string[] };
type Table<T> = Record<string, T>;
type Export = {
  CITY_NAME: string; CLASSES: Table<string>; PERIODS: Table<{ b: string; e: string; fwm?: string }>;
  CLASS_EXCHANGE?: Table<Table<Table<Raw>>>; HOLIDAY_TRANSFER?: Table<{ type: string; period: string | number; daynum: number; weeknum?: number }>;
  DUALWEEK?: boolean; CLASS_SCHEDULE: Table<Table<Table<Raw>>>; CLASS_SHIFT?: Table<Table<number>>;
  SECOND_RELATIVE?: boolean; WEEKDAYNUM: number; FIRSTLESSONNUM: number; LESSONSINDAY: number;
  LESSON_TIMES: Table<string[]>; LESSON_TIMES_BY_DAY?: Table<Table<string[]>>;
  SUBJECTS: Table<string>; CLASSGROUPS?: Table<string>; TEACHERS?: Table<string>; ROOMS?: Table<string>;
};

async function get(url: string, max: number): Promise<string> {
  const response = await fetch(url, { redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(12_000) });
  if (!response.ok) throw new Error("NikaSoft download failed");
  return readText(response, max);
}

export async function findExport(): Promise<string> {
  try {
    // NikaSoft's own automatic update endpoint returns only the latest filename.
    const filename = (await get(CHECK, 256)).trim();
    if (/^52013112_\d+\.js$/.test(filename)) return HOST + "/static/public/" + filename;
  } catch { /* use the exported script link on the official page */ }
  const html = await get(SOURCE, 512 * 1024);
  let found: string | undefined;
  await new HTMLRewriter().on("script[src]", {
    element(element) {
      try {
        const url = new URL(element.getAttribute("src")!, SOURCE);
        if (url.origin === HOST && !url.search && !url.hash && EXPORT_PATH.test(url.pathname)) found = url.href;
      } catch { /* unrelated script */ }
    },
  }).transform(new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } })).arrayBuffer();
  if (!found) throw new Error("NikaSoft export not found");
  return found;
}

export async function downloadExport(url: string, now: number): Promise<Days> {
  return normalize(parseExport(await get(url, 2 * 1024 * 1024)), schoolClock(now).day);
}

export function parseExport(text: string): Export {
  const marker = /\bvar\s+NIKA\s*=\s*/.exec(text);
  if (!marker) throw new Error("Missing NikaSoft assignment");
  const json = text.slice(marker.index + marker[0].length);
  // Published exports end after the assignment. Never evaluate source JavaScript.
  return JSON.parse(json.trimEnd().replace(/;$/, "")) as Export;
}

function iso(value: string): string {
  const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(value);
  if (!match) throw new Error("Invalid date in school export");
  const day = match[3] + "-" + match[2] + "-" + match[1];
  if (addDays(day, 0) !== day) throw new Error("Invalid calendar date");
  return day;
}

function bell(time: string): number {
  if (!/^(?:[01]?[0-9]|2[0-3]):[0-5][0-9]$/.test(time)) throw new Error("Invalid lesson time");
  const [hours, minutes] = time.split(":").map(Number);
  return (hours * 60 + minutes) * 60;
}

function isCancelled(raw: Raw): boolean {
  return raw.s === "F" || (raw.s.length === 1 && raw.s[0] === "F");
}

function entries(raw: Raw, data: Export): Entry[] {
  if (isCancelled(raw)) return [{subject: "Урок отменён", group: null, teacher: "", room: "", cancelled: true}];
  if (!Array.isArray(raw.s) || raw.s.length > 12) throw new Error("Invalid lesson entries");
  return raw.s.flatMap((code, index) => {
    const group = data.CLASSGROUPS?.[raw.g?.[index] ?? ""] ?? null;
    if (raw.g?.[index] != null && !group) throw new Error("Unrecognized NikaSoft group");
    if (!code && !group) return [];
    return [{ subject: code ? data.SUBJECTS[code].trim() : "Нет урока", group,
      teacher: data.TEACHERS?.[raw.t?.[index] ?? ""]?.trim() ?? "",
      room: data.ROOMS?.[raw.r?.[index] ?? ""]?.trim() ?? "", cancelled: !code }];
  });
}

export function normalize(data: Export, today: string): Days {
  const matches = Object.entries(data.CLASSES).filter(([, name]) => name.replace(/[\s«»"]/g, "").toUpperCase() === "7И");
  if (matches.length !== 1 || data.CITY_NAME.trim() !== "Екатеринбург") throw new Error("Unexpected school or class");
  const [[classId]] = matches;
  const periods = Object.entries(data.PERIODS).map(([id, p]) => ({id, begin: iso(p.b), end: iso(p.e), monday: p.fwm ? iso(p.fwm) : null}));
  const weekdayCount = data.WEEKDAYNUM;
  const first = data.FIRSTLESSONNUM;
  const last = data.LESSONSINDAY;
  if (!periods.length || periods.some(p => p.end < p.begin || p.end > addDays(p.begin, 370)) ||
      !Number.isInteger(first) || !Number.isInteger(last) || first < 0 || last < first || last > 30 ||
      !Number.isInteger(weekdayCount) || weekdayCount < 1 || weekdayCount > 7) throw new Error("Unexpected schedule periods or slots");
  const result: Days = {};
  const exchanges = data.CLASS_EXCHANGE?.[classId];
  for (let offset = -1; offset <= 7; offset++) {
    const day = addDays(today, offset);
    const key = day.split("-").reverse().join(".");
    const change = exchanges?.[key];
    const holiday = data.HOLIDAY_TRANSFER?.[key];
    let period = periods.find(p => p.begin <= day && day <= p.end);
    if (!period && !change && !periods.some(p => p.id === String(holiday?.period))) continue;
    if (holiday?.type === "vacation") {
      result[day] = { holiday: true, lessons: [] };
      continue;
    }
    let weekday = new Date(day).getUTCDay() || 7;
    let week = data.DUALWEEK && period?.monday ?
      Math.floor(Math.abs(Date.parse(addDays(day, 1 - weekday)) - Date.parse(period.monday)) / 604_800_000) % 2 + 1 : 0;
    if (holiday?.type === "transfer") {
      period = periods.find(p => p.id === String(holiday.period));
      weekday = Number(holiday.daynum);
      week = holiday.weeknum || week;
    }
    const classes = period ? data.CLASS_SCHEDULE[period.id]?.[classId] : undefined;
    const shift = period ? data.CLASS_SHIFT?.[period.id]?.[classId] ?? 1 : 1;
    const lessons: Lesson[] = [];
    if (weekday <= weekdayCount || change) {
      for (let slot = first; slot <= last; slot++) {
        const index = String(weekday) + String(slot).padStart(2, "0");
        const original = classes?.[index] ?? (week ? classes?.[week + index] : undefined);
        const changed = change && Object.hasOwn(change, slot);
        const raw = changed ? change[slot] : original;
        if (!raw) continue;
        const explicit = isCancelled(raw);
        const rows = explicit && original ? entries(original, data).map(row => ({...row, cancelled: true})) : entries(raw, data);
        if (!rows.length) continue;
        const [start, end] = (data.LESSON_TIMES_BY_DAY?.[weekday]?.[slot] || data.LESSON_TIMES[slot]).map(bell);
        if (!(start < end)) throw new Error("Invalid lesson interval");
        lessons.push({ slot, number: slot, start, end, entries: rows, changed: Boolean(changed), explicit_cancel: explicit });
      }
    }
    if (data.SECOND_RELATIVE && shift > 1 && lessons.every(lesson => lesson.slot >= shift)) {
      for (const lesson of lessons) lesson.number = lesson.slot - shift + 1;
    }
    result[day] = { holiday: false, lessons: lessons.sort((a, b) => a.start - b.start || a.slot - b.slot) };
  }
  if (!Object.values(data.CLASS_SCHEDULE).some(classes => Object.keys(classes[classId] ?? {}).length) &&
      !Object.keys(exchanges ?? {}).length) throw new Error("No schedule for the selected class");
  return result;
}
