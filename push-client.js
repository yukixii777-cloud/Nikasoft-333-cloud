/* One browser installation owns one subscription and its random API credential. */
(function () {
  "use strict";
  var KEY = "raspisanie-7i-push-v1";
  var defaults = {
    reminder: true, change: true, end: false, morning: false, evening: false, cancel: true,
    lead: 10, morningTime: "08:00", eveningTime: "19:00", quiet: false, quietStart: "22:00", quietEnd: "07:00"
  };
  var panel = document.getElementById("push-panel");
  var status = document.getElementById("push-status");
  var master = document.getElementById("push-toggle");
  var test = document.getElementById("push-test");
  var reconnect = document.getElementById("push-reconnect");
  var standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  var isiOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  var supported = window.isSecureContext && "serviceWorker" in navigator &&
    "PushManager" in window && "Notification" in window && (!isiOS || standalone);
  var state;
  try { state = JSON.parse(localStorage.getItem(KEY)); } catch (_) { /* storage disabled */ }
  state = state || {};
  var prefs = Object.assign({}, defaults, state.prefs);
  var connected = false;
  var apiBase;
  var registration;
  var activeWorker;
  var currentConfig;
  var readGroup = function () { return "all"; };
  var work = Promise.resolve();
  var busy = false;

  if ("serviceWorker" in navigator && window.isSecureContext) {
    registration = navigator.serviceWorker.register("./sw.js").catch(function () { return null; });
  }
  document.getElementById("push-ios-install").hidden = !isiOS || standalone;
  document.getElementById("push-other-install").hidden = isiOS || standalone;

  function persist() {
    state.prefs = prefs;
    localStorage.setItem(KEY, JSON.stringify(state));
  }

  function show(message) {
    if (message) status.textContent = message;
    master.setAttribute("aria-checked", String(Boolean(state.enabled)));
    master.disabled = !supported || busy || (!state.enabled && (!currentConfig || !activeWorker || Notification.permission === "denied"));
    test.disabled = !connected || busy || !navigator.onLine;
    reconnect.hidden = !supported || connected || busy || apiBase === "" ||
      (!state.enabled && currentConfig && activeWorker) || Notification.permission === "denied";
  }

  function errorMessage(error) {
    if (!navigator.onLine) return "Нет связи. Настройки на устройстве сохранены.";
    if (error.status === 429) return "Слишком много запросов. Попробуй через минуту.";
    if (error.status === 409) return "Эта подписка уже подключена. Выключи уведомления и подключи их заново.";
    if (error.code === "server") return "Сервер уведомлений ещё не подключён.";
    if (error.code === "permission") return "Уведомления выключены в настройках браузера или системы.";
    if (error.name === "NotAllowedError") return "Браузер требует повторного нажатия. Нажми «Подключить заново».";
    if (error.code === "worker") return "Служба уведомлений ещё запускается. Попробуй ещё раз.";
    return "Не удалось связаться с сервером уведомлений. Попробуй ещё раз.";
  }

  async function server() {
    if (!apiBase) {
      var response = await fetch("./push-config.json", {cache: "no-store"});
      if (!response.ok) throw new Error("Missing deployment config");
      var config = await response.json();
      apiBase = "";
      if (config.api) {
        var url = new URL(config.api);
        if (url.protocol !== "https:" || url.origin !== config.api) throw new Error("Invalid push API origin");
        apiBase = url.origin;
      }
    }
    if (!apiBase) throw Object.assign(new Error("Service not configured"), {code: "server"});
    return apiBase;
  }

  async function api(path, method, data, authenticated) {
    var base = await server();
    var headers = {};
    if (authenticated) headers.Authorization = "Bearer " + state.credential;
    if (data) headers["Content-Type"] = "application/json";
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 9000);
    try {
      var response = await fetch(base + path, {
        method: method, headers: headers, body: data ? JSON.stringify(data) : undefined,
        signal: controller.signal, credentials: "omit", cache: "no-store", redirect: "error"
      });
      if (!response.ok) throw Object.assign(new Error("Push API error"), {status: response.status});
      return response.status === 204 ? null : await response.json();
    } finally { clearTimeout(timer); }
  }

  async function worker() {
    var reg = registration && await registration;
    if (!reg) throw Object.assign(new Error("Service worker registration failed"), {code: "worker"});
    if (reg.active) return activeWorker = reg;
    var ready = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise(function (resolve) { setTimeout(function () { resolve(null); }, 8000); })
    ]);
    if (!ready) throw Object.assign(new Error("Service worker not active"), {code: "worker"});
    return activeWorker = ready;
  }

  function createCredential() {
    var bytes = crypto.getRandomValues(new Uint8Array(48));
    return Array.from(bytes, function (byte, i) {
      return (i === 16 ? "." : "") + byte.toString(16).padStart(2, "0");
    }).join("");
  }

  function keyBytes(key) {
    return Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), function (c) { return c.charCodeAt(0); });
  }

  async function loadConfig() {
    var config = await api("/v1/config", "GET");
    if (config.className !== "7 «И»" || config.timeZone !== "Asia/Yekaterinburg" ||
        typeof config.publicKey !== "string" ||
        !/^[A-Za-z0-9_-]{87}$/.test(config.publicKey)) throw new Error("Invalid push configuration");
    currentConfig = config;
    return config;
  }

  function subscribe(reg, config) {
    return reg.pushManager.subscribe({userVisibleOnly: true, applicationServerKey: keyBytes(config.publicKey)});
  }

  async function sync(initialSubscription) {
    // Deletion also retries after a temporary network outage.
    if (!state.enabled) {
      connected = false;
      if (state.removePending && state.credential) {
        await api("/v1/device", "DELETE", null, true);
        state.removePending = false;
        persist();
      }
      show("Уведомления выключены.");
      return;
    }
    if (Notification.permission !== "granted") {
      connected = false;
      if (state.credential) await api("/v1/device", "DELETE", null, true);
      state.enabled = false;
      persist();
      throw Object.assign(new Error("Permission revoked"), {code: "permission"});
    }
    var config = currentConfig || await loadConfig();
    var reg = activeWorker || await worker();
    var subscription = initialSubscription || await reg.pushManager.getSubscription();
    if (subscription && state.publicKey && state.publicKey !== config.publicKey) {
      await subscription.unsubscribe();
      subscription = null;
    }
    if (!subscription) {
      subscription = await subscribe(reg, config);
    }
    state.publicKey = config.publicKey;
    if (!state.credential) state.credential = createCredential();
    persist();
    var saved = await api("/v1/device", "PUT", {
      subscription: subscription.toJSON(), className: config.className, group: readGroup(), preferences: prefs
    }, true);
    connected = saved.active;
    show("Уведомления подключены.");
  }

  function queue(action) {
    work = work.then(action).catch(function (error) {
      connected = false;
      show(errorMessage(error));
    });
    return work;
  }

  async function toggle() {
    if (busy) return;
    busy = true;
    show(state.enabled ? "Отключаем уведомления…" : "Подключаем уведомления…");
    // On iOS the request must originate in the user's tap, before any network await.
    var permission = !state.enabled && Notification.permission === "default"
      ? Notification.requestPermission().catch(function () { return "default"; }) : Promise.resolve(Notification.permission);
    var initial = !state.enabled && activeWorker && currentConfig ?
      permission.then(function (result) {
        if (result !== "granted" || (state.publicKey && state.publicKey !== currentConfig.publicKey)) return {};
        return subscribe(activeWorker, currentConfig).then(
          function (subscription) { return {subscription: subscription}; },
          function (error) { return {error: error}; }
        );
      }) : Promise.resolve({});
    await queue(async function () {
      if (state.enabled) {
        state.enabled = false;
        state.removePending = Boolean(state.credential);
        persist();
        connected = false;
        try {
          var reg = await worker();
          var sub = await reg.pushManager.getSubscription();
          if (sub) await sub.unsubscribe();
        } finally { await sync(); }
      } else {
        var result = await permission;
        if (result !== "granted") {
          show(result === "denied" ? "Разрешение отклонено. Его можно изменить в настройках устройства." :
            "Разрешение не предоставлено.");
          return;
        }
        state.enabled = true;
        state.removePending = false;
        if (!state.credential) state.credential = createCredential();
        persist();
        var subscribed = await initial;
        if (subscribed.error) throw subscribed.error;
        await sync(subscribed.subscription);
      }
    });
    busy = false;
    show();
  }

  master.addEventListener("click", toggle);
  reconnect.addEventListener("click", function () {
    if (!state.enabled || !currentConfig || !activeWorker ||
        (state.publicKey && state.publicKey !== currentConfig.publicKey)) return check();
    var pending = subscribe(activeWorker, currentConfig).then(
      function (subscription) { return {subscription: subscription}; },
      function (error) { return {error: error}; }
    );
    queue(async function () {
      var result = await pending;
      if (result.error) throw result.error;
      await sync(result.subscription);
    });
  });
  test.addEventListener("click", function () {
    test.disabled = true;
    queue(async function () {
      await api("/v1/test", "POST", null, true);
      show("Тестовое уведомление отправлено в очередь.");
    }).then(function () { show(); });
  });
  panel.querySelectorAll("[name]").forEach(function (element) {
    if (element.type === "checkbox") element.checked = prefs[element.name];
    else element.value = prefs[element.name];
  });
  panel.addEventListener("change", function (event) {
    var element = event.target;
    if (!Object.prototype.hasOwnProperty.call(defaults, element.name)) return;
    if (element.type === "time" && !element.value) {
      element.value = prefs[element.name];
      return;
    }
    prefs[element.name] = element.type === "checkbox" ? element.checked :
      element.name === "lead" ? Number(element.value) : element.value;
    try {
      persist();
      if (supported && state.enabled) queue(sync);
    } catch (_) { show("Не удалось сохранить настройки в браузере."); }
  });

  function check() {
    if (!supported) {
      show(isiOS && !standalone ? "На iPhone уведомления доступны в приложении с экрана «Домой»." :
        "Этот браузер не поддерживает Web Push. На iPhone и iPad нужна версия iOS или iPadOS 16.4 и новее.");
      return;
    }
    if (Notification.permission === "denied" && !state.enabled) {
      show("Уведомления запрещены в настройках браузера или системы.");
      return;
    }
    queue(async function () {
      if (state.enabled || state.removePending) await sync();
      else {
        await Promise.all([loadConfig(), worker()]);
        show("Уведомления выключены.");
      }
    });
  }

  window.SchedulePush = {
    configureGroup: function (reader) { readGroup = reader; },
    open: check,
    groupChanged: function () { if (supported && state.enabled) queue(sync); }
  };
  if (state.enabled || state.removePending) check();
  else show();
  window.addEventListener("online", function () { if (state.enabled || state.removePending || !panel.closest("[hidden]")) check(); });
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && state.enabled && !busy) check();
  });
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", function (event) {
      if (event.data && event.data.type === "schedule-push-change") check();
    });
  }
}());
