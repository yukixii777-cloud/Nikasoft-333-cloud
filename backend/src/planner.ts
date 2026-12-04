import { addDays, CLASS, clockText, GROUPS, schoolClock, type Group, type Kind, type Payload } from "./model";
import type { Day, Days, Entry, Lesson } from "./nikasoft";

export type Event = {
  key: string; kind: Kind; group: Group; day: string; payload: Payload; expires: number;
  setting?: number | string;
};

function shown(day: Day | undefined, group: Group, active: boolean): Lesson[] {
  return (day?.lessons ?? []).flatMap(lesson => {
    const entries = lesson.entries.filter(row =>
      (!row.group || group === "all" || group === row.group) && (!active || !row.cancelled));
    return entries.length ? [{ ...lesson, entries }] : [];
  });
}

function label(lesson: Lesson): string {
  return [...new Set(lesson.entries.map(row => row.room ? row.subject + " (каб. " + row.room + ")" : row.subject))].join(" / ");
}

function event(group: Group, day: string, kind: Kind, suffix: string, expires: number, title: string, body: string, setting?: number | string): Event {
  const key = kind + ":" + day + ":" + suffix;
  return { key, kind, group, day, expires, setting,
    payload: { title, body: CLASS + " · " + body.slice(0, 330), route: "#week=" + day, tag: key } };
}

export function timedEvents(days: Days, minuteEpoch: number): Event[] {
  const {day, minute} = schoolClock(minuteEpoch);
  const tomorrow = addDays(day, 1);
  const result: Event[] = [];
  for (const group of GROUPS) {
    const todayLessons = shown(days[day], group, true);
    const tomorrowLessons = shown(days[tomorrow], group, true);
    for (const [date, offset, lessons] of [[day, 0, todayLessons], [tomorrow, 1440, tomorrowLessons]] as const) {
      for (const [index, lesson] of lessons.entries()) {
        const lead = offset + lesson.start / 60 - minute;
        if ([1, 5, 10, 15, 30].includes(lead)) {
          const unit = lead === 1 ? "минуту" : "минут";
          const interval = clockText(lesson.start / 60) + "–" + clockText(lesson.end / 60);
          result.push(event(group, date, "reminder", lesson.slot + ":" + lesson.start,
            minuteEpoch + lead * 60, "Скоро урок", label(lesson) + " · через " + lead + " " + unit + ". " + interval, lead));
        }
        if (offset + lesson.end / 60 === minute) {
          const next = lessons[index + 1];
          result.push(event(group, date, "end", lesson.slot + ":" + lesson.end, minuteEpoch + 120, "Урок закончился",
            next ? "Далее " + label(next) + " в " + clockText(next.start / 60) + "." : "На сегодня уроки закончились."));
        }
      }
    }
    for (const [kind, date, lessons, title] of [
      ["morning", day, todayLessons, "Расписание на сегодня"], ["evening", tomorrow, tomorrowLessons, "Расписание на завтра"],
    ] as const) {
      if (!lessons.length) continue;
      const first = lessons[0];
      result.push(event(group, date, kind, "summary", minuteEpoch + 180, title,
        "Уроков: " + lessons.length + ". Первый — " + label(first) + " в " + clockText(first.start / 60) + ".", clockText(minute)));
    }
  }
  return result;
}

type Row = Entry & Pick<Lesson, "slot" | "start" | "end">;
type Pair = [Row | null, Row | null];
function rows(lessons: Lesson[]): Row[] {
  return lessons.flatMap(({slot, start, end, entries}) => entries
    .filter(entry => !(entry.cancelled && entry.subject === "Нет урока"))
    .map(({subject, group, room, teacher, cancelled}) => ({subject, group, room, teacher, cancelled, slot, start, end})));
}

export function compareDay(old: Lesson[], current: Lesson[]): Pair[] {
  const before = rows(old);
  const after = rows(current);
  const pairs: Pair[] = [];
  const exact = (row: Row) => JSON.stringify(row);
  const counts = new Map<string, number>();
  const matched = new Map<string, number>();
  for (const row of after) {
    const key = exact(row);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const unmatchedBefore = before.filter(row => {
    const key = exact(row);
    const used = matched.get(key) ?? 0;
    if (used >= (counts.get(key) ?? 0)) return true;
    matched.set(key, used + 1);
    return false;
  });
  const unmatchedAfter = after.filter(row => {
    const key = exact(row);
    const count = matched.get(key) ?? 0;
    if (!count) return true;
    matched.set(key, count - 1);
    return false;
  });
  const groupSlot = (row: Row) => JSON.stringify([row.group, row.slot]);
  const groupSubject = (row: Row) => JSON.stringify([row.group, row.subject.toLowerCase()]);
  // Prefer exact subject/slot, then a unique move, then a substitution.
  for (const identify of [(row: Row) => groupSlot(row) + groupSubject(row), groupSubject, groupSlot]) {
    for (const row of unmatchedBefore.slice()) {
      const id = identify(row);
      const candidates = unmatchedAfter.filter(other => identify(other) === id);
      if (candidates.length !== 1 || unmatchedBefore.filter(other => identify(other) === id).length !== 1) continue;
      unmatchedBefore.splice(unmatchedBefore.indexOf(row), 1);
      unmatchedAfter.splice(unmatchedAfter.indexOf(candidates[0]), 1);
      pairs.push([row, candidates[0]]);
    }
  }
  return [...pairs, ...unmatchedBefore.map((row): Pair => [row, null]), ...unmatchedAfter.map((row): Pair => [null, row])];
}

function describe(before: Row | null, after: Row | null): string {
  if (after?.cancelled && !before?.cancelled) return after.subject + " · отмена";
  if (before && !before.cancelled && !after) return before.subject + " · убран из расписания";
  if (after && !after.cancelled && (!before || before.cancelled)) return after.subject + " · добавлен в " + clockText(after.start / 60);
  if (!before || !after || after.cancelled) return "";
  if (before.subject !== after.subject) return "Вместо «" + before.subject + "» — «" + after.subject + "»";
  const details: string[] = [];
  if (before.start !== after.start || before.end !== after.end) details.push(clockText(after.start / 60) + "–" + clockText(after.end / 60));
  if (before.slot !== after.slot) details.push("изменился порядок");
  if (before.room !== after.room) details.push(after.room ? "каб. " + after.room : "кабинет убран");
  if (before.teacher !== after.teacher) details.push("сменился учитель");
  return details.length ? after.subject + " · " + details.join(", ") : "";
}

export function changedEvents(before: Days, after: Days, now: number, revision: number): Event[] {
  const {day: today, minute} = schoolClock(now);
  const result: Event[] = [];
  for (const day of Object.keys(after)) {
    if (day < today || !before[day]) continue;
    const label = day.split("-").reverse().join(".");
    const stillRelevant = (seconds: number) => day > today || seconds > minute * 60;
    for (const group of GROUPS) {
      const old = shown(before[day], group, false);
      const next = shown(after[day], group, false);
      const previousLessons = shown(before[day], group, true);
      const explicit = new Set(next.filter(lesson => lesson.explicit_cancel).map(lesson => lesson.slot));
      const explicitDay = (after[day].holiday && !before[day].holiday) ||
        (previousLessons.every(lesson => explicit.has(lesson.slot)) && !shown(after[day], group, true).length);
      if (explicitDay && previousLessons.some(lesson => stillRelevant(lesson.end))) {
        result.push(event(group, day, "cancel", String(revision), now + 240, "Занятия отменены", label));
        continue;
      }
      if (!next.length) continue;
      const changes = new Set(compareDay(old, next)
        .filter(([previous, current]) => stillRelevant((current ?? previous)!.end))
        .map(([previous, current]) => describe(previous, current)).filter(Boolean));
      if (changes.size) result.push(event(group, day, "change", String(revision), now + 240,
        "Расписание изменилось", label + " · " + [...changes].join("; ")));
    }
  }
  return result;
}
