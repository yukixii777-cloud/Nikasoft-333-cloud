/* Calendar and timeline operations use civil dates in the school's timezone. */
(function (root) {
  "use strict";
  var zone = "Asia/Yekaterinburg";
  var clockFormatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false
  });

  function schoolClock(now) {
    var parts = {};
    clockFormatter.formatToParts(now).forEach(function (part) { parts[part.type] = part.value; });
    return {
      date: parts.year + "-" + parts.month + "-" + parts.day,
      seconds: (Number(parts.hour) % 24) * 3600 + Number(parts.minute) * 60 + Number(parts.second)
    };
  }

  function civilDate(key) {
    return new Date(key + "T12:00:00Z");
  }

  function addDays(key, offset) {
    var date = civilDate(key);
    date.setUTCDate(date.getUTCDate() + offset);
    return date.toISOString().slice(0, 10);
  }

  function weekStart(key) {
    return addDays(key, 1 - (civilDate(key).getUTCDay() || 7));
  }

  function showGroups(lesson, group) {
    return lesson.entries.filter(function (entry) {
      return !entry.group || group === "all" || entry.group === group;
    });
  }

  function lessonsFor(data, key, group, includeCancelled) {
    if (!data.days[key]) return [];
    return data.days[key].lessons.slice().sort(function (a, b) {
      return a.start - b.start || a.slot - b.slot;
    }).map(function (lesson, index) {
      return Object.assign({}, lesson, { number: index + 1, entries: showGroups(lesson, group) });
    }).filter(function (lesson) {
      return lesson.entries.some(function (entry) { return includeCancelled || !entry.cancelled; });
    });
  }

  function timeline(data, clock, group) {
    var today = lessonsFor(data, clock.date, group, false);
    if (!today.length) {
      var future = Object.keys(data.days).sort().find(function (date) {
        return date > clock.date && lessonsFor(data, date, group, false).length > 0;
      });
      return {
        mode: future ? "future" : "empty", date: future || clock.date,
        upcoming: future ? lessonsFor(data, future, group, false) : []
      };
    }
    var index = today.findIndex(function (lesson) { return clock.seconds < lesson.end; });
    if (index < 0) return { mode: "done", date: clock.date, upcoming: [], total: today.length };
    var lesson = today[index];
    var mode = clock.seconds >= lesson.start ? "live" : index ? "break" : "before";
    return {
      mode: mode, date: clock.date, lesson: lesson, upcoming: today.slice(index + 1),
      deadline: mode === "live" ? lesson.end : lesson.start
    };
  }

  function validDayKey(key) {
    if (typeof key !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
    var date = civilDate(key);
    return Number.isFinite(+date) && date.toISOString().slice(0, 10) === key;
  }

  function validEntry(entry) {
    return entry && typeof entry.subject === "string" &&
      (entry.group == null || typeof entry.group === "string") &&
      typeof entry.teacher === "string" && typeof entry.room === "string" &&
      typeof entry.cancelled === "boolean";
  }

  function validInterval(row) {
    return row && Number.isInteger(row.slot) && Number.isInteger(row.start) &&
      Number.isInteger(row.end) && row.start >= 0 && row.start < row.end && row.end <= 86400;
  }

  function validChange(change) {
    return change && validDayKey(change.date) && (change.before || change.after) &&
      [change.before, change.after].every(function (row) {
        return row === null || (validEntry(row) && validInterval(row));
      });
  }

  function validSnapshot(data) {
    return data && data.version === 1 && data.className === "7 «И»" && data.timeZone === zone &&
      typeof data.updatedAt === "string" && Number.isFinite(Date.parse(data.updatedAt)) &&
      (data.publishedAt == null || (typeof data.publishedAt === "string" && Number.isFinite(Date.parse(data.publishedAt)))) &&
      (data.changes === undefined || (Array.isArray(data.changes) && data.changes.every(validChange))) &&
      data.days && typeof data.days === "object" && !Array.isArray(data.days) && Object.keys(data.days).length > 0 &&
      Object.keys(data.days).every(function (key) {
        var day = data.days[key];
        return validDayKey(key) && day && typeof day.holiday === "boolean" &&
          Array.isArray(day.lessons) && day.lessons.every(function (lesson) {
            return validInterval(lesson) && Number.isInteger(lesson.number) &&
              Array.isArray(lesson.entries) && lesson.entries.length > 0 && lesson.entries.every(validEntry);
          });
      });
  }

  function dayText(data, date, group, title) {
    var header = data.className + (group === "all" ? "" : " · " + group) + " · " + title;
    return [header].concat(lessonsFor(data, date, group, true).map(function (lesson) {
      function time(seconds) {
        return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60]
          .map(function (n) { return String(n).padStart(2, "0"); }).join(":");
      }
      return lesson.number + ". " + time(lesson.start) + "–" + time(lesson.end) + " " +
        lesson.entries.map(function (entry) {
          return (entry.group && group === "all" ? entry.group + ": " : "") + entry.subject +
            (entry.cancelled ? " (отмена)" : entry.room ? ", каб. " + entry.room : "");
        }).join(" / ");
    })).join("\n\n");
  }

  function subjects(lessons) {
    var names = new Set();
    lessons.forEach(function (lesson) {
      lesson.entries.forEach(function (entry) {
        if (!entry.cancelled) names.add(entry.subject);
      });
    });
    return Array.from(names);
  }

  function normalize(value) {
    return value.trim().toLowerCase().replace(/ё/g, "е");
  }

  function search(data, group, query, today) {
    var term = normalize(query);
    var results = [];
    var dates = Object.keys(data.days).sort();
    dates = dates.filter(function (date) { return date >= today; })
      .concat(dates.filter(function (date) { return date < today; }).reverse());
    for (var date of dates) {
      for (var lesson of lessonsFor(data, date, group, false)) {
        for (var entry of lesson.entries) {
          if (!entry.cancelled && normalize([entry.subject, entry.teacher, entry.room].join(" ")).includes(term)) {
            results.push({ date: date, start: lesson.start, entry: entry });
            if (results.length === 30) return results;
          }
        }
      }
    }
    return results;
  }

  function nextDue(data, group, subject, today) {
    return Object.keys(data.days).sort().find(function (date) {
      return date > today && subjects(lessonsFor(data, date, group, false)).some(function (name) {
        return normalize(name) === normalize(subject);
      });
    });
  }

  var api = { nextDue: nextDue, search: search, subjects: subjects, dayText: dayText, zone: zone, schoolClock: schoolClock, civilDate: civilDate, addDays: addDays,
    weekStart: weekStart, lessonsFor: lessonsFor, timeline: timeline, validSnapshot: validSnapshot };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Schedule = api;
}(this));
