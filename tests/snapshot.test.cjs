const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const page = fs.readFileSync("index.html", "utf8");
const calendar = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map(match => match[1]).find(script => script.includes("function validSnapshot("));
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
