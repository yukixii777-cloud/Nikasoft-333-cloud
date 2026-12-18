(function () {
  "use strict";
  var S = window.Schedule;
  var root = document.documentElement;
  var sections = ["home", "week", "homework", "settings"];
  var titles = { home: "Сегодня", week: "Расписание", homework: "Домашние задания", settings: "Настройки" };
  var settingsKey = "raspisanie-7i-settings";
  var snapshotKey = "raspisanie-7i-snapshot-v1";
  var shortDays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
  var currentScreen = "home";
  var selectedDay = "";
  var linkedDay = "";
  var homeDay = "today";
  var data = null;
  var syncing = false;
  var failed = false;
  var lastRefreshAttempt = 0;
  var refreshMessage = "";
  var homeKey = "";
  var weekKey = "";
  var motionMedia = matchMedia("(prefers-reduced-motion: reduce)");
  var themeMedia = matchMedia("(prefers-color-scheme: dark)");
  var longDate = new Intl.DateTimeFormat("ru-RU", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  var shortDate = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", timeZone: "UTC" });
  var updateDate = new Intl.DateTimeFormat("ru-RU", {
    day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: S.zone
  });

  var drawings = {
    share: '<path d="M12 15V3m-4 4 4-4 4 4M7 10H5v11h14V10h-2"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/>',
    pin: '<path d="M19 10c0 5-7 10-7 10S5 15 5 10a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2"/>',
    person: '<circle cx="12" cy="8" r="3"/><path d="M5 20v-1a7 7 0 0 1 14 0v1"/>',
    coffee: '<path d="M4 10h13v3a6.5 6.5 0 0 1-13 0zm13 1h2a2 2 0 0 1 0 4h-2M3 21h17M8 3v3m5-3v3"/>',
    check: '<path d="m6 12 4 4 8-8"/><circle cx="12" cy="12" r="9"/>',
    left: '<path d="m14 6-6 6 6 6"/>',
    right: '<path d="m10 6 6 6-6 6"/>',
    reload: '<path d="M20 11a8 8 0 1 0-2 6m2-12v6h-6"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18m-13 4h1m3 0h1m3 0h1m-9 3h1m3 0h1"/>',
    book: '<path d="M12 6a9 9 0 0 0-8-2v15a10 10 0 0 1 8 2 10 10 0 0 1 8-2V4a9 9 0 0 0-8 2zm0 0v15"/>',
    math: '<path d="M4 7h6m-3-3v6m7-3h6M4 15l6 6m0-6-6 6m10-5h6m-6 4h6"/>',
    sport: '<circle cx="16" cy="5" r="2"/><path d="m9 8 4 2 3 4h4m-7-4-3 5 4 3v3m-4-6-4 4H3m6-11L5 9l-2 3"/>',
    pen: '<path d="m5 15 10-10 4 4L9 19l-5 1zm8-8 4 4"/>',
    laptop: '<rect x="4" y="5" width="16" height="12" rx="2"/><path d="M2 21h20m-11-3h2"/>',
    globe: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
    language: '<path d="m3 18 5-12 5 12m-8-4h6m4-5h6m-3-2v2m2 0c-.5 4-2 7-5 9m.5-6c1 2.5 2.5 4 5 6"/>',
    atom: '<ellipse cx="12" cy="12" rx="4" ry="9" transform="rotate(45 12 12)"/><ellipse cx="12" cy="12" rx="4" ry="9" transform="rotate(-45 12 12)"/><circle cx="12" cy="12" r=".7"/>',
    palette: '<path d="M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1-3.7 1.5 1.5 0 0 1 1-2.8h2A4 4 0 0 0 21 10c0-4-4-7-9-7Z"/><path d="M7 10h.1m3-3h.1m4 0h.1m4 3h.1"/>',
    landmark: '<path d="m3 9 9-5 9 5M5 10h14m-12 2v6m5-6v6m5-6v6M4 21h16"/>'
  };

  function icon(name, extra) {
    return '<svg class="icon ' + (extra || "") + '" viewBox="0 0 24 24" aria-hidden="true">' + drawings[name] + '</svg>';
  }

  function subjectArt(subject) {
    if (/физ.культ|спорт|офп/i.test(subject)) return ["sport", "mint"];
    if (/алгеб|геомет|мат|виc|вис/i.test(subject) && !/информ/i.test(subject)) return ["math", "sky"];
    if (/информ|html|\bии\b|основы ии|труд/i.test(subject)) return ["laptop", "violet"];
    if (/литерат/i.test(subject)) return ["book", "amber"];
    if (/рус|яз.|орф/i.test(subject) && !/ин-яз/i.test(subject)) return ["pen", "rose"];
    if (/англ|ин-яз/i.test(subject)) return ["language", "sky"];
    if (/геогр/i.test(subject)) return ["globe", "mint"];
    if (/физик|биолог|хим/i.test(subject)) return ["atom", "violet"];
    if (/истор|обществ/i.test(subject)) return ["landmark", "amber"];
    if (/изо|музык/i.test(subject)) return ["palette", "rose"];
    return ["book", "violet"];
  }

  function html(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (char) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char];
    });
  }

  function read(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch (error) { return null; }
  }

  function save(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (error) { /* storage unavailable */ }
  }

  var stored = read(settingsKey) || {};
  var preferences = {
    palette: ["lagoon", "iris", "sunset"].includes(stored.palette) ? stored.palette : "lagoon",
    theme: ["light", "dark", "system"].includes(stored.theme) ? stored.theme : "dark",
    group: ["1 группа", "2 группа", "all"].includes(stored.group) ? stored.group : "all",
    animation: typeof stored.animation === "boolean" ? stored.animation : true
  };
  var weekSection = document.getElementById("calendar-view");
  var homeSection = document.getElementById("home-content");
  var settingsSection = document.getElementById("general-settings");
  var headingDate = document.getElementById("heading-date");
  var notice = document.getElementById("notice");

  var push = window.SchedulePush;
  push.configureGroup(function () { return preferences.group; });

  function themes() {
    root.dataset.palette = preferences.palette;
    root.dataset.theme = preferences.theme;
    root.dataset.group = preferences.group;
    root.dataset.motion = preferences.animation && !motionMedia.matches ? "on" : "off";
    var dark = preferences.theme === "dark" || (preferences.theme === "system" && themeMedia.matches);
    root.dataset.appearance = dark ? "dark" : "light";
    document.querySelector('meta[name="theme-color"]').content = dark ? "#0d1426" : "#eff4ff";
  }

  [themeMedia, motionMedia].forEach(function (media) {
    if (media.addEventListener) media.addEventListener("change", themes);
    else media.addListener(themes);
  });

  function two(n) { return String(n).padStart(2, "0"); }

  function bell(seconds) {
    return two(Math.floor(seconds / 3600)) + ":" + two(Math.floor(seconds / 60) % 60);
  }

  function remaining(seconds) {
    seconds = Math.max(0, seconds);
    var hours = Math.floor(seconds / 3600);
    return (hours ? two(hours) + ":" : "") + two(Math.floor(seconds / 60) % 60) + ":" + two(seconds % 60);
  }

  function range(lesson) { return bell(lesson.start) + "–" + bell(lesson.end); }

  function friendly(key, format) {
    var text = (format || longDate).format(S.civilDate(key));
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  function metadata(entry, hero) {
    var teacher = entry.teacher || (hero ? "Учитель не указан" : "");
    var room = entry.room ? "Каб. " + entry.room : (hero ? "Кабинет не указан" : "");
    return '<div class="metadata">' +
      (teacher ? '<span>' + (hero ? icon("person") : "") + html(teacher) + '</span>' : "") +
      (room ? '<span class="room">' + icon("pin") + html(room) + '</span>' : "") + '</div>';
  }

  function groupRows(entries, hero, titleShowsSubject) {
    return '<div class="group-list' + (entries.length === 2 ? ' group-list--paired' : '') + '">' + entries.map(function (entry) {
      return '<div class="group-row' + (entry.cancelled ? ' cancelled' : '') + '">' +
        (entry.group ? '<span class="group-label">' + html(entry.group) + '</span>' : "") +
        (titleShowsSubject ? '' : '<p class="subject">' + html(entry.subject) + '</p>') +
        (entry.cancelled ? '<span class="group-label">Занятия нет</span>' : metadata(entry, hero)) + '</div>';
    }).join("") + '</div>';
  }

  function cards(lessons, seconds) {
    var lastEnd;
    return '<div class="lesson-list">' + lessons.map(function (lesson) {
      var cancelled = lesson.entries.every(function (entry) { return entry.cancelled; });
      var active = !cancelled && seconds != null && lesson.start <= seconds && seconds < lesson.end;
      var done = !cancelled && seconds != null && lesson.end <= seconds;
      var art = subjectArt(lesson.entries[0].subject);
      var gap = !cancelled && lastEnd && lesson.start > lastEnd ?
        '<div class="break-row">' + icon("coffee") + 'Перемена · ' + Math.round((lesson.start - lastEnd) / 60) + ' мин</div>' : '';
      if (!cancelled) lastEnd = lesson.end;
      return gap + '<article class="lesson glass' + (active ? ' active' : '') +
        (done ? ' completed' : '') + (cancelled ? ' cancelled-lesson' : '') + '">' +
        '<div class="lesson-time"><strong>' + bell(lesson.start) + '</strong><span>–</span>' + bell(lesson.end) + '</div>' +
        '<span class="subject-art ' + art[1] + '">' + icon(art[0]) + '</span>' +
        '<div class="lesson-content"><div class="lesson-info"><span class="lesson-index">' + lesson.number + '-й урок</span>' +
        '</div>' +
        groupRows(lesson.entries, false) +
        (active || lesson.changed || done ? '<div class="tags">' + (active ? '<span>Сейчас</span>' : '') +
          (lesson.changed ? '<span>Изменение</span>' : '') + (done ? '<span>Завершён</span>' : '') + '</div>' : '') +
        '</div></article>';
    }).join("") + '</div>';
  }

  function placeholder(symbol, title, copy, action) {
    return '<div class="empty glass">' + icon(symbol) + '<h2>' + title + '</h2><p>' + copy + '</p>' +
      (action ? '<button class="pill" data-refresh>Обновить</button>' : '') + '</div>';
  }

  function hero(state, seconds) {
    var lesson = state.lesson;
    var active = state.mode === "live";
    var duringBreak = state.mode === "break";
    var lead = active ? "Идёт урок" : duringBreak ? "Перемена" : "До начала занятий";
    var sharedSubject = lesson.entries.every(function (entry) {
      return !entry.cancelled && entry.subject === lesson.entries[0].subject;
    });
    var title = sharedSubject ? html(lesson.entries[0].subject) :
      (duringBreak ? "Следующие уроки по группам" : "Уроки по группам");
    var details = lesson.entries.length > 1 || lesson.entries[0].group ?
      groupRows(lesson.entries, true, sharedSubject) : metadata(lesson.entries[0], true);
    return '<article class="hero" data-state="' + state.mode + '"><div class="hero-orbits" aria-hidden="true"></div>' +
      '<div class="hero-top"><span class="hero-status"><i></i>' + lead + '</span>' +
      (duringBreak ? '<span class="hero-icon">' + icon("coffee") + '</span>' :
        '<span class="school-dial" role="img"><i class="hour-hand"></i><i class="minute-hand"></i></span>') + '</div>' +
      '<div class="hero-text"><p class="hero-index">' + lesson.number + '-й урок <span>·</span> ' + range(lesson) +
      (lesson.changed ? ' <span>·</span> Изменение' : '') + '</p><h2>' + title + '</h2>' + details + '</div>' +
      '<div class="timer-panel"><div class="hero-timer"><span>' + (active ? "До конца урока" : "До начала урока") +
      '</span><strong id="countdown">' + remaining(state.deadline - seconds) + '</strong></div>' +
      '<div class="progress' + (active ? "" : " waiting") + '" aria-hidden="true"><div id="progress-value"></div></div></div></article>';
  }

  function unpublishedDay() {
    return placeholder("calendar", "Школа ещё не выложила расписание",
      "На эту дату пока нет данных. Это не значит, что уроков не будет.");
  }

  function noLessons(day) {
    return placeholder("calendar", "Занятий нет", day.holiday ?
      "В расписании отмечен выходной." : day.lessons.length ?
      "Нет занятий для выбранной группы." : "На этот день уроки не запланированы.");
  }

  function changeText(change) {
    var before = change.before, after = change.after;
    var entry = after && !after.cancelled ? after : before;
    var label = entry.subject + (entry.group ? " (" + entry.group + ")" : "");
    if (!before || before.cancelled) {
      return label + ": добавили, " + range(after) + (after.room ? ", каб. " + after.room : "");
    }
    if (!after || after.cancelled) return label + ": отменили, было " + range(before);
    if (before.subject !== after.subject) {
      return before.subject + " → " + after.subject + (after.group ? " (" + after.group + ")" : "") +
        ", " + range(after) + (after.room ? ", каб. " + after.room : "");
    }
    var edits = [];
    if (before.start !== after.start || before.end !== after.end) edits.push(range(before) + " → " + range(after));
    if (before.room !== after.room) {
      edits.push(before.room && after.room ? "кабинет " + before.room + " → " + after.room :
        after.room ? "каб. " + after.room : "кабинет пока не указан");
    }
    if (before.teacher !== after.teacher) edits.push(after.teacher ? "учитель: " + after.teacher : "учитель пока не указан");
    return edits.length ? label + ": " + edits.join(", ") : "";
  }

  function changeSummary(firstDate) {
    var changes = Array.isArray(data.changes) ? data.changes : [];
    var represented = new Set();
    var lastDate = S.addDays(firstDate, 6);
    var items = changes.filter(function (change) {
      if (!change || !/^\d{4}-\d{2}-\d{2}$/.test(change.date) ||
          change.date < firstDate || change.date > lastDate) return false;
      var entry = change.after || change.before;
      return entry && (!entry.group || preferences.group === "all" || entry.group === preferences.group)
        && ((change.before && !change.before.cancelled) || (change.after && !change.after.cancelled));
    }).map(function (change) {
      var copy = changeText(change);
      if (!copy) return null;
      [change.before, change.after].forEach(function (entry) {
        if (entry) represented.add(change.date + "|" + entry.slot);
      });
      return { date: change.date, slot: (change.after || change.before).slot, copy: copy };
    }).filter(Boolean);

    // School-marked changes can be useful even if no older snapshot is available.
    var publishedDates = Object.keys(data.days).filter(function (date) {
      return date >= firstDate && date <= lastDate;
    });
    publishedDates.forEach(function (date) {
      S.lessonsFor(data, date, preferences.group, true).forEach(function (lesson) {
        if (!lesson.changed || represented.has(date + "|" + lesson.slot)) return;
        var subjects = Array.from(new Set(lesson.entries.map(function (entry) { return entry.subject; })));
        var allCancelled = lesson.entries.every(function (entry) { return entry.cancelled; });
        var what = subjects.join(" / ") + ": " + (allCancelled ? "отмена" : "школа отметила изменение") +
          " · " + range(lesson);
        items.push({ date: date, slot: lesson.slot, copy: what });
      });
    });
    items.sort(function (a, b) { return a.date.localeCompare(b.date) || a.slot - b.slot; });
    items = items.map(function (item) {
      return '<li><time datetime="' + html(item.date) + '">' +
        html(friendly(item.date, shortDate)) + '</time> · ' + html(item.copy) + '</li>';
    });
    if (!items.length) {
      return publishedDates.length ? '<aside class="change-summary change-summary--quiet">' +
        icon("check") + '<p>Школа не опубликовала новых изменений</p></aside>' : "";
    }
    var content = '<ul>' + items.slice(0, 4).join("") + '</ul>';
    if (items.length > 4) content += '<details><summary>Показать ещё (' + (items.length - 4) +
      ')</summary><ul>' + items.slice(4).join("") + '</ul></details>';
    return '<aside class="change-summary glass" aria-labelledby="changes-heading">' +
      '<h2 id="changes-heading">' + icon("calendar") + 'Что поменялось</h2>' + content + '</aside>';
  }

  var desk = document.getElementById("desk-scene");
  var deskMonth = new Intl.DateTimeFormat("ru-RU", { month: "long", timeZone: "UTC" });
  desk.addEventListener("click", function () {
    var next = homeDay === "today" ? "tomorrow" : "today";
    document.querySelector('[data-home-day="' + next + '"]').click();
  });

  function home(clock) {
    var target = homeDay === "tomorrow" ? S.addDays(clock.date, 1) : clock.date;
    if (desk.dataset.dateKey !== target) {
      var date = S.civilDate(target);
      desk.dataset.dateKey = target;
      desk.querySelector(".desk-date").textContent = String(date.getUTCDate());
      desk.querySelector(".desk-month").textContent = deskMonth.format(date);
      desk.querySelectorAll(".desk-marks i").forEach(function (mark, index) {
        mark.classList.toggle("current", index === (date.getUTCDay() + 6) % 7);
      });
    }
    var tomorrow = homeDay === "tomorrow";
    if (desk.hasAttribute("data-tomorrow") !== tomorrow) {
      desk.toggleAttribute("data-tomorrow", tomorrow);
      desk.setAttribute("aria-label", tomorrow ? "Показать расписание на сегодня" : "Показать расписание на завтра");
    }
    var title = document.getElementById("page-title");
    var titleText = homeDay === "tomorrow" ? "Завтра" : "Сегодня";
    if (title.textContent !== titleText) title.textContent = titleText;
    var heading = document.getElementById("heading-date");
    var targetText = friendly(target);
    if (heading.textContent !== targetText) heading.textContent = targetText;
    if (!data) {
      if (!syncing && homeKey !== "missing") {
        homeKey = "missing";
        homeSection.innerHTML = placeholder("calendar", "Расписание недоступно", "Попробуйте обновить данные, когда появится соединение.", true);
      }
      return;
    }
    var day = data.days[target];
    if (homeDay === "tomorrow") {
      var futureKey = [target, homeDay, data.updatedAt, preferences.group].join("|");
      if (homeKey !== futureKey) {
        homeKey = futureKey;
        var tomorrowLessons = S.lessonsFor(data, target, preferences.group, true);
        var tomorrowContent = day ? noLessons(day) : unpublishedDay();
        if (tomorrowLessons.length) {
          var visibleLessons = S.lessonsFor(data, target, preferences.group, false);
          var firstLesson = visibleLessons[0];
          var lastLesson = visibleLessons[visibleLessons.length - 1];
          tomorrowContent = '<div class="day-overview"><span class="day-overview-art">' + icon("calendar") +
            '</span><div><h2>Уроки на завтра</h2><p>' + (firstLesson ? bell(firstLesson.start) + '–' + bell(lastLesson.end) : 'Все уроки отменены') +
            '</p></div><span class="day-overview-count" aria-label="Уроков: ' + visibleLessons.length + '">' +
            visibleLessons.length + '</span></div>' + changeSummary(target) + cards(tomorrowLessons, null);
        } else {
          tomorrowContent += changeSummary(target);
        }
        homeSection.innerHTML = duePanel(target) + tomorrowContent;
      }
      return;
    }
    var state = S.timeline(data, clock, preferences.group);
    var lesson = state.lesson;
    var key = [target, homeDay, data.updatedAt, state.mode, state.date, lesson && lesson.slot, preferences.group].join("|");
    if (homeKey !== key) {
      homeKey = key;
      var next = state.upcoming;
      var content;
      if (!day) content = unpublishedDay();
      else if (lesson) content = hero(state, clock.seconds);
      else if (state.mode === "done") content = placeholder("check", "Учебный день завершён", "Все уроки на сегодня закончились.");
      else content = noLessons(day);
      homeSection.innerHTML = content + duePanel(target) + changeSummary(target) + (next.length ? '<div class="section-title"><h2>' +
        (state.mode === "future" ? "Ближайший учебный день · " + html(friendly(state.date, shortDate)) : "Далее сегодня") + '</h2><span>' +
        next.length + '</span></div>' + cards(next) : '');
    }
    if (!lesson) return;
    var dial = homeSection.querySelector(".school-dial");
    var time = bell(clock.seconds);
    if (dial && dial.dataset.time !== time) {
      var minutes = Math.floor(clock.seconds / 60);
      dial.dataset.time = time;
      dial.setAttribute("aria-label", "Время в Екатеринбурге " + time);
      dial.style.setProperty("--hour-angle", (minutes % 720) / 2 + "deg");
      dial.style.setProperty("--minute-angle", (minutes % 60) * 6 + "deg");
    }
    var countdown = document.getElementById("countdown");
    var label = remaining(state.deadline - clock.seconds);
    if (countdown.textContent !== label) {
      countdown.textContent = label;
      if (root.dataset.motion === "on" && countdown.animate) {
        countdown.animate([{ opacity: 0.72, transform: "translateY(2px)" },
          { opacity: 1, transform: "translateY(0)" }], { duration: 220, easing: "ease-out" });
      }
    }
    if (state.mode === "live") {
      document.getElementById("progress-value").style.transform =
        "scaleX(" + (clock.seconds - lesson.start) / (lesson.end - lesson.start) + ")";
    }
  }

  var lessonPlural = new Intl.PluralRules("ru");
  function lessonCount(n) {
    return n + " " + ({ one: "урок", few: "урока" }[lessonPlural.select(n)] || "уроков");
  }

  function dayPlan(lessons) {
    if (!lessons.length) return "";
    var live = lessons.filter(function (lesson) {
      return lesson.entries.some(function (entry) { return !entry.cancelled; });
    });
    var label = live.length ? bell(live[0].start) + "–" + bell(live[live.length - 1].end) : "Все уроки отменены";
    var pauses = live.slice(1).map(function (item, i) { return item.start - live[i].end; });
    var longest = Math.max(0, ...pauses);
    return '<div class="day-plan"><div><strong>' + label + '</strong>' +
      (live.length ? '<p>' + lessonCount(live.length) + (longest > 0 ? ' · Макс. перерыв ' + Math.round(longest / 60) + ' мин' : '') + '</p>' : '') +
      '</div><button class="circle-button" data-share-day aria-label="Поделиться расписанием">' +
      icon("share") + '</button></div><div class="share-result" role="status"></div>';
  }

  async function shareDay() {
    var result = weekSection.querySelector(".share-result");
    var text = S.dayText(data, selectedDay, preferences.group, friendly(selectedDay));
    result.textContent = "";
    if (navigator.share) {
      try { await navigator.share({ text: text }); return; }
      catch (err) { if (err.name === "AbortError") return; }
    }
    try {
      await navigator.clipboard.writeText(text);
      result.textContent = "Расписание скопировано";
    } catch (err) {
      result.innerHTML = '<label>Скопируй расписание вручную<textarea readonly rows="5"></textarea></label>';
      var field = result.querySelector("textarea");
      field.value = text;
      field.select();
    }
  }

  function duePanel(date) {
    var tasks = hwTasks.filter(function (item) { return !item.done && item.due === date; });
    if (!tasks.length) return "";
    return '<details class="due-panel"><summary>' + icon("book") + 'ДЗ на ' +
      html(friendly(date, shortDate)) + '<b>' + tasks.length + '</b>' + icon("right") + '</summary>' +
      tasks.map(function (item) {
        return '<p>' + (item.subject ? '<strong>' + html(item.subject) + '</strong> · ' : '') + html(item.task) + '</p>';
      }).join("") + '<button data-screen="homework">Открыть задания</button></details>';
  }

  function weeks() {
    if (!data) return [];
    var today = S.schoolClock(new Date()).date;
    var dates = Object.keys(data.days).concat(today, S.addDays(today, 1));
    if (linkedDay) dates.push(linkedDay);
    return Array.from(new Set(dates.map(S.weekStart))).sort();
  }

  function byId(id) { return document.getElementById(id); }
  var planner = byId("planner");
  var findLesson = byId("find-lesson");
  var viewOptions = read("7i-view") || {};
  ["dense", "pauses"].forEach(function (name) {
    function apply() {
      byId(name).setAttribute("aria-pressed", !!viewOptions[name]);
      weekSection.classList.toggle(name, !!viewOptions[name]);
    }
    byId(name).onclick = function () {
      viewOptions[name] = !viewOptions[name];
      save("7i-view", viewOptions);
      apply();
    };
    apply();
  });

  function searchLessons() {
    var matches = byId("matches");
    var query = findLesson.value.trim();
    if (!query || !data) { matches.textContent = ""; return; }
    var results = S.search(data, preferences.group, query, S.schoolClock(new Date()).date);
    matches.innerHTML = results.length ? results.map(function (row) {
      return '<button data-hit="' + row.date + '"><strong>' + html(row.entry.subject) +
        '</strong><span>' + html(friendly(row.date, shortDate)) + ' · ' + bell(row.start) +
        (row.entry.room ? ' · каб. ' + html(row.entry.room) : '') +
        (row.entry.group ? ' · ' + html(row.entry.group) : '') + '</span></button>';
    }).join("") : "Совпадений в расписании нет";
  }
  findLesson.oninput = searchLessons;
  byId("matches").onclick = function (event) {
    var hit = event.target.closest("[data-hit]");
    if (!hit) return;
    selectedDay = hit.dataset.hit;
    planner.open = false;
    tick();
    weekSection.scrollIntoView();
  };

  function workload(monday, counts, peak) {
    var sum = counts.reduce(function (a, b) { return a + (b || 0); }, 0);
    byId("load-chart").innerHTML = '<strong>' + lessonCount(sum) + ' за неделю</strong>' +
      (counts.includes(null) ? ' · неполные данные' : '') + '<div class="load-bars">' +
      counts.map(function (n, i) {
        var date = S.addDays(monday, i);
        return '<button data-load-day="' + date + '" aria-pressed="' + (selectedDay === date) + '">' +
          (n === null ? "–" : n) + '<meter min="0" max="' + peak + '" value="' + (n || 0) +
          '"></meter>' + shortDays[i] + '</button>';
      }).join("") + '</div>';
    searchLessons();
  }

  var packingKey = "7i-packed";
  function bag(lessons) {
    var names = S.subjects(lessons);
    if (!names.length) return "";
    var packed = (read(packingKey) || {})[selectedDay] || [];
    var count = names.filter(function (name) { return packed.includes(name); }).length;
    return '<details class="bag due-panel"><summary>' + icon("book") + 'Собрать рюкзак<b>' +
      count + ' из ' + names.length + '</b>' + icon("right") + '</summary>' +
      names.map(function (name) {
        return '<label><input type="checkbox" value="' + html(name) + '"' +
          (packed.includes(name) ? ' checked' : '') + '><span>' + html(name) + '</span></label>';
      }).join("") + '</details>';
  }
  weekSection.addEventListener("change", function (event) {
    var list = event.target.closest(".bag");
    if (!list) return;
    var boxes = Array.from(list.querySelectorAll("input"));
    var history = read(packingKey) || {};
    var items = new Set(history[selectedDay] || []);
    if (event.target.checked) items.add(event.target.value);
    else items.delete(event.target.value);
    history[selectedDay] = Array.from(items);
    save(packingKey, history);
    list.querySelector("b").textContent = boxes.filter(function (box) { return box.checked; }).length + " из " + boxes.length;
  });

  var swipe;
  weekSection.addEventListener("touchstart", function (event) {
    var point = event.touches[0];
    swipe = event.touches.length === 1 && point.clientX > 28 && point.clientX < innerWidth - 28 &&
      !event.target.closest("input,textarea,button,details") ? point : null;
  }, { passive: true });
  weekSection.addEventListener("touchend", function (event) {
    if (!swipe || !data) return;
    var point = event.changedTouches[0];
    var dx = point.clientX - swipe.clientX;
    var dy = point.clientY - swipe.clientY;
    swipe = null;
    if (Math.abs(dx) < 65 || Math.abs(dx) < Math.abs(dy) * 2) return;
    var date = S.addDays(selectedDay, dx < 0 ? 1 : -1);
    if (!weeks().includes(S.weekStart(date))) return;
    selectedDay = date;
    tick();
  }, { passive: true });

  function week(clock) {
    var available = weeks();
    if (!available.length) {
      if (weekKey !== "missing") {
        weekKey = "missing";
        weekSection.innerHTML = placeholder("calendar", "Расписание недоступно", "Обновите данные и попробуйте снова.", true);
      }
      return;
    }
    if (!selectedDay || available.indexOf(S.weekStart(selectedDay)) < 0) selectedDay = clock.date;
    var monday = S.weekStart(selectedDay);
    var weekIndex = available.indexOf(monday);
    var sunday = S.addDays(monday, 6);
    var dayInfo = data.days[selectedDay];
    var lessons = S.lessonsFor(data, selectedDay, preferences.group, true);
    var seconds = selectedDay === clock.date ? clock.seconds : null;
    var statuses = seconds == null ? "" : lessons.map(function (lesson) {
      return seconds < lesson.start ? "n" : seconds < lesson.end ? "l" : "d";
    }).join("");
    var key = [selectedDay, data.updatedAt, preferences.group, clock.date, statuses].join("|");
    if (weekKey === key) return;
    weekKey = key;
    var updating = weekSection.querySelector(".week-controls");
    var keepFocus = updating && updating.contains(document.activeElement);
    var focusKey = keepFocus && (document.activeElement.dataset.date || document.activeElement.dataset.move);
    var monitor = document.querySelector("[data-object=week]");
    var bars = monitor.querySelectorAll(".monitor-display i");
    var counts = shortDays.map(function (_, offset) {
      var date = S.addDays(monday, offset);
      return data.days[date] ? S.lessonsFor(data, date, preferences.group, false).length : null;
    });
    var peak = Math.max(1, ...counts);
    workload(monday, counts, peak);
    var descriptions = shortDays.map(function (dayName, offset) {
      var count = counts[offset];
      bars[offset].style.height = (count / peak * 100) + "%";
      bars[offset].style.visibility = count === null ? "hidden" : "visible";
      bars[offset].classList.toggle("selected", S.addDays(monday, offset) === selectedDay);
      return dayName + " — " + (count === null ? "нет данных" : count);
    });
    monitor.setAttribute("aria-label", "Уроки по дням недели: " + descriptions.join(", "));
    var days = shortDays.map(function (dayName, offset) {
      var date = S.addDays(monday, offset);
      return '<button type="button" class="day' + (date === clock.date ? ' today' : '') + '" data-date="' + date +
        '" aria-pressed="' + (date === selectedDay) + '" aria-label="' + html(friendly(date)) +
        (date === clock.date ? ', сегодня' : '') + '"><span>' + dayName +
        '</span><strong>' + Number(date.slice(-2)) + '</strong></button>';
    }).join("");
    weekSection.innerHTML = '<div class="week-controls glass"><div class="week-picker">' +
      '<button class="circle-button" data-move="-1" aria-label="Предыдущая неделя" ' +
      (weekIndex <= 0 ? 'disabled' : '') + '>' + icon("left") + '</button>' +
      '<span>' + html(friendly(monday, shortDate)) + ' — ' + html(friendly(sunday, shortDate)) + '</span>' +
      '<button class="circle-button" data-move="1" aria-label="Следующая неделя" ' +
      (weekIndex >= available.length - 1 ? 'disabled' : '') + '>' + icon("right") + '</button></div>' +
      '<div class="days">' + days + '</div></div><div class="section-title"><h2>' +
      html(friendly(selectedDay)) + '</h2>' + (selectedDay === clock.date ? '<span>Сегодня</span>' :
        '<button class="back-today" data-date="' + clock.date + '">На сегодня</button>') + '</div>' +
      dayPlan(lessons) + duePanel(selectedDay) + bag(lessons) +
      (lessons.length ? cards(lessons, seconds) : dayInfo ? noLessons(dayInfo) : unpublishedDay());
    if (focusKey) {
      var control = weekSection.querySelector('[data-date="' + focusKey + '"], [data-move="' + focusKey + '"]');
      if (control && !control.disabled) control.focus({ preventScroll: true });
    }
  }

  function choices(name, options) {
    return '<div class="choices">' + options.map(function (option) {
      return '<button type="button" data-preference="' + name + '" data-value="' + html(option[0]) +
        '" aria-pressed="' + (preferences[name] === option[0]) + '">' +
        (name === "theme" ? '<span class="theme-sample" aria-hidden="true"><i></i></span>' : '') + option[1] + '</button>';
    }).join("") + '</div>';
  }

  function settings() {
    var last = data ? updateDate.format(new Date(data.updatedAt)) : "Ожидает загрузки";
    var published = data && Number.isFinite(Date.parse(data.publishedAt)) ?
      updateDate.format(new Date(data.publishedAt)) : "";
    settingsSection.innerHTML = '<h2 class="settings-title">Оформление</h2><div class="setting glass">' +
      '<p class="setting-label">Тема</p>' + choices("theme", [["light", "Светлая"], ["dark", "Тёмная"], ["system", "Система"]]) +
      '<p class="setting-label palette-label">Палитра</p>' + choices("palette", [["lagoon", "Лагуна"], ["iris", "Ирис"], ["sunset", "Закат"]]) +
      '<div class="switch-row"><div><p class="setting-label">Анимации</p><p class="setting-note">Переходы и движение элементов</p></div>' +
      '<button type="button" class="switch" role="switch" aria-label="Анимации" aria-checked="' +
      (preferences.animation === true) + '" data-animation><span></span></button></div></div>' +
      '<h2 class="settings-title">Уроки</h2><div class="setting glass"><p class="setting-label">Показывать группу</p>' +
      choices("group", [["1 группа", "Первая"], ["2 группа", "Вторая"], ["all", "Обе"]]) + '</div>' +
      '<h2 class="settings-title">Данные</h2><div class="setting glass">' +
      '<div class="update-row"><div><p class="setting-label">Последняя проверка расписания</p><p class="setting-note">' +
      html(last) + '</p></div><button type="button" class="circle-button refresh" data-refresh aria-label="Обновить расписание"' +
      (syncing ? ' disabled aria-busy="true"' : '') + '>' + icon("reload") + '</button></div>' +
      (published ? '<p class="setting-note">Опубликовано школой · ' + html(published) + '</p>' : '') +
      '<p class="setting-note">Время Екатеринбурга · Проверка НикаСофт по расписанию каждые 15 минут</p>' +
      '<p class="setting-note" role="status"' + (refreshMessage ? '' : ' hidden') + '>' + html(refreshMessage) + '</p></div>' +
      '<h2 class="settings-title">О приложении</h2><div class="setting about glass">' +
      '<img src="./apple-touch-icon.png?v=navy" width="46" height="46" alt=""><div><p class="setting-label">Расписание</p>' +
      '<p class="setting-note">7 «И» класс · Версия 1.1</p>' +
      '<a href="https://raspisanie.nikasoft.ru/52013112.html" target="_blank" rel="noopener">Источник расписания</a></div></div>';
  }

  function status() {
    var message = !navigator.onLine ? (data ? "Без сети · сохранённое расписание" : "Нет подключения к интернету") :
      failed ? (data ? "Обновить не удалось · показаны сохранённые данные" : "Не удалось загрузить расписание") : "";
    notice.hidden = !message;
    if (notice.textContent !== message) notice.textContent = message;
  }

  function tick() {
    var clock = S.schoolClock(new Date());
    if (currentScreen === "home") return home(clock);
    var dateLabel = friendly(clock.date);
    if (headingDate.textContent !== dateLabel) headingDate.textContent = dateLabel;
    if (currentScreen === "week") week(clock);
    if (currentScreen === "homework" && hwShownDate !== clock.date) showHomework();
  }

  var hwKey = "nikasoft-333-7i-homework-v1";
  var hwForm = document.getElementById("hw-form");
  var hwList = document.getElementById("hw-list");
  var hwFilters = document.getElementById("hw-filters");
  var hwStatus = document.getElementById("hw-status");
  var hwTask = hwForm.elements.namedItem("task");
  var hwSubject = hwForm.elements.namedItem("subject");
  var hwDue = hwForm.elements.namedItem("due");
  var hwDateDisplay = document.getElementById("hw-date-display");
  var hwDateClear = document.getElementById("hw-date-clear");
  var hwTasks = readHomework();
  var hwFilter = "open";
  var hwEditing = null;
  var hwShownDate = "";
  var hwUnsaved = false;

  var deletedTask = null;
  var hwQuery = byId("hw-search");
  var important = byId("hw-important");
  var late = byId("hw-late");
  function pressed(control) { return control.getAttribute("aria-pressed") === "true"; }
  function clearFilters() {
    important.setAttribute("aria-pressed", "false");
    late.setAttribute("aria-pressed", "false");
    hwQuery.value = "";
  }
  hwQuery.oninput = showHomework;
  [important, late].forEach(function (control) {
    control.onclick = function () {
      control.setAttribute("aria-pressed", !pressed(control));
      if (pressed(late)) hwFilter = "open";
      showHomework();
    };
  });
  byId("hw-undo").onclick = function () {
    if (!deletedTask) return;
    if (!hwTasks.some(function (item) { return item.id === deletedTask.id; })) hwTasks.push(deletedTask);
    deletedTask = null;
    clearFilters();
    hwFilter = "all";
    persistHomework("Задание восстановлено.");
    showHomework();
  };

  function suggestDate() {
    var next = data && hwSubject.value.trim() && S.nextDue(data, preferences.group, hwSubject.value, S.schoolClock(new Date()).date);
    var button = byId("due-next");
    button.hidden = !next;
    button.dataset.due = next || "";
    if (next) button.textContent = "На урок · " + friendly(next, shortDate);
  }
  hwSubject.addEventListener("input", suggestDate);
  byId("due-next").onclick = function () {
    suggestDate();
    if (this.dataset.due) hwDue.value = this.dataset.due;
    updateHomeworkDate();
  };
  byId("due-tomorrow").onclick = function () {
    hwDue.value = S.addDays(S.schoolClock(new Date()).date, 1);
    updateHomeworkDate();
  };

  var suggestionKey;
  function homeworkTools() {
    var key = data && [hwShownDate, data.updatedAt, preferences.group].join("|");
    if (key && key !== suggestionKey) {
      suggestionKey = key;
      var names = new Set();
      Object.keys(data.days).filter(function (date) {
        return date >= S.addDays(hwShownDate, -14);
      }).forEach(function (date) {
        S.subjects(S.lessonsFor(data, date, preferences.group, false)).forEach(function (name) { names.add(name); });
      });
      byId("hw-subjects").innerHTML = Array.from(names).sort().map(function (name) {
        return '<option value="' + html(name) + '"></option>';
      }).join("");
    }
    suggestDate();
    byId("hw-undo").hidden = !deletedTask;
    var done = hwTasks.filter(function (item) { return item.done; }).length;
    byId("hw-progress").innerHTML = !hwTasks.length ? "" :
      '<span>Выполнено ' + done + ' из ' + hwTasks.length + '</span><progress aria-label="Выполнено заданий" value="' +
      done + '" max="' + hwTasks.length + '"></progress>';
  }

  function readHomework() {
    var records = read(hwKey);
    return Array.isArray(records) ? records.filter(function (item) {
      return item && typeof item.id === "string" && typeof item.task === "string" &&
        typeof item.subject === "string" && typeof item.due === "string";
    }) : [];
  }

  function persistHomework(message) {
    homeKey = weekKey = "";
    try {
      localStorage.setItem(hwKey, JSON.stringify(hwTasks));
      hwUnsaved = false;
      hwStatus.textContent = message;
    } catch (error) {
      hwUnsaved = true;
      hwStatus.textContent = "Не удалось сохранить записи на устройстве. Не закрывай вкладку, чтобы их не потерять.";
    }
  }

  function showHomework() {
    hwShownDate = S.schoolClock(new Date()).date;
    homeworkTools();
    document.getElementById("hw-count").textContent = String(hwTasks.filter(function (item) { return !item.done; }).length);
    hwFilters.querySelectorAll("[data-hw-filter]").forEach(function (button) {
      button.setAttribute("aria-pressed", String(button.dataset.hwFilter === hwFilter));
    });
    var visible = hwTasks.filter(function (item) {
      if (pressed(important) && !item.star) return false;
      if (pressed(late) && (!item.due || item.done || item.due >= hwShownDate)) return false;
      if (!(item.subject + " " + item.task).toLowerCase().includes(hwQuery.value.trim().toLowerCase())) return false;
      return hwFilter === "all" || (hwFilter === "done" ? item.done : !item.done);
    }).sort(function (a, b) {
      return Number(Boolean(a.done)) - Number(Boolean(b.done)) ||
        Number(!!b.star) - Number(!!a.star) || (a.due || "9999").localeCompare(b.due || "9999") || (b.created || 0) - (a.created || 0);
    });
    if (!visible.length) {
      hwList.innerHTML = (pressed(important) || pressed(late) || hwQuery.value.trim()) ?
        placeholder("book", "Ничего не найдено", "Попробуй изменить запрос или фильтры.") : hwFilter === "done" ?
        placeholder("check", "Готовых заданий пока нет", "Отмеченные задания будут здесь.") :
        placeholder("book", hwTasks.length ? "Всё сделано" : "Заданий пока нет",
          hwTasks.length ? "Выполненные задания есть во вкладке «Готовые»." : "Запиши первое задание в форме выше.");
      return;
    }
    hwList.innerHTML = visible.map(function (item) {
      var validDate = /^\d{4}-\d{2}-\d{2}$/.test(item.due) && Number.isFinite(+S.civilDate(item.due));
      var overdue = validDate && !item.done && item.due < hwShownDate;
      var due = validDate ? '<p class="hw-due' + (overdue ? ' is-overdue' : '') + '">' +
        (overdue ? 'Просрочено · ' : 'Срок · ') + html(friendly(item.due, shortDate)) + '</p>' : '';
      var id = html(item.id);
      return '<article class="hw-card glass' + (item.done ? ' is-done' : '') + '">' +
        '<button class="star" aria-label="Важное задание" aria-pressed="' + !!item.star + '" data-hw-action="star" data-hw-id="' + id + '">' +
        (item.star ? '★' : '☆') + '</button>' +
        (item.subject ? '<h3>' + html(item.subject) + '</h3>' : '') +
        '<p class="hw-task">' + html(item.task) + '</p>' + due + '<div class="hw-actions">' +
        '<button type="button" class="hw-button" data-hw-action="toggle" data-hw-id="' + id + '">' +
        (item.done ? "Вернуть" : "Сделано") + '</button>' +
        '<button type="button" class="hw-button secondary" data-hw-action="edit" data-hw-id="' + id + '">Изменить</button>' +
        '<button type="button" class="hw-button remove" data-hw-action="remove" data-hw-id="' + id + '">Удалить</button>' +
        '</div></article>';
    }).join("");
  }

  function updateHomeworkDate() {
    var value = hwDue.value;
    hwDateDisplay.textContent = value ? friendly(value, shortDate) : "Выбрать дату";
    hwDateDisplay.parentElement.toggleAttribute("data-filled", Boolean(value));
    hwDateClear.hidden = !value;
  }

  function endHomeworkEdit() {
    hwEditing = null;
    hwForm.reset();
    suggestDate();
    updateHomeworkDate();
    hwTask.setCustomValidity("");
    document.getElementById("hw-form-title").textContent = "Записать задание";
    document.getElementById("hw-save").textContent = "Добавить";
    document.getElementById("hw-cancel").hidden = true;
  }

  hwTask.addEventListener("input", function () { hwTask.setCustomValidity(""); });
  hwDue.addEventListener("input", updateHomeworkDate);
  hwDue.addEventListener("change", updateHomeworkDate);
  hwDateClear.addEventListener("click", function () {
    hwDue.value = "";
    updateHomeworkDate();
    hwDue.focus();
  });
  hwForm.addEventListener("submit", function (event) {
    event.preventDefault();
    var task = hwTask.value.trim();
    if (!task) {
      hwTask.setCustomValidity("Напиши, что задали.");
      hwTask.reportValidity();
      return;
    }
    var existing = hwTasks.find(function (item) { return item.id === hwEditing; });
    var adding = !existing;
    var item = existing || { id: Date.now().toString(36) + "-" + Math.random().toString(36).slice(2), done: false, created: Date.now() };
    item.subject = hwSubject.value.trim();
    item.task = task;
    item.due = hwDue.value;
    if (adding) {
      clearFilters();
      hwTasks.push(item);
      if (hwFilter === "done") hwFilter = "open";
    }
    persistHomework(adding ? "Задание добавлено." : "Изменения сохранены.");
    endHomeworkEdit();
    showHomework();
  });

  document.getElementById("hw-cancel").addEventListener("click", endHomeworkEdit);
  hwFilters.addEventListener("click", function (event) {
    var button = event.target.closest("[data-hw-filter]");
    if (!button) return;
    hwFilter = button.dataset.hwFilter;
    if (hwFilter !== "open") late.setAttribute("aria-pressed", "false");
    showHomework();
  });
  hwList.addEventListener("click", function (event) {
    var button = event.target.closest("[data-hw-action]");
    if (!button) return;
    var item = hwTasks.find(function (entry) { return entry.id === button.dataset.hwId; });
    if (!item) return;
    if (button.dataset.hwAction === "edit") {
      hwEditing = item.id;
      hwSubject.value = item.subject;
      suggestDate();
      hwTask.value = item.task;
      hwTask.setCustomValidity("");
      hwDue.value = item.due;
      updateHomeworkDate();
      document.getElementById("hw-form-title").textContent = "Изменить задание";
      document.getElementById("hw-save").textContent = "Сохранить";
      document.getElementById("hw-cancel").hidden = false;
      hwTask.focus();
      return;
    }
    if (button.dataset.hwAction === "star") {
      item.star = !item.star;
      persistHomework(item.star ? "Добавлено в важные." : "Отметка снята.");
    } else if (button.dataset.hwAction === "remove") {
      if (!window.confirm("Удалить это задание?")) return;
      deletedTask = item;
      hwTasks = hwTasks.filter(function (entry) { return entry.id !== item.id; });
      if (hwEditing === item.id) endHomeworkEdit();
      persistHomework("Задание удалено.");
    } else if (button.dataset.hwAction === "toggle") {
      item.done = !item.done;
      persistHomework(item.done ? "Задание выполнено." : "Задание возвращено к выполнению.");
    } else return;
    showHomework();
  });

  window.addEventListener("storage", function (event) {
    if ((event.key === hwKey || event.key === null) && !hwUnsaved) {
      hwTasks = readHomework();
      homeKey = weekKey = "";
      tick();
      if (currentScreen === "homework") showHomework();
    }
  });

  function render() {
    status();
    tick();
    if (currentScreen === "settings") settings();
    if (currentScreen === "homework") showHomework();
  }

  function changeScreen(name) {
    if (name === currentScreen) return;
    currentScreen = name;
    desk.hidden = name !== "home";
    document.getElementById("masthead").dataset.view = name;
    document.querySelectorAll("[data-object]").forEach(function (scene) {
      scene.hidden = scene.dataset.object !== name;
    });
    if (name === "week") selectedDay = linkedDay;
    document.getElementById("page-title").textContent = titles[name];
    sections.forEach(function (section) {
      document.getElementById(section).hidden = section !== name;
    });
    document.querySelectorAll(".tab").forEach(function (tab) {
      if (tab.dataset.screen === name) tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    });
    document.querySelector(".tabs").style.setProperty("--tab", sections.indexOf(name));
    window.scrollTo(0, 0);
    render();
    if (name === "settings") push.open();
  }

  document.addEventListener("click", function (event) {
    var button = event.target.closest("button");
    if (!button) return;
    if (button.hasAttribute("data-share-day")) return shareDay();
    if (button.dataset.screen) return changeScreen(button.dataset.screen);
    if (button.hasAttribute("data-refresh")) return refreshSchedule(true);
    if (button.dataset.homeDay) {
      homeDay = button.dataset.homeDay;
      document.querySelectorAll("[data-home-day]").forEach(function (control) {
        control.setAttribute("aria-pressed", String(control.dataset.homeDay === homeDay));
      });
      return tick();
    }
    if (button.dataset.loadDay) {
      selectedDay = button.dataset.loadDay;
      return tick();
    }
    if (button.dataset.date || button.dataset.move) {
      var available = weeks();
      var monday = S.weekStart(selectedDay);
      var offset = Number(button.dataset.move);
      selectedDay = button.dataset.date || available[available.indexOf(monday) + offset] || selectedDay;
      return tick();
    }
    if (button.dataset.preference || button.hasAttribute("data-animation")) {
      if (button.dataset.preference) {
        preferences[button.dataset.preference] = button.dataset.value;
        if (button.dataset.preference === "group") push.groupChanged();
      }
      else preferences.animation = !preferences.animation;
      save(settingsKey, preferences);
      themes();
      settingsSection.querySelectorAll("[data-preference]").forEach(function (item) {
        item.setAttribute("aria-pressed", preferences[item.dataset.preference] === item.dataset.value);
      });
      settingsSection.querySelector("[data-animation]").setAttribute("aria-checked", preferences.animation);
    }
  });

  async function refreshSchedule(manual) {
    if (syncing || (!manual && (document.hidden || Date.now() - lastRefreshAttempt < 30000))) return;
    if (!navigator.onLine) {
      if (manual) {
        refreshMessage = "Нет подключения к интернету.";
        render();
      }
      return;
    }
    lastRefreshAttempt = Date.now();
    syncing = true;
    if (manual) refreshMessage = "Проверяем расписание…";
    if (currentScreen === "settings") settings();
    var controller = new AbortController();
    var timeout = setTimeout(function () { controller.abort(); }, 12000);
    try {
      var response = await fetch("./data/schedule.json?check=" + lastRefreshAttempt, {
        cache: "no-store", signal: controller.signal
      });
      if (!response.ok) throw new Error("Schedule request failed");
      var latest = await response.json();
      if (!S.validSnapshot(latest)) throw new Error("Invalid schedule snapshot");
      if (!data || Date.parse(latest.updatedAt) > Date.parse(data.updatedAt)) {
        data = latest;
        save(snapshotKey, latest);
        refreshMessage = manual ? "Расписание обновлено." : "";
      } else {
        refreshMessage = manual ? "Уже загружено свежее расписание." : "";
      }
      failed = false;
    } catch (error) {
      failed = true;
      refreshMessage = manual ? "Не удалось связаться с сайтом расписания. Попробуй ещё раз." : "";
    } finally {
      clearTimeout(timeout);
      syncing = false;
      render();
    }
  }

  themes();
  var embedded = JSON.parse(document.getElementById("embedded-schedule").textContent);
  data = S.validSnapshot(embedded) ? embedded : null;
  var cached = read(snapshotKey);
  if (S.validSnapshot(cached) && (!data || Date.parse(cached.updatedAt) > Date.parse(data.updatedAt))) data = cached;
  function openRoute(route) {
    if (route === "#dz") return changeScreen("homework");
    if (route === "#settings") {
      changeScreen("settings");
      document.getElementById("push-heading").scrollIntoView();
      return;
    }
    var match = /^#week=(\d{4}-\d{2}-\d{2})$/.exec(route);
    if (!match) return;
    var date = S.civilDate(match[1]);
    if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== match[1]) return;
    linkedDay = selectedDay = match[1];
    changeScreen("week");
    tick();
  }

  render();
  openRoute(window.location.hash);
  requestAnimationFrame(function () {
    requestAnimationFrame(function () {
      root.classList.remove("is-booting");
      document.getElementById("boot").setAttribute("aria-hidden", "true");
    });
  });
  window.addEventListener("hashchange", function () {
    openRoute(window.location.hash);
  });
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", function (event) {
      if (event.data && event.data.type === "schedule-notification") openRoute(event.data.route);
    });
  }
  setInterval(tick, 1000);
  setInterval(refreshSchedule, 5 * 60 * 1000);
  root.toggleAttribute("data-page-hidden", document.hidden);
  document.addEventListener("visibilitychange", function () {
    root.toggleAttribute("data-page-hidden", document.hidden);
    if (!document.hidden) {
      tick();
      refreshSchedule();
    }
  });
  window.addEventListener("online", function () { lastRefreshAttempt = 0; refreshSchedule(); });
  window.addEventListener("offline", status);
  refreshSchedule();
}());
