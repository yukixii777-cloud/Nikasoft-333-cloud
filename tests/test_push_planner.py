import unittest
from datetime import datetime, timezone

from push_server.planner import SCHOOL_ZONE, changed_events, timed_events


def lesson(slot=1, start=47400, subject="Физика", room="301", group=None, cancelled=False, explicit=False):
    return {"slot": slot, "start": start, "end": start + 2400, "explicit_cancel": explicit,
            "entries": [{"subject": subject, "room": room, "group": group, "teacher": "", "cancelled": cancelled}]}


def day(*lessons):
    return {"lessons": lessons, "holiday": False}


class PlannerTests(unittest.TestCase):
    key = "2026-12-04"
    now = datetime(2026, 12, 4, 8, 0, tzinfo=SCHOOL_ZONE)
    prefs = {"reminder": True, "end": True, "morning": True, "evening": True,
             "lead": 10, "morningTime": "08:00", "eveningTime": "19:00"}

    def changes(self, before, after, group="all"):
        return list(changed_events({self.key: before}, {self.key: after}, group, self.now, 2))

    def test_change_semantics(self):
        old = day(lesson())
        samples = [
            (day(lesson(subject="Геометрия")), "Вместо"),
            (day(lesson(room="407")), "каб. 407"),
            (day(lesson(2, 50400)), "изменился порядок"),
            (day(lesson(), lesson(2, 50400, "Алгебра")), "добавлен"),
            (day(lesson(cancelled=True), lesson(2, 50400)), "отмена"),
        ]
        for new, phrase in samples:
            with self.subTest(phrase=phrase):
                [(_key, kind, message)] = self.changes(old, new)
                self.assertEqual(kind, "change")
                self.assertIn(phrase, message["body"])
        self.assertEqual(self.changes(old, day(dict(lesson(), changed=True))), [])

    def test_only_explicit_class_cancellation(self):
        old = day(lesson())
        self.assertEqual(self.changes(old, day()), [])
        self.assertEqual(self.changes(old, day(lesson(cancelled=True, explicit=True)))[0][1], "cancel")
        self.assertEqual(list(changed_events({self.key: old}, {}, "all", self.now, 1)), [])
        self.assertEqual(self.changes(old, {"holiday": True, "lessons": []})[0][1], "cancel")

    def test_group_scope_and_timezone(self):
        old = day(lesson(group="2 группа"))
        new = day(lesson(group="2 группа", room="407"))
        self.assertEqual(self.changes(old, new, "1 группа"), [])
        self.assertEqual(len(self.changes(old, new, "2 группа")), 1)
        local_now = datetime(2026, 12, 4, 8, 0, tzinfo=timezone.utc).astimezone(SCHOOL_ZONE)
        timetable = {self.key: new}
        [(key, kind, payload, _expiry)] = timed_events(timetable, "2 группа", self.prefs, local_now)
        self.assertEqual(kind, "reminder")
        self.assertEqual(payload["route"], "#week=2026-12-04")
        self.assertEqual(list(timed_events(timetable, "1 группа", self.prefs, local_now)), [])
        self.assertEqual(list(timed_events(timetable, "2 группа", self.prefs, local_now.replace(minute=8))), [])

    def test_summary_and_end(self):
        timetable = {self.key: day(lesson(), lesson(2, 49800, "Алгебра"))}
        [(key, kind, payload, _expiry)] = timed_events(timetable, "all", self.prefs, self.now)
        self.assertEqual(kind, "morning")
        self.assertIn("Уроков: 2", payload["body"])
        night = self.now.replace(day=3, hour=19)
        [(_, kind, _, _)] = timed_events(timetable, "all", self.prefs, night)
        self.assertEqual(kind, "evening")
        end_clock = self.now.replace(hour=13, minute=50)
        [(_, kind, payload, _)] = timed_events(timetable, "all", self.prefs, end_clock)
        self.assertEqual(kind, "end")
        self.assertIn("Алгебра", payload["body"])
