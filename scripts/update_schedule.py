"""Publish only the selected class from the public NikaSoft export."""
import argparse
import json
import re
from datetime import date, datetime, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from zoneinfo import ZoneInfo

SOURCE = "https://raspisanie.nikasoft.ru/52013112.html"
ZONE = "Asia/Yekaterinburg"
CHANGE_RETENTION_DAYS = 7
MAX_CHANGES = 120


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


class SameOriginRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        source, target = urlsplit(req.full_url), urlsplit(newurl)
        if target.scheme != "https" or source.netloc != target.netloc:
            raise URLError("Schedule download redirected outside its HTTPS origin")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def download(url, max_bytes=8 * 1024 * 1024):
    if urlsplit(url).scheme != "https":
        raise ValueError("Schedule downloads require HTTPS")
    request = Request(url, headers={"User-Agent": "SchoolSchedule/1.0", "Cache-Control": "no-cache"})
    with build_opener(SameOriginRedirect()).open(request, timeout=30) as response:
        body = response.read(max_bytes + 1)
    if len(body) > max_bytes:
        raise ValueError("Schedule download exceeds the size limit")
    return body.decode("utf-8-sig")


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
                lessons.append(dict(slot=slot, number=slot, start=start, end=end, changed=changed, explicit_cancel=raw["s"] in ("F", ["F"]), entries=groups))
        # The source keeps absolute numbering on days with lessons before the second shift.
        if export.get("SECOND_RELATIVE") and shift > 1 and all(lesson["slot"] >= shift for lesson in lessons):
            for lesson in lessons:
                lesson["number"] = lesson["slot"] - shift + 1
        days[day.isoformat()] = {"holiday": False, "lessons": sorted(lessons, key=lambda lesson: lesson["start"])}
    if not any(day["lessons"] for day in days.values()):
        raise ValueError("Export contains no lessons for 7И. Keeping the last successful snapshot.")
    return days



def day_entries(day):
    """Project the published day onto fields that can change for a student."""
    rows = []
    for lesson in day.get("lessons", []):
        for entry in lesson["entries"]:
            # NikaSoft uses a cancelled, unnamed row to mean a group has no class.
            if entry.get("cancelled") and entry["subject"] == "Нет урока":
                continue
            rows.append({
                "subject": entry["subject"],
                "group": entry.get("group") or None,
                "room": entry.get("room") or "",
                "teacher": entry.get("teacher") or "",
                "cancelled": bool(entry.get("cancelled")),
                "start": lesson["start"],
                "end": lesson["end"],
                "slot": lesson["slot"],
            })
    return rows


def compare_day(old_day, new_day):
    before, after = day_entries(old_day), day_entries(new_day)
    changes = []

    def same_slot(row):
        return row["slot"], row["group"]

    def same_subject(row):
        return row["subject"].casefold(), row["group"]

    def pair(key):
        # Do not guess transfers when the same key occurs more than once.
        for old in before.copy():
            ident = key(old)
            matches = [row for row in after if key(row) == ident]
            if len(matches) != 1 or sum(key(row) == ident for row in before) != 1:
                continue
            new = matches[0]
            before.remove(old)
            after.remove(new)
            if old != new:
                changes.append((old, new))

    # First reserve equal entries. Then prefer the same subject in its original
    # slot, followed by a unique subject/group move. Only then match substitutions.
    for old in before.copy():
        if old in after:
            before.remove(old)
            after.remove(old)
    pair(lambda row: (same_slot(row), same_subject(row)))
    pair(same_subject)
    pair(same_slot)
    changes.extend((row, None) for row in before)
    changes.extend((None, row) for row in after)
    return changes


def schedule_changes(previous, days, today):
    """Retain recent notices until they are superseded; compare published dates only."""
    previous_days = previous.get("days", {})
    earliest = (today - timedelta(days=CHANGE_RETENTION_DAYS)).isoformat()
    latest = (today + timedelta(days=14)).isoformat()
    fresh = [
        {"date": day, "before": old, "after": new}
        for day in sorted(previous_days.keys() & days.keys())
        if earliest <= day <= latest
        for old, new in compare_day(previous_days[day], days[day])
    ]

    def occupied(change):
        return {(change["date"], row["slot"], row.get("group"))
                for row in (change["before"], change["after"]) if row is not None}

    superseded = set().union(*(occupied(change) for change in fresh))
    existing = previous.get("changes", [])
    if not isinstance(existing, list):
        existing = []
    combined = fresh.copy()
    for change in existing:
        # Older published snapshots did not contain any notices. Reject malformed rows.
        if not isinstance(change, dict):
            continue
        day = change.get("date")
        if not isinstance(day, str) or not earliest <= day <= latest:
            continue
        try:
            slots = occupied(change)
        except (KeyError, TypeError, AttributeError):
            continue
        if slots and not slots & superseded and change not in combined:
            combined.append(change)
    return combined[:MAX_CHANGES]


def find_export():
    link = ExportLink()
    link.feed(download(SOURCE, max_bytes=1024 * 1024))
    if not link.url:
        raise ValueError("Schedule export URL was not found on the school page")
    return link.url


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("public/data/schedule.json"))
    parser.add_argument("--previous-url")
    args = parser.parse_args()
    export_url = find_export()
    export = parse_export(download(export_url))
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
        "changes": schedule_changes(previous, days, datetime.now(ZoneInfo(ZONE)).date()),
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
