"""School-local notification rules, independent of HTTP and storage."""
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from scripts.update_schedule import ZONE, compare_day

SCHOOL_ZONE = ZoneInfo(ZONE)


def for_group(day, group):
    lessons = []
    for lesson in day.get("lessons", []):
        entries = [row for row in lesson["entries"] if not row["group"] or group in ("all", row["group"])]
        if entries:
            lessons.append({**lesson, "entries": entries})
    return {"lessons": lessons}


def active(day, group):
    return [
        {**lesson, "entries": [row for row in lesson["entries"] if not row["cancelled"]]}
        for lesson in for_group(day, group)["lessons"]
        if any(not row["cancelled"] for row in lesson["entries"])
    ]


def clock(seconds):
    return f"{seconds // 3600:02d}:{seconds // 60 % 60:02d}"


def lesson_label(lesson):
    return " / ".join(dict.fromkeys(
        f'{row["subject"]} (каб. {row["room"]})' if row["room"] else row["subject"]
        for row in lesson["entries"]
    ))


def message(title, body, day, tag):
    return {"title": title, "body": "7 «И» · " + body[:330], "route": "#week=" + day, "tag": tag}


def moment(day, seconds):
    return datetime.fromisoformat(day).replace(tzinfo=SCHOOL_ZONE) + timedelta(seconds=seconds)


def timed_events(days, group, prefs, now):
    today = now.date().isoformat()
    tomorrow = (now.date() + timedelta(days=1)).isoformat()

    def due(when):
        return when <= now < when + timedelta(seconds=60)

    for day in (today, tomorrow):
        lessons = active(days.get(day, {}), group)
        for index, lesson in enumerate(lessons):
            slot = lesson["slot"]
            start, end = moment(day, lesson["start"]), moment(day, lesson["end"])
            reminder = start - timedelta(minutes=prefs["lead"])
            if prefs["reminder"] and due(reminder):
                key = f"reminder:{day}:{slot}:{lesson['start']}"
                unit = "минуту" if prefs["lead"] == 1 else "минут"
                body = (f"{lesson_label(lesson)} · через {prefs['lead']} {unit}. "
                        f"{clock(lesson['start'])}–{clock(lesson['end'])}.")
                yield key, "reminder", message("Скоро урок", body, day, key), int(start.timestamp())
            if prefs["end"] and due(end):
                key = f"end:{day}:{slot}:{lesson['end']}"
                following = lessons[index + 1] if index + 1 < len(lessons) else None
                body = (f"Далее {lesson_label(following)} в {clock(following['start'])}."
                        if following else "На сегодня уроки закончились.")
                expiry = end + timedelta(minutes=2)
                if expiry > now:
                    yield key, "end", message("Урок закончился", body, day, key), int(expiry.timestamp())

    for kind, day, title in (("morning", today, "Расписание на сегодня"),
                             ("evening", tomorrow, "Расписание на завтра")):
        if not prefs[kind] or now.strftime("%H:%M") != prefs[kind + "Time"]:
            continue
        lessons = active(days.get(day, {}), group)
        if lessons:
            first = lessons[0]
            key = f"{kind}:{day}"
            body = f"Уроков: {len(lessons)}. Первый — {lesson_label(first)} в {clock(first['start'])}."
            yield key, kind, message(title, body, day, key), int(now.timestamp()) + 240


def describe(before, after):
    if after and after["cancelled"] and (not before or not before["cancelled"]):
        return f'{after["subject"]} · отмена'
    if not after and before and not before["cancelled"]:
        return f'{before["subject"]} · убран из расписания'
    if after and (not before or before["cancelled"]) and not after["cancelled"]:
        return f'{after["subject"]} · добавлен в {clock(after["start"])}'
    if not before or not after or after["cancelled"]:
        return ""
    if before["subject"] != after["subject"]:
        return f'Вместо «{before["subject"]}» — «{after["subject"]}»'
    details = []
    if (before["start"], before["end"]) != (after["start"], after["end"]):
        details.append(f'{clock(after["start"])}–{clock(after["end"])}')
    if before["slot"] != after["slot"]:
        details.append("изменился порядок")
    if before["room"] != after["room"]:
        details.append(f'каб. {after["room"]}' if after["room"] else "кабинет убран")
    if before["teacher"] != after["teacher"]:
        details.append("сменился учитель")
    return f'{after["subject"]} · ' + ", ".join(details) if details else ""


def changed_events(previous, days, group, now, revision):
    horizon = (now.date() + timedelta(days=7)).isoformat()
    today = now.date().isoformat()
    for day in sorted(previous.keys() & days.keys()):
        if not today <= day <= horizon:
            continue
        old, new = for_group(previous[day], group), for_group(days[day], group)
        slots = new["lessons"]
        planned = [lesson for lesson in active(previous[day], group) if moment(day, lesson["end"]) > now]
        # Cancel a full day only when every previously planned slot is explicitly marked.
        explicit = {lesson["slot"] for lesson in slots if lesson.get("explicit_cancel")}
        if planned and explicit.issuperset(lesson["slot"] for lesson in active(previous[day], group)) and not active(days[day], group):
            key = f"cancel:{day}:{revision}"
            yield key, "cancel", message("Занятия отменены", day_label(day), day, key)
            continue
        if not slots and days[day].get("holiday") and planned and not previous[day].get("holiday"):
            key = f"cancel:{day}:{revision}"
            yield key, "cancel", message("Занятия отменены", day_label(day) + " объявлен выходным.", day, key)
            continue
        if not slots:
            continue
        pairs = compare_day(old, new)
        descriptions = dict.fromkeys(
            describe(before, after) for before, after in pairs
            if (after or before) and moment(day, (after or before)["end"]) > now
        )
        descriptions.pop("", None)
        if descriptions:
            key = f"change:{day}:{revision}"
            yield key, "change", message("Расписание изменилось",
                day_label(day) + " · " + "; ".join(descriptions), day, key)


def day_label(day):
    return datetime.fromisoformat(day).strftime("%d.%m.%Y")
