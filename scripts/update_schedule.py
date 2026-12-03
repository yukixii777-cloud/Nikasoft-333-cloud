"""Publish only the selected class from the public NikaSoft export."""
import argparse
import json
import re
from datetime import date, datetime, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urljoin, urlsplit
from urllib.request import Request, urlopen

SOURCE = "https://raspisanie.nikasoft.ru/52013112.html"
ZONE = "Asia/Yekaterinburg"


class ExportLink(HTMLParser):
    def __init__(self):
        super().__init__()
        self.url = None

    def handle_starttag(self, tag, attrs):
        if tag != "script":
            return
        url = urljoin(SOURCE, dict(attrs).get("src", ""))
        parts = urlsplit(url)
        if (parts.scheme, parts.netloc) == ("https", "raspisanie.nikasoft.ru") and re.fullmatch(
            r"/static/public/52013112_\d+\.js", parts.path
        ):
            self.url = url


def download(url):
    request = Request(url, headers={"User-Agent": "SchoolSchedule/1.0", "Cache-Control": "no-cache"})
    with urlopen(request, timeout=30) as response:
        return response.read().decode("utf-8-sig")


def parse_export(script):
    assignment = re.search(r"\bvar\s+NIKA\s*=\s*", script)
    if not assignment:
        raise ValueError("NIKA export assignment is missing")
    return json.JSONDecoder().raw_decode(script[assignment.end():])[0]


def school_date(value):
    return datetime.strptime(value, "%d.%m.%Y").date()


def minutes(value):
    hours, minutes = map(int, value.split(":"))
    if not (0 <= hours < 24 and 0 <= minutes < 60):
        raise ValueError(f"Invalid bell time: {value}")
    return 3600 * hours + 60 * minutes


def entries(raw, export):
    codes = raw["s"]
    if codes == "F" or codes == ["F"]:
        return [{"subject": "Урок отменён", "group": None, "teacher": "", "room": "", "cancelled": True}]

    def at(key, index):
        values = raw.get(key, [])
        return values[index] if index < len(values) else None

    result = []
    for index, code in enumerate(codes):
        group = at("g", index)
        if not code and group is None:
            continue
        result.append({
            "subject": export["SUBJECTS"][code].strip() if code else "Нет урока",
            "group": export.get("CLASSGROUPS", {}).get(group),
            "teacher": export.get("TEACHERS", {}).get(at("t", index), "").strip(),
            "room": export.get("ROOMS", {}).get(at("r", index), "").strip(),
            "cancelled": not bool(code),
        })
    return result


def convert(export):
    if export["CITY_NAME"].strip() != "Екатеринбург":
        raise ValueError("School city changed. Verify its timezone before publishing.")
    class_id, = (key for key, name in export["CLASSES"].items()
                 if re.sub(r'[\s«»"\u00a0]+', "", name).upper() == "7И")
    periods = {key: (school_date(p["b"]), school_date(p["e"]))
               for key, p in export["PERIODS"].items()}
    if not periods or any(end < start or (end - start).days > 370 for start, end in periods.values()):
        raise ValueError("Missing or invalid school periods")
    exchange = {school_date(key): value for key, value in export.get("CLASS_EXCHANGE", {}).get(class_id, {}).items()}
    holidays = {school_date(key): value for key, value in export.get("HOLIDAY_TRANSFER", {}).items()}
    days = {}
    dates = set(exchange)
    dates.update(day for day, event in holidays.items() if event.get("period") in periods)
    for start, end in periods.values():
        dates.update(start + timedelta(days=index) for index in range((end - start).days + 1))

    for day in sorted(dates):
        period_id = next((key for key, span in periods.items() if span[0] <= day <= span[1]), None)
        weekday = day.isoweekday()
        week = 0
        holiday = holidays.get(day, {})
        if holiday.get("type") == "vacation":
            days[day.isoformat()] = {"holiday": True, "lessons": []}
            continue
        if export.get("DUALWEEK") and period_id:
            first_monday = export["PERIODS"][period_id].get("fwm")
            if first_monday:
                monday = day - timedelta(days=weekday - 1)
                week = abs((monday - school_date(first_monday)).days) // 7 % 2 + 1
        if holiday.get("type") == "transfer":
            period_id = str(holiday["period"])
            weekday = int(holiday["daynum"])
            week = holiday.get("weeknum") or week

        schedule = export["CLASS_SCHEDULE"].get(period_id, {}).get(class_id, {})
        shift = export.get("CLASS_SHIFT", {}).get(period_id, {}).get(class_id, 1)
        changes = exchange.get(day, {})
        lessons = []
        if weekday <= export["WEEKDAYNUM"] or changes:
            for slot in range(export["FIRSTLESSONNUM"], export["LESSONSINDAY"] + 1):
                key = f"{weekday}{slot:02d}"
                original = schedule.get(key) or (schedule.get(f"{week}{key}") if week else None)
                changed = str(slot) in changes
                raw = changes[str(slot)] if changed else original
                if not raw:
                    continue
                groups = entries(raw, export)
                if not groups:
                    continue
                if (raw["s"] == "F" or raw["s"] == ["F"]) and original:
                    groups = [dict(entry, cancelled=True) for entry in entries(original, export)] or groups
                daily = export.get("LESSON_TIMES_BY_DAY", {}).get(str(weekday), {})
                times = daily.get(str(slot)) or export["LESSON_TIMES"].get(str(slot))
                if not times:
                    raise ValueError(f"Missing bell time for {day} slot {slot}")
                start, end = map(minutes, times)
                if start >= end:
                    raise ValueError(f"Invalid bell interval for {day} slot {slot}")
                lessons.append(dict(slot=slot, number=slot, start=start, end=end, changed=changed, entries=groups))
        # The source keeps absolute numbering on days with lessons before the second shift.
        if export.get("SECOND_RELATIVE") and shift > 1 and all(lesson["slot"] >= shift for lesson in lessons):
            for lesson in lessons:
                lesson["number"] = lesson["slot"] - shift + 1
        days[day.isoformat()] = {"holiday": False, "lessons": sorted(lessons, key=lambda lesson: lesson["start"])}
    if not any(day["lessons"] for day in days.values()):
        raise ValueError("Export contains no lessons for 7И. Keeping the last successful snapshot.")
    return days


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("public/data/schedule.json"))
    parser.add_argument("--previous-url")
    args = parser.parse_args()
    link = ExportLink()
    link.feed(download(SOURCE))
    if not link.url:
        raise ValueError("Schedule export URL was not found on the school page")
    export = parse_export(download(link.url))
    days = convert(export)
    if args.output.exists():
        previous = json.loads(args.output.read_text(encoding="utf-8"))
    else:
        previous = {}
    if args.previous_url:
        try:
            published = json.loads(download(args.previous_url))
        except HTTPError as error:
            if error.code != 404:
                raise
        else:
            if published.get("version") != 1 or published.get("className") != "7 «И»":
                raise ValueError("Invalid previous Pages snapshot")
            previous = published
    first = date.fromisoformat(min(days)) - timedelta(weeks=26)
    archive = {key: value for key, value in previous.get("days", {}).items()
               if first.isoformat() <= key < min(days)}
    archive.update(days)

    snapshot = {
        "version": 1, "className": "7 «И»", "timeZone": ZONE, "source": SOURCE,
        "updatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "publishedAt": iso_export_date(export),
        "days": dict(sorted(archive.items())),
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    temporary = args.output.with_suffix(".tmp")
    temporary.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    temporary.replace(args.output)
    print(f"7И: {len(days)} dates from the source, {len(archive)} dates total")


def iso_export_date(export):
    return f'{school_date(export["EXPORT_DATE"]).isoformat()}T{export["EXPORT_TIME"]}+05:00'


if __name__ == "__main__":
    main()
