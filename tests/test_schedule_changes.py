from datetime import date
import unittest

from scripts.update_schedule import compare_day, schedule_changes


def lesson(slot, start, *entries, changed=False):
    return {
        "slot": slot,
        "number": slot,
        "start": start,
        "end": start + 2400,
        "changed": changed,
        "entries": entries,
    }


def entry(subject, group=None, room="", teacher="", cancelled=False):
    return dict(subject=subject, group=group, room=room, teacher=teacher, cancelled=cancelled)


def day(*lessons):
    return {"holiday": False, "lessons": lessons}


class ScheduleChangeTests(unittest.TestCase):
    today = date(2026, 12, 3)

    def test_one_notice_for_moved_lesson_and_room(self):
        old = day(lesson(1, 47_400, entry("Английский", "2 группа", "301"),
                         entry("Английский", "1 группа", "201")))
        new = day(lesson(1, 47_400, entry("Английский", "1 группа", "201")),
                  lesson(2, 50_700, entry("Английский", "2 группа", "302")))
        [(before, after)] = compare_day(old, new)
        self.assertEqual((before["slot"], after["slot"]), (1, 2))
        self.assertEqual((before["room"], after["room"]), ("301", "302"))
        self.assertEqual((before["start"], after["start"]), (47_400, 50_700))

    def test_cancellation_replaces_lesson_without_duplicate_removal(self):
        old = day(lesson(1, 47_400, entry("Алгебра")))
        new = day(lesson(1, 47_400, entry("Алгебра", cancelled=True), changed=True))
        [(before, after)] = compare_day(old, new)
        self.assertFalse(before["cancelled"])
        self.assertTrue(after["cancelled"])

    def test_missing_group_placeholder_and_changed_flag_do_not_create_changes(self):
        old = day(lesson(1, 47_400, entry("История", "1 группа")))
        new = day(lesson(1, 47_400, entry("История", "1 группа"),
                         entry("Нет урока", "2 группа", cancelled=True), changed=True))
        self.assertEqual(compare_day(old, new), [])

    def test_ambiguous_repeated_subject_is_not_guessed_as_moved(self):
        old = day(lesson(1, 47_400, entry("Алгебра")), lesson(2, 50_700, entry("Алгебра")))
        new = day(lesson(3, 54_000, entry("Алгебра")), lesson(4, 57_300, entry("Алгебра")))
        changes = compare_day(old, new)
        self.assertEqual(len(changes), 4)
        self.assertTrue(all(bool(before) ^ bool(after) for before, after in changes))

    def test_overlap_new_week_and_notice_retention(self):
        old, new = day(lesson(1, 47_400, entry("Алгебра", room="301"))), day(
            lesson(1, 47_400, entry("Алгебра", room="302")))
        first = {"days": {"2026-12-03": old, "2026-12-04": old}}
        second = {"2026-12-03": new, "2026-12-07": old}
        [change] = schedule_changes(first, second, self.today)
        self.assertEqual(change["date"], "2026-12-03")
        self.assertEqual(change["after"]["room"], "302")
        previous = {"days": second, "changes": [change]}
        self.assertEqual(schedule_changes(previous, second, self.today), [change])
        self.assertEqual(schedule_changes(previous, second, date(2026, 12, 11)), [])
        [replaced] = schedule_changes(previous, {"2026-12-03": old}, self.today)
        self.assertEqual(replaced["before"]["room"], "302")
        self.assertEqual(replaced["after"]["room"], "301")

    def test_unrelated_change_does_not_erase_notice_for_same_day(self):
        first = day(lesson(1, 47_400, entry("Алгебра", room="301")),
                    lesson(2, 50_700, entry("История", room="201")))
        second = day(lesson(1, 47_400, entry("Алгебра", room="302")),
                     lesson(2, 50_700, entry("История", room="201")))
        third = day(lesson(1, 47_400, entry("Алгебра", room="302")),
                    lesson(2, 50_700, entry("История", room="202")))
        day_key = "2026-12-03"
        log = schedule_changes({"days": {day_key: first}}, {day_key: second}, self.today)
        log = schedule_changes({"days": {day_key: second}, "changes": log}, {day_key: third}, self.today)
        self.assertEqual([change["after"]["room"] for change in log], ["202", "302"])


if __name__ == "__main__":
    unittest.main()
