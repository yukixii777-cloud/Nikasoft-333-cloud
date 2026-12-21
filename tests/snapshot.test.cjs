const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const page = fs.readFileSync("index.html", "utf8");
const calendar = fs.readFileSync("schedule.js", "utf8");
const { validSnapshot } = vm.runInNewContext(calendar + "\nSchedule;");
const sample = JSON.parse(page.match(/id="embedded-schedule">([\s\S]*?)<\/script>/)[1]);

test("accepts the existing offline schedule", () => {
  assert.ok(validSnapshot(sample));
});

test("rejects malformed dates, lessons and changes before caching", () => {
  for (const edit of [
    snapshot => { snapshot.days["2026-02-31"] = { holiday: true, lessons: [] }; },
    snapshot => { snapshot.days["2026-12-01"] = null; },
    snapshot => { snapshot.days["2026-12-01"].lessons = [null]; },
    snapshot => { snapshot.changes = [{ date: "2026-12-01", before: null, after: {} }]; }
  ]) {
    const snapshot = structuredClone(sample);
    edit(snapshot);
    assert.ok(!validSnapshot(snapshot));
  }
});

test("shared day respects group, cancellation and privacy", () => {
  const { dayText } = vm.runInNewContext(calendar + "\nSchedule;");
  const data = { className: "7 «И»", days: { date: { lessons: [
    { start: 44700, end: 47100, slot: 6, entries: [
      { subject: "Труд", group: "1 группа", teacher: "teacher", room: "3019" },
      { subject: "Основы ИИ", group: "2 группа", cancelled: true, room: "4035" }
    ] }
  ] } } };
  const second = dayText(data, "date", "2 группа", "Пт");
  assert.equal(second, "7 «И» · 2 группа · Пт\n\n1. 12:25–13:05 Основы ИИ (отмена)");
  const both = dayText(data, "date", "all", "Пт");
  assert.match(both, /1 группа: Труд, каб. 3019/);
  assert.match(both, /2 группа: Основы ИИ/);
  assert.doesNotMatch(both, /teacher|4035/);
  data.days.date.lessons.push({ start: 47400, end: 49800, slot: 7, entries: [{ subject: "Физика", room: "3039" }] });
  assert.equal(dayText(data, "date", "all", "Пт"), both + "\n\n2. 13:10–13:50 Физика, каб. 3039");
});

test("planner respects groups, skips cancellations and finds the next school date", () => {
  const { search, nextDue, subjects } = vm.runInNewContext(calendar + "\nSchedule;");
  const rows = [
    { group: "1 группа", subject: "Труд", teacher: "Петров П.П.", room: "12" },
    { group: "2 группа", subject: "История", room: "34" },
    { subject: "Физика", cancelled: true }
  ];
  const lessons = [{ start: 36000, slot: 1, entries: rows }];
  const data = {days: {"2026-12-04": { lessons }, "2026-12-05": { lessons: [] }, "2026-12-07": { lessons }}};
  assert.equal(subjects(lessons.concat(lessons)).join(), "Труд,История");
  assert.equal(nextDue(data, "1 группа", " труд ", "2026-12-04"), "2026-12-07");
  assert.equal(nextDue(data, "2 группа", "Труд", "2026-12-04"), undefined);
  assert.equal(search(data, "all", "физика", "2026-12-04").length, 0);
  assert.equal(search(data, "1 группа", "34", "2026-12-04").length, 0);
  assert.equal(search(data, "all", "петров", "2026-12-06")[0].date, "2026-12-07");
});
