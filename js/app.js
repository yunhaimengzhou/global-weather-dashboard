// 全球天气动态 - 主程序
// 纯静态、零构建、零依赖；数据来自 Open-Meteo 免费免密钥 API：
//   预报：https://api.open-meteo.com/v1/forecast
//   空气质量：https://air-quality-api.open-meteo.com/v1/air-quality
//   城市搜索：https://geocoding-api.open-meteo.com/v1/search
(function () {
  "use strict";

  // 中国地级行政区目录（js/china-cities.js）+ 全球主要城市（js/cities.js）
  var CITIES = (window.CHINA_CITIES || []).concat(window.WORLD_CITIES || []);
  var state = {
    selected: null,          // 当前选中的城市对象
    temps: {},               // 预置城市当前温度缓存，键为 "lat,lon"
    tempsAt: {},             // 各温度的获取时间戳，用于判断是否过期
    tempsVer: {},            // 各温度的请求序号版本，旧请求晚返回不覆写新值
    currentList: [],         // 当前城市列表渲染对应的城市数组（事件委托用）
    refreshing: false,
    lastRefreshAt: Date.now(),
    tab: "china",
    admin: "全部",           // 省份 / 国家筛选，全部表示不过滤
    rotLon: 115,             // 地球仪中心经度（初始朝向东亚）
    rotLat: 28,              // 地球仪中心纬度
    zoom: 1,                 // 缩放倍数
    dragging: false,
    animating: false,
    lastInteract: 0
  };
  var needsDraw = true; // 地球仪按需重绘：静止时不全帧空转（见 tick）

  var globe = document.getElementById("globe");
  var ctx = globe.getContext("2d");
  var detailEl = document.getElementById("detail");
  var cityListEl = document.getElementById("cityList");
  var searchInput = document.getElementById("searchInput");
  var searchResults = document.getElementById("searchResults");
  var adminFilter = document.getElementById("adminFilter");
  var cityCountEl = document.getElementById("cityCount");
  var favListEl = document.getElementById("favList");
  var comparePanelEl = document.getElementById("comparePanel");
  var statusBannerEl = document.getElementById("statusBanner");

  // ---------- 本地存储（收藏 / 上次城市 / 天气缓存，只存本机浏览器） ----------
  var LS_FAVORITES = "gwd:favorites:v1";
  var LS_LAST_CITY = "gwd:lastCity:v1";
  var LS_DETAIL_CACHE = "gwd:detailCache:v1";
  var LS_TEMPS_CACHE = "gwd:tempsCache:v1";
  var LS_COMPARE = "gwd:compare:v1";
  var DETAIL_CACHE_MAX = 20;      // 最多缓存 20 个城市详情，防止撑爆 localStorage
  var TEMP_FRESH_MS = 30 * 60 * 1000; // 标记温度 30 分钟内视为新鲜
  function lsGet(key, fallback) {
    try {
      var raw = window.localStorage.getItem(key);
      if (!raw) return fallback;
      var val = JSON.parse(raw);
      return val == null ? fallback : val;
    } catch (e) { return fallback; } // 隐私模式 / file:// / 数据损坏时降级为无缓存
  }
  function lsSet(key, value) {
    try { window.localStorage.setItem(key, JSON.stringify(value)); return true; }
    catch (e) { return false; } // 配额满等情况静默失败，不影响页面使用
  }
  // 注意：全局 isFinite(null) / isFinite("") 都返回 true（隐式转成 0），
  // 接口返回 null 时会把缺失值当成 0 参与计算，必须先查类型。
  function isNum(v) { return typeof v === "number" && isFinite(v); }
  function validCity(c) {
    return !!c && typeof c.name === "string" && c.name.length > 0 &&
      isNum(c.lat) && isNum(c.lon) &&
      c.lat >= -90 && c.lat <= 90 && c.lon >= -180 && c.lon <= 180;
  }
  function slimCity(c) {
    var out = { name: c.name, en: c.en || "", lat: c.lat, lon: c.lon,
      region: c.region || "search", admin: c.admin || "" };
    if (c.ephemeral) out.ephemeral = true; // 定位「当前位置」：仅内存，禁止落盘
    return out;
  }
  // 临时定位位置（取整约 1 公里）只活在本次会话内存：不写详情/温度缓存、
  // 上次城市、收藏与对比持久化，刷新即消失。
  function isEphemeral(city) { return !!city && city.ephemeral === true; }
  var ephemeralTempKeys = {}; // "lat,lon" -> true，温度缓存落盘时过滤这些键
  function cityKey(c) {
    return c.name + "|" + Number(c.lat).toFixed(3) + "," + Number(c.lon).toFixed(3);
  }
  // 搜索命中的若是预置城市，归一到预置条目：地理编码返回的名称/坐标与
  // 本地表常有小偏差，不归一会导致收藏状态不互通、球面高亮丢失。
  // 判定：同名（中文名或英文名）且坐标相差 <1°，或坐标几乎重合（<0.05°）。
  function canonicalCity(city) {
    if (!validCity(city) || isEphemeral(city)) return city;
    var best = null, bestDist = 1e9;
    for (var i = 0; i < CITIES.length; i++) {
      var c = CITIES[i];
      var dLat = c.lat - city.lat, dLon = c.lon - city.lon;
      var dist = Math.sqrt(dLat * dLat + dLon * dLon);
      var sameName = c.name === city.name ||
        (c.en && city.en && c.en.toLowerCase() === String(city.en).toLowerCase()) ||
        (c.en && c.en.toLowerCase() === String(city.name).toLowerCase());
      if ((sameName && dist < 1) || dist < 0.05) {
        if (dist < bestDist) { best = c; bestDist = dist; }
      }
    }
    return best || city;
  }
  function fmtCacheTime(ts) {
    var d = new Date(ts);
    function pad(n) { return (n < 10 ? "0" : "") + n; }
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
      " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
  }

  // ---------- 主题（深色 / 浅色，默认跟随系统，手动选择后本机持久化） ----------
  var LS_THEME = "gwd:theme:v1";
  var themeMode = lsGet(LS_THEME, "auto");
  if (themeMode !== "light" && themeMode !== "dark") themeMode = "auto";
  var themeMedia = window.matchMedia ?
    window.matchMedia("(prefers-color-scheme: dark)") : null;
  function resolvedTheme() {
    return (themeMode === "dark" ||
      (themeMode === "auto" && themeMedia && themeMedia.matches)) ? "dark" : "light";
  }
  var currentTheme = resolvedTheme();
  // 地球仪与 24 小时曲线的两套配色（CSS 变量管页面，Canvas 颜色在这里）
  var PALETTES = {
    dark: {
      ocean: ["#2e6fb8", "#1d4e86", "#0e2c52"], rim: "rgba(140,190,255,.55)",
      land: ["#5da271", "#3d7a52", "#26543c"], graticule: "rgba(180,215,255,.22)",
      night: ["rgba(2,8,24,.55)", "rgba(2,8,24,.12)", "rgba(2,8,24,0)"],
      coast: "rgba(205,242,214,.8)",
      markerStroke: "rgba(10,20,40,.65)", selStroke: "#ffffff",
      favStroke: "rgba(255,209,102,.95)",
      labelBg: "rgba(8,18,36,.62)", labelBorder: "rgba(190,215,245,.28)",
      labelText: "#eef5ff",
      selLabelBg: "rgba(255,255,255,.94)", selLabelBorder: "rgba(255,255,255,.9)",
      selLabelText: "#10233f",
      chartGrid: "rgba(147,167,196,.25)", chartAxis: "#93a7c4",
      chartArea: "rgba(77,163,255,.18)", chartLine: "#4da3ff",
      chartLabel: "#e8f0fb", unknownTemp: "#9db4d4"
    },
    light: {
      ocean: ["#8fc1ec", "#5593d6", "#3370b4"], rim: "rgba(51,112,180,.65)",
      land: ["#93d3a2", "#5da271", "#3d7a52"], graticule: "rgba(255,255,255,.38)",
      night: ["rgba(10,30,70,.38)", "rgba(10,30,70,.08)", "rgba(10,30,70,0)"],
      coast: "rgba(27,77,48,.55)",
      markerStroke: "rgba(255,255,255,.9)", selStroke: "#10233f",
      favStroke: "rgba(192,127,2,.95)",
      labelBg: "rgba(255,255,255,.85)", labelBorder: "rgba(70,100,140,.38)",
      labelText: "#16263d",
      selLabelBg: "rgba(16,35,63,.94)", selLabelBorder: "rgba(16,35,63,.9)",
      selLabelText: "#ffffff",
      chartGrid: "rgba(84,105,127,.25)", chartAxis: "#54697f",
      chartArea: "rgba(28,109,208,.16)", chartLine: "#1c6dd0",
      chartLabel: "#16263d", unknownTemp: "#7e97b3"
    }
  };
  function palette() { return PALETTES[currentTheme]; }
  var lastDetailRender = null; // 最近一次详情渲染参数，切换主题时按新配色重画曲线
  var themeBtn = document.getElementById("themeBtn");
  function applyTheme(redrawDetail) {
    currentTheme = resolvedTheme();
    needsDraw = true; // 地球仪配色随主题重绘（静止时 tick 不全帧空转）
    document.documentElement.setAttribute("data-theme", currentTheme);
    document.documentElement.setAttribute("data-theme-mode", themeMode);
    var meta = document.getElementById("themeColor");
    if (meta) meta.setAttribute("content", currentTheme === "dark" ? "#0b1526" : "#e9eff7");
    if (themeBtn) {
      themeBtn.textContent = themeMode === "auto" ? "🌓 跟随系统" :
        themeMode === "light" ? "☀️ 浅色" : "🌙 深色";
      themeBtn.setAttribute("aria-label",
        "当前主题：" + (themeMode === "auto" ? "跟随系统（" +
          (currentTheme === "dark" ? "深色" : "浅色") + "）" :
          themeMode === "light" ? "浅色" : "深色") + "，点击切换");
    }
    if (redrawDetail && lastDetailRender) {
      renderDetail(lastDetailRender.city, lastDetailRender.fc, lastDetailRender.aq,
        lastDetailRender.notice, lastDetailRender.showRetry, lastDetailRender.aqMeta);
    }
    if (redrawDetail) renderCompare(); // 对比曲线/色点随主题配色重画
  }
  if (themeBtn) {
    themeBtn.addEventListener("click", function () {
      // 轮换：跟随系统 → 浅色 → 深色 → 跟随系统，随时能回到跟随系统
      themeMode = themeMode === "auto" ? "light" :
        themeMode === "light" ? "dark" : "auto";
      lsSet(LS_THEME, themeMode);
      applyTheme(true);
    });
  }
  if (themeMedia) {
    var onSystemThemeChange = function () {
      if (themeMode === "auto") applyTheme(true); // 手动选过则不跟随系统变化
    };
    if (themeMedia.addEventListener) themeMedia.addEventListener("change", onSystemThemeChange);
    else if (themeMedia.addListener) themeMedia.addListener(onSystemThemeChange);
  }
  applyTheme(false);

  // 收藏城市（去重、校验、限量，损坏条目自动丢弃）
  var favorites = (function () {
    var raw = lsGet(LS_FAVORITES, []);
    if (!Array.isArray(raw)) return [];
    var seen = {}, out = [];
    raw.forEach(function (c) {
      if (!validCity(c) || c.ephemeral || c.name === "当前位置") return;
      c = canonicalCity(slimCity(c)); // 旧存档里搜索收藏的预置城市也归一
      if (!seen[cityKey(c)] && out.length < 50) {
        seen[cityKey(c)] = true; out.push(slimCity(c));
      }
    });
    return out;
  })();
  function isFavorite(city) {
    if (!validCity(city)) return false;
    var key = cityKey(canonicalCity(city));
    return favorites.some(function (c) { return cityKey(c) === key; });
  }
  function toggleFavorite(city) {
    if (!validCity(city)) return;
    city = canonicalCity(city);
    var key = cityKey(city);
    if (isFavorite(city)) {
      favorites = favorites.filter(function (c) { return cityKey(c) !== key; });
    } else {
      if (favorites.length >= 50) favorites.shift(); // 满 50 个时挤掉最早收藏
      favorites.push(slimCity(city));
      if (isEphemeral(city)) {
        showStatus("「当前位置」仅本次会话保留在收藏中，刷新后自动移出。", 3500);
      }
    }
    lsSet(LS_FAVORITES, favorites.filter(function (c) { return !isEphemeral(c); }));
    needsDraw = true; // 收藏金色标记/标签要立刻反映到地球仪
    renderFavorites();
    renderCityList();
    var btn = document.getElementById("favBtn");
    if (btn && state.selected && cityKey(state.selected) === key) {
      var on = isFavorite(city);
      btn.textContent = on ? "★ 已收藏" : "☆ 收藏";
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    }
  }

  // 多城市对比（2–5 个）：选择保存在本机；首次使用默认带上前几个收藏城市，
  // 用户增删后以保存的选择为准（删空也尊重，不再自动带收藏）。
  var COMPARE_MAX = 5;
  var compareCities = (function () {
    var raw = lsGet(LS_COMPARE, null);
    var list = Array.isArray(raw) ? raw : favorites.slice(0, 3);
    var seen = {}, out = [];
    list.forEach(function (c) {
      if (!validCity(c) || c.ephemeral || c.name === "当前位置" ||
          out.length >= COMPARE_MAX) return;
      c = canonicalCity(slimCity(c));
      if (!seen[cityKey(c)]) { seen[cityKey(c)] = true; out.push(slimCity(c)); }
    });
    return out;
  })();
  var compareData = {}; // cityKey -> {city, fc, aq, fromCache, savedAt, error, loading}
  var compareSeq = 0;   // 对比列表变化后旧批次结果不许回填

  // 城市详情缓存：打开先显示缓存再后台刷新，断网时显示缓存并注明时间
  var detailCache = (function () {
    var raw = lsGet(LS_DETAIL_CACHE, {});
    var cache = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    // 清理旧版本可能落盘的定位「当前位置」缓存（近似坐标不该持久化）
    var purged = false;
    Object.keys(cache).forEach(function (k) {
      if (k.indexOf("当前位置|") === 0) { delete cache[k]; purged = true; }
    });
    if (purged) lsSet(LS_DETAIL_CACHE, cache);
    return cache;
  })();
  function getCachedDetail(city) {
    if (isEphemeral(city)) return null; // 临时定位位置不读不写详情缓存
    var entry = detailCache[cityKey(city)];
    if (!entry || !entry.fc || !entry.fc.current || !isNum(entry.savedAt)) return null;
    return entry;
  }
  // AQI 独立新鲜度：空气质量接口失败回退旧值时必须标注数据时间，
  // 不能把前一天的 AQI 当成当前值无声显示。旧缓存没有 aqSavedAt
  // 时保守视为时间未知、可能已过期。
  function aqMetaFor(aq, aqSavedAt, fetchFailed) {
    if (!aq || !aq.current) return { aqSavedAt: null, aqStale: false };
    var stale = !!fetchFailed || !isNum(aqSavedAt) ||
      Date.now() - aqSavedAt > TEMP_FRESH_MS;
    return { aqSavedAt: isNum(aqSavedAt) ? aqSavedAt : null, aqStale: stale };
  }
  function aqStaleNote(meta) {
    if (!meta || !meta.aqStale) return "";
    return isNum(meta.aqSavedAt) ?
      "AQI 数据于 " + fmtCacheTime(meta.aqSavedAt).slice(5) + "，可能已过期" :
      "AQI 数据时间未知，可能已过期";
  }
  // 24 小时槽位对齐：固定以当前整点起 24 个时间槽，缺失的小时留空断线，
  // 不借用第 25 个时间点补位（否则横轴时间间距失真）。时间字符串是
  // 城市当地时间，按 UTC 组件解析只为做小时差，不涉及时区换算。
  function parseHourEpoch(str) {
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})/.exec(String(str || ""));
    if (!m) return null;
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4]) / 3600000;
  }
  function hourlySlots(hourly, currentTime) {
    var slots = [];
    for (var k = 0; k < 24; k++) slots.push({ label: "", temp: null, precip: null });
    if (!hourly || !Array.isArray(hourly.time)) return slots;
    var start = parseHourEpoch(currentTime);
    if (start === null && hourly.time.length) start = parseHourEpoch(hourly.time[0]);
    if (start === null) return slots;
    var byHour = {};
    hourly.time.forEach(function (t, i) {
      var e = parseHourEpoch(t);
      if (e !== null && byHour[e] === undefined) byHour[e] = i;
    });
    for (var s = 0; s < 24; s++) {
      var d = new Date((start + s) * 3600000);
      var hh = d.getUTCHours();
      slots[s].label = (hh < 10 ? "0" : "") + hh + ":00";
      var idx = byHour[start + s];
      if (idx === undefined) continue; // 缺失小时：槽位留空，曲线断线
      if (Array.isArray(hourly.temperature_2m) && isNum(hourly.temperature_2m[idx])) {
        slots[s].temp = hourly.temperature_2m[idx];
      }
      if (Array.isArray(hourly.precipitation_probability) &&
          isNum(hourly.precipitation_probability[idx])) {
        slots[s].precip = hourly.precipitation_probability[idx];
      }
    }
    return slots;
  }
  // 详情缓存只留渲染需要的部分：hourly 原始数据是 10 天 × 24 小时，
  // 曲线只画从当前整点起 24 小时，裁剪后缓存体积降一个数量级。
  function slimDetailForCache(fc) {
    try {
      var copy = JSON.parse(JSON.stringify(fc));
      var hourly = copy.hourly;
      if (hourly && Array.isArray(hourly.time)) {
        // 只保留当前整点起 24 小时槽位内的数据：缺失小时不拿第 25 点补位，
        // 缓存里的时间与槽位对齐，曲线断线位置才真实
        var start = parseHourEpoch(copy.current && copy.current.time);
        if (start === null && hourly.time.length) start = parseHourEpoch(hourly.time[0]);
        if (start !== null) {
          var keep = [];
          hourly.time.forEach(function (t, i) {
            var e = parseHourEpoch(t);
            if (e !== null && e >= start && e < start + 24) keep.push(i);
          });
          Object.keys(hourly).forEach(function (k) {
            if (Array.isArray(hourly[k])) {
              hourly[k] = keep.map(function (i) { return hourly[k][i]; });
            }
          });
        }
      }
      return copy;
    } catch (e) { return fc; }
  }
  // 请求版本守卫：每个数据请求发出时领一个单调递增序号作为数据版本
  // （同毫秒发出的请求靠时间戳分不出先后，序号可以），旧请求晚返回时
  // 不得覆写更新的数据。时间戳只管缓存新鲜度，不管版本先后。
  var dataSeq = 0;
  function nextDataSeq() { return ++dataSeq; }
  var detailCacheVer = {}; // cityKey -> 已写入缓存的请求序号
  function saveCachedDetail(city, fc, aq, reqSeq, fetchedAt, aqSavedAt) {
    if (isEphemeral(city)) return; // 临时定位位置不落盘
    var key = cityKey(city);
    if (isNum(reqSeq) && detailCacheVer[key] > reqSeq) return; // 旧响应不覆写新缓存
    if (isNum(reqSeq)) detailCacheVer[key] = reqSeq;
    detailCache[key] = {
      savedAt: isNum(fetchedAt) ? fetchedAt : Date.now(),
      fc: slimDetailForCache(fc), aq: aq || null,
      aqSavedAt: aq && isNum(aqSavedAt) ? aqSavedAt : null
    };
    var keys = Object.keys(detailCache);
    if (keys.length > DETAIL_CACHE_MAX) {
      keys.sort(function (a, b) {
        return (detailCache[a].savedAt || 0) - (detailCache[b].savedAt || 0);
      });
      keys.slice(0, keys.length - DETAIL_CACHE_MAX).forEach(function (k) {
        delete detailCache[k];
      });
    }
    if (!lsSet(LS_DETAIL_CACHE, detailCache)) {
      // 配额不足：只保留最近一半再试一次
      var rest = Object.keys(detailCache).sort(function (a, b) {
        return (detailCache[a].savedAt || 0) - (detailCache[b].savedAt || 0);
      });
      rest.slice(0, Math.ceil(rest.length / 2)).forEach(function (k) {
        delete detailCache[k];
      });
      lsSet(LS_DETAIL_CACHE, detailCache);
    }
  }

  // 标记温度缓存：打开先用缓存着色，后台刷新覆盖；断网时保留缓存温度
  (function loadTempsCache() {
    var raw = lsGet(LS_TEMPS_CACHE, null);
    if (!raw || typeof raw !== "object") return;
    var temps = raw.temps || {}, at = raw.at || {};
    Object.keys(temps).forEach(function (k) {
      if (isNum(temps[k]) && isNum(at[k])) {
        state.temps[k] = temps[k]; state.tempsAt[k] = at[k];
      }
    });
  })();
  function saveTempsCache() {
    // 只保留最近 500 条：搜索过的城市温度会一直累积，不裁剪会慢慢撑大缓存
    var keys = Object.keys(state.temps);
    if (keys.length > 500) {
      keys.sort(function (a, b) { return (state.tempsAt[a] || 0) - (state.tempsAt[b] || 0); });
      keys.slice(0, keys.length - 500).forEach(function (k) {
        delete state.temps[k]; delete state.tempsAt[k]; delete state.tempsVer[k];
      });
    }
    // 临时定位位置的温度只在内存，落盘时过滤掉其近似坐标键
    var tempsOut = {}, atOut = {};
    Object.keys(state.temps).forEach(function (k) {
      if (ephemeralTempKeys[k]) return;
      tempsOut[k] = state.temps[k]; atOut[k] = state.tempsAt[k];
    });
    lsSet(LS_TEMPS_CACHE, { temps: tempsOut, at: atOut });
  }

  // ---------- 工具函数 ----------
  function $(sel) { return document.querySelector(sel); }
  function fmt(n, digits) {
    if (n === null || n === undefined || isNaN(n)) return "—";
    return Number(n).toFixed(digits === undefined ? 0 : digits);
  }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  // WMO 天气代码 -> 中文描述与图标
  var WEATHER = {
    0: ["晴", "☀️"], 1: ["大部晴朗", "🌤️"], 2: ["多云", "⛅"], 3: ["阴", "☁️"],
    45: ["雾", "🌫️"], 48: ["雾凇", "🌫️"],
    51: ["毛毛雨", "🌦️"], 53: ["毛毛雨", "🌦️"], 55: ["毛毛雨", "🌦️"],
    56: ["冻毛毛雨", "🌧️"], 57: ["冻毛毛雨", "🌧️"],
    61: ["小雨", "🌧️"], 63: ["中雨", "🌧️"], 65: ["大雨", "🌧️"],
    66: ["冻雨", "🌧️"], 67: ["冻雨", "🌧️"],
    71: ["小雪", "🌨️"], 73: ["中雪", "❄️"], 75: ["大雪", "❄️"], 77: ["雪粒", "🌨️"],
    80: ["阵雨", "🌦️"], 81: ["阵雨", "🌧️"], 82: ["暴雨", "⛈️"],
    85: ["阵雪", "🌨️"], 86: ["阵雪", "❄️"],
    95: ["雷阵雨", "⛈️"], 96: ["雷阵雨伴冰雹", "⛈️"], 99: ["强雷阵雨伴冰雹", "⛈️"]
  };
  function weatherText(code) { return (WEATHER[code] || ["未知", "🌡️"])[0]; }
  function weatherIcon(code, isDay) {
    if (isDay === 0 && (code === 0 || code === 1)) return "🌙"; // 夜间晴天别显示太阳
    return (WEATHER[code] || ["未知", "🌡️"])[1];
  }
  // 风向角度 -> 中文方位
  function windDir(deg) {
    if (deg === null || deg === undefined || isNaN(deg)) return "";
    var dirs = ["北", "东北", "东", "东南", "南", "西南", "西", "西北"];
    var norm = ((deg % 360) + 360) % 360; // 负角度 / 超过 360 度也要归一化
    return dirs[Math.round(norm / 45) % 8] + "风";
  }
  // 紫外线等级
  function uvLevel(uv) {
    if (uv === null || uv === undefined || isNaN(uv)) return "—";
    if (uv < 3) return "低";
    if (uv < 6) return "中等";
    if (uv < 8) return "高";
    if (uv < 11) return "很高";
    return "极高";
  }
  // AQI（美国标准）等级
  function aqiLevel(aqi) {
    if (aqi === null || aqi === undefined || isNaN(aqi)) return "—";
    if (aqi <= 50) return "优";
    if (aqi <= 100) return "良";
    if (aqi <= 150) return "轻度污染";
    if (aqi <= 200) return "中度污染";
    if (aqi <= 300) return "重度污染";
    return "严重污染";
  }
  // 温度 -> 标记颜色（冷蓝到热红）
  function tempColor(t) {
    if (t === null || t === undefined || isNaN(t)) return palette().unknownTemp;
    var stops = [
      [-25, [59, 111, 224]], [-5, [57, 194, 215]], [10, [63, 214, 143]],
      [22, [255, 209, 102]], [32, [255, 123, 84]], [42, [229, 72, 77]]
    ];
    if (t <= stops[0][0]) return rgb(stops[0][1]);
    for (var i = 1; i < stops.length; i++) {
      if (t <= stops[i][0]) {
        var a = stops[i - 1], b = stops[i];
        var f = (t - a[0]) / (b[0] - a[0]);
        return rgb([0, 1, 2].map(function (k) { return Math.round(a[1][k] + (b[1][k] - a[1][k]) * f); }));
      }
    }
    return rgb(stops[stops.length - 1][1]);
    function rgb(c) { return "rgb(" + c[0] + "," + c[1] + "," + c[2] + ")"; }
  }

  // ---------- 数据请求 ----------
  function fetchJSON(url) {
    // 15 秒超时：接口挂住时不能让页面无限停在“正在加载”
    var controller = window.AbortController ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, 15000) : null;
    function done() { if (timer) clearTimeout(timer); }
    return fetch(url, controller ? { signal: controller.signal } : undefined)
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json(); // 计时器覆盖到正文解析完成：响应头到了、正文卡住也要超时
      })
      .then(function (data) { done(); return data; })
      .catch(function (err) {
        done();
        if (err && err.name === "AbortError") throw new Error("请求超时");
        throw err;
      });
  }
  // 当前标签页 + 省份/国家筛选下的可见城市
  function visibleCities() {
    return CITIES.filter(function (c) {
      return c.region === state.tab &&
        (state.admin === "全部" || c.admin === state.admin);
    });
  }
  // 批量拉取可见城市当前温度：每批最多 100 个地点一个请求，逐批渲染；
  // 未拉取温度的标记在地球仪上显示为中性色，点选时再拉详情。
  var tempLoadSeq = 0;
  function loadMarkerTemps(force) {
    // 可见城市 + 收藏城市（收藏栏也要显示温度）；缓存新鲜时不重复请求，
    // force 时后台刷新覆盖缓存，失败则保留缓存温度
    var seen = {}, pool = [];
    visibleCities().concat(favorites)
      .concat(state.selected ? [state.selected] : []).forEach(function (c) {
      if (isEphemeral(c)) return; // 定位位置不进批量温度与温度缓存
      var k = c.lat + "," + c.lon;
      if (!seen[k]) { seen[k] = true; pool.push(c); }
    });
    var now = Date.now();
    var list = pool.filter(function (c) {
      var k = c.lat + "," + c.lon;
      return force || state.temps[k] === undefined ||
        !state.tempsAt[k] || now - state.tempsAt[k] > TEMP_FRESH_MS;
    });
    if (!list.length) { renderCityList(); renderFavorites(); return Promise.resolve(); }
    var seq = ++tempLoadSeq;
    // 版本号在调用时领取、整批分片共用：分片是串行发的，若在分片执行时
    // 才领号，晚发的分片会误判为比期间的详情请求更新，覆写新温度
    var reqSeq = nextDataSeq();
    var chunks = [];
    for (var i = 0; i < list.length; i += 100) chunks.push(list.slice(i, i + 100));
    var chain = Promise.resolve();
    chunks.forEach(function (chunk) {
      chain = chain.then(function () {
        if (seq !== tempLoadSeq) return; // 筛选已切换，放弃旧批次
        var lats = chunk.map(function (c) { return c.lat; }).join(",");
        var lons = chunk.map(function (c) { return c.lon; }).join(",");
        // 只取当前温度，不需要 timezone=auto（多点请求按坐标数计配额，能省则省）
        var url = "https://api.open-meteo.com/v1/forecast?latitude=" + lats +
          "&longitude=" + lons + "&current=temperature_2m";
        var fetchedAt = Date.now();
        return fetchJSON(url).then(function (data) {
          var arr = Array.isArray(data) ? data : [data];
          arr.forEach(function (item, j) {
            if (item && item.current && chunk[j] &&
                isNum(item.current.temperature_2m)) {
              var k = chunk[j].lat + "," + chunk[j].lon;
              // 旧批量请求晚返回不得覆写详情等更新来源写入的温度
              if (state.tempsVer[k] > reqSeq) return;
              state.tempsVer[k] = reqSeq;
              state.temps[k] = item.current.temperature_2m;
              state.tempsAt[k] = fetchedAt;
            }
          });
          saveTempsCache();
          needsDraw = true; // 标记颜色/标签温度更新
          renderCityList();
          renderFavorites();
        }).catch(function () { /* 单批失败不阻塞：有缓存显示缓存，无缓存显示中性色 */ });
      });
    });
    return chain;
  }
  // ---------- 气象数据层（详情与对比共用；v0.7 图层/时间轴也走这里） ----------
  // 统一入口 fetchCityWeather(city, forceNew, cycleId) -> Promise<{fc, aq, fromCache, savedAt, aqSavedAt, aqStale, seq, error?}>
  // 约定（为 v0.7 热力图/时间轴预留，届时在此层扩展批量图层数据接口）：
  // - 配额：缓存新鲜（30 分钟）直接返回不发请求；同城并发共享一个请求；
  //   批量场景由调用方限并发（如对比限 2），图层数据应走多坐标批量接口而非逐城请求。
  // - 缓存：详情缓存与版本守卫（旧请求不覆写新数据）都在此层，调用方不直接写缓存。
  // - 移动端：返回数据已裁剪（hourly 只保留需要的字段），渲染层按需取 24 小时窗口。
  var detailInFlight = {}; // cityKey -> {promise, force}，同城并发共享一个请求
  var cycleResults = {};   // cityKey -> {cycle, promise}，同一刷新周期内共享结果
  function fetchCityWeather(city, forceNew, cycleId) {
    var key = cityKey(city);
    var cached = getCachedDetail(city);
    if (cached && !forceNew && Date.now() - cached.savedAt < TEMP_FRESH_MS) {
      var meta0 = aqMetaFor(cached.aq, cached.aqSavedAt, false);
      return Promise.resolve({ fc: cached.fc, aq: cached.aq,
        fromCache: true, savedAt: cached.savedAt,
        aqSavedAt: meta0.aqSavedAt, aqStale: meta0.aqStale,
        seq: detailCacheVer[key] || 0 });
    }
    // 同一次刷新（cycleId 相同）同一城市只发一次请求：详情与对比共享
    // 同一份结果，哪怕对比限并发排队时详情请求已经先完成
    if (cycleId && cycleResults[key] && cycleResults[key].cycle === cycleId) {
      return cycleResults[key].promise;
    }
    var existing = detailInFlight[key];
    // 已有强制刷新在飞时，后来的强制刷新（同城同时是选中城市与对比城市
    // 点刷新）共享它，不再各发一次导致详情与对比表数据不一致；
    // 已有的是普通请求、后来要求强制刷新时才另发（用户明确要最新数据）
    if (existing && (!forceNew || existing.force)) {
      if (cycleId) cycleResults[key] = { cycle: cycleId, promise: existing.promise };
      return existing.promise;
    }
    var fetchedAt = Date.now();
    var reqSeq = nextDataSeq();
    var forecastUrl = "https://api.open-meteo.com/v1/forecast?latitude=" + city.lat +
      "&longitude=" + city.lon +
      "&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m,wind_direction_10m" +
      // hourly 只取曲线与对比需要的温度、降水概率，未用字段不请求（省流量与缓存体积）
      "&hourly=temperature_2m,precipitation_probability" +
      "&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max,precipitation_probability_max" +
      "&timezone=auto&forecast_days=10";
    var aqUrl = "https://air-quality-api.open-meteo.com/v1/air-quality?latitude=" + city.lat +
      "&longitude=" + city.lon + "&current=us_aqi,pm2_5";
    var aqFailed = false;
    var aqPromise = fetchJSON(aqUrl).catch(function () { aqFailed = true; return null; });
    var request = Promise.all([fetchJSON(forecastUrl), aqPromise]).then(function (res) {
      if (!res[0] || !res[0].current) throw new Error("数据为空");
      // 空气质量接口失败时保留旧缓存的 AQI 不覆写成 null，但要带上
      // 它的原始数据时间并标过期，界面注明，不能无声当当前值显示
      var aqSavedAt = null;
      if (res[1]) aqSavedAt = fetchedAt;
      else if (cached && cached.aq) {
        res[1] = cached.aq;
        aqSavedAt = isNum(cached.aqSavedAt) ? cached.aqSavedAt : null;
      }
      var meta = aqMetaFor(res[1], aqSavedAt, aqFailed);
      saveCachedDetail(city, res[0], res[1], reqSeq, fetchedAt, aqSavedAt);
      // 详情温度同步回标记/列表缓存（旧请求晚返回不覆写更新的温度；
      // 定位位置的温度只进内存，saveTempsCache 落盘时过滤其坐标键）
      if (isNum(res[0].current.temperature_2m)) {
        var tk = city.lat + "," + city.lon;
        if (isEphemeral(city)) ephemeralTempKeys[tk] = true;
        if (!(state.tempsVer[tk] > reqSeq)) {
          state.tempsVer[tk] = reqSeq;
          state.temps[tk] = res[0].current.temperature_2m;
          state.tempsAt[tk] = fetchedAt;
          saveTempsCache();
          renderCityList();
          renderFavorites();
        }
      }
      return { fc: res[0], aq: res[1], fromCache: false, savedAt: fetchedAt,
        aqSavedAt: meta.aqSavedAt, aqStale: meta.aqStale, seq: reqSeq };
    }).catch(function (err) {
      // 有缓存时降级返回缓存并带上错误，调用方决定提示方式；无缓存才抛错
      if (cached) {
        var meta = aqMetaFor(cached.aq, cached.aqSavedAt, false);
        return { fc: cached.fc, aq: cached.aq, fromCache: true,
          savedAt: cached.savedAt, error: err,
          aqSavedAt: meta.aqSavedAt, aqStale: meta.aqStale,
          seq: detailCacheVer[key] || 0 };
      }
      throw err;
    });
    detailInFlight[key] = { promise: request, force: !!forceNew };
    if (cycleId) cycleResults[key] = { cycle: cycleId, promise: request };
    var clearInFlight = function () {
      if (detailInFlight[key] && detailInFlight[key].promise === request) {
        delete detailInFlight[key];
      }
    };
    request.then(clearInFlight, clearInFlight);
    return request;
  }

  // 拉取单个城市详情并渲染：有本地缓存时先立即显示缓存再后台刷新；
  // 刷新失败保留缓存并注明时间；快速切换城市时旧请求的结果不许覆盖
  // 新选中的城市（detailSeq 竞态防护）。
  var detailSeq = 0;
  function loadCityDetail(city, force, cycleId) {
    var key = cityKey(city);
    var seq = ++detailSeq;
    // 换了城市就清掉旧详情的主题重画记录，避免切换主题时把上一个城市画回来
    if (lastDetailRender && cityKey(lastDetailRender.city) !== key) lastDetailRender = null;
    var cached = getCachedDetail(city);
    // 缓存还新鲜（30 分钟内）且非强制刷新：直接用缓存，不重复请求接口。
    // 每小时自动刷新和手动刷新走 force=true，不受影响。
    if (cached && !force && Date.now() - cached.savedAt < TEMP_FRESH_MS) {
      renderDetail(city, cached.fc, cached.aq, null, false,
        aqMetaFor(cached.aq, cached.aqSavedAt, false));
      return Promise.resolve();
    }
    if (cached) {
      renderDetail(city, cached.fc, cached.aq,
        "📦 显示本地缓存（缓存于 " + fmtCacheTime(cached.savedAt) + "），正在后台刷新…", false,
        aqMetaFor(cached.aq, cached.aqSavedAt, false));
    } else {
      detailEl.innerHTML = '<p class="placeholder">正在加载 ' + esc(city.name) + ' 的天气…</p>';
    }
    return fetchCityWeather(city, force, cycleId).then(function (res) {
      if (seq !== detailSeq) return; // 已切换到别的城市，不覆盖当前详情
      if (res.error && cached) {
        renderDetail(city, res.fc, res.aq,
          "⚠️ 网络刷新失败（" + res.error.message + "），显示本地缓存（缓存于 " +
          fmtCacheTime(res.savedAt) + "）", true,
          { aqSavedAt: res.aqSavedAt, aqStale: res.aqStale });
        return;
      }
      renderDetail(city, res.fc, res.aq, null, false,
        { aqSavedAt: res.aqSavedAt, aqStale: res.aqStale });
    }).catch(function (err) {
      if (seq !== detailSeq) return;
      detailEl.innerHTML =
        '<div class="error-box"><p>😢 ' + esc(city.name) + ' 的天气数据加载失败（' + esc(err.message) +
        '）。<br>请检查网络连接后重试。</p>' +
        '<button class="retry-btn" id="retryBtn" type="button">重试</button></div>';
      document.getElementById("retryBtn").addEventListener("click", function () {
        loadCityDetail(city, true);
      });
    });
  }

  // ---------- 详情渲染 ----------
  function renderDetail(city, fc, aq, notice, showRetry, aqMeta) {
    lastDetailRender = { city: city, fc: fc, aq: aq, notice: notice,
      showRetry: showRetry, aqMeta: aqMeta };
    var cur = (fc && fc.current) || {};
    var daily = (fc && fc.daily) || {};
    var hourly = (fc && fc.hourly) || {};
    var aqi = aq && aq.current ? aq.current.us_aqi : null;
    var pm25 = aq && aq.current ? aq.current.pm2_5 : null;
    var todayUv = daily.uv_index_max ? daily.uv_index_max[0] : null;
    var sunrise = daily.sunrise && daily.sunrise[0] ? String(daily.sunrise[0]).slice(11, 16) : "—";
    var sunset = daily.sunset && daily.sunset[0] ? String(daily.sunset[0]).slice(11, 16) : "—";
    var sub = [city.admin, city.en, fc && fc.timezone].filter(Boolean).join(" · ");
    var fav = isFavorite(city);
    var inCompare = isInCompare(city);
    // 缺失值只显示“—”，不拼单位（避免“—°C”这类怪显示）
    function withUnit(v, unit, digits) {
      return v === null || v === undefined || isNaN(v) ? "—" : fmt(v, digits) + unit;
    }

    var html = "";
    if (notice) {
      html += '<div class="cache-note">' + esc(notice) +
        (showRetry ? ' <button class="cache-retry" id="cacheRetryBtn" type="button">重试刷新</button>' : "") +
        "</div>";
    }
    html += '<div class="detail-head"><div><h2>' + weatherIcon(cur.weather_code, cur.is_day) + " " + esc(city.name) +
      '</h2><div class="sub">' + esc(sub) + '</div>' +
      '<div class="detail-actions"><button class="fav-btn' + (fav ? " active" : "") +
      '" id="favBtn" type="button" aria-pressed="' +
      (fav ? "true" : "false") + '">' + (fav ? "★ 已收藏" : "☆ 收藏") + "</button>" +
      '<button class="compare-btn' + (inCompare ? " active" : "") +
      '" id="compareBtn" type="button" aria-pressed="' + (inCompare ? "true" : "false") + '">' +
      (inCompare ? "✓ 已加入对比" : "⇄ 加入对比") + "</button></div></div>" +
      '<div style="text-align:right"><div class="big-temp">' + fmt(cur.temperature_2m) + '°</div>' +
      '<div class="condition">' + weatherText(cur.weather_code) + "</div></div></div>";

    html += '<div class="grid">';
    html += card("体感温度", withUnit(cur.apparent_temperature, "°C"));
    html += card("相对湿度", withUnit(cur.relative_humidity_2m, "%"));
    html += card("风速", withUnit(cur.wind_speed_10m, " km/h"), windDir(cur.wind_direction_10m));
    html += card("紫外线（今日最高）", fmt(todayUv, 1),
      todayUv == null || isNaN(todayUv) ? "暂无数据" : uvLevel(todayUv));
    var aqiNote = aqi == null || isNaN(aqi) ? "暂无数据" :
      aqiLevel(aqi) + (pm25 != null && !isNaN(pm25) ? " · PM2.5 " + fmt(pm25) : "");
    if (aqi != null && !isNaN(aqi) && aqStaleNote(aqMeta)) {
      aqiNote += " · " + aqStaleNote(aqMeta);
    }
    html += card("空气质量 AQI", fmt(aqi), aqiNote);
    html += card("日出 / 日落", sunrise + " / " + sunset);
    html += "</div>";

    html += '<h3 class="section-title">未来 24 小时温度</h3><canvas id="hourlyChart"></canvas>';

    html += '<h3 class="section-title">未来 10 天预报</h3><div class="daily">';
    var weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
    var dCodes = daily.weather_code || [];
    var dMins = daily.temperature_2m_min || [];
    var dMaxs = daily.temperature_2m_max || [];
    (daily.time || []).forEach(function (dateStr, i) {
      dateStr = String(dateStr);
      var d = new Date(dateStr + "T00:00:00");
      var label = i === 0 ? "今天" : (isNaN(d.getTime()) ? "" : weekdays[d.getDay()]);
      var rain = daily.precipitation_probability_max ? daily.precipitation_probability_max[i] : null;
      html += '<div class="daily-row"><span>' + label + " " + esc(dateStr.slice(5)) + "</span>" +
        '<span class="cond">' + weatherIcon(dCodes[i]) + " " + weatherText(dCodes[i]) + "</span>" +
        '<span class="rain">' + (rain != null && !isNaN(rain) ? "💧" + fmt(rain) + "%" : "") + "</span>" +
        '<span class="range">' + fmt(dMins[i]) + "° ~ " +
        fmt(dMaxs[i]) + "°</span></div>";
    });
    html += "</div>";
    html += '<p class="updated">数据更新时间：' +
      esc(cur.time ? String(cur.time).replace("T", " ") : "—") +
      "（当地时间）· 来源 Open-Meteo</p>";
    detailEl.innerHTML = html;
    document.getElementById("favBtn").addEventListener("click", function () {
      toggleFavorite(city);
    });
    document.getElementById("compareBtn").addEventListener("click", function () {
      toggleCompare(city);
    });
    var cacheRetryBtn = document.getElementById("cacheRetryBtn");
    if (cacheRetryBtn) {
      cacheRetryBtn.addEventListener("click", function () { loadCityDetail(city, true); });
    }

    drawHourlyChart(hourly, cur.time);
    function card(label, value, note) {
      return '<div class="card"><div class="label">' + label + '</div><div class="value">' +
        value + "</div>" + (note ? '<div class="note">' + esc(note) + "</div>" : "") + "</div>";
    }
  }

  // 24 小时温度曲线（Canvas 手绘，零依赖）：固定 24 个时间槽位，
  // 缺失小时断线，不借用第 25 个时间点补位（横轴间距才真实）
  function drawHourlyChart(hourly, currentTime) {
    var canvas = document.getElementById("hourlyChart");
    if (!canvas || !hourly || !Array.isArray(hourly.time)) return;
    var slots = hourlySlots(hourly, currentTime);
    var temps = slots.map(function (sl) { return sl.temp; })
      .filter(function (t) { return t !== null; });
    if (temps.length < 2) return;

    var dpr = window.devicePixelRatio || 1;
    var w = canvas.clientWidth, h = canvas.clientHeight;
    canvas.width = w * dpr; canvas.height = h * dpr;
    var c = canvas.getContext("2d");
    c.scale(dpr, dpr);

    var min = Math.min.apply(null, temps), max = Math.max.apply(null, temps);
    if (max - min < 4) { max += 2; min -= 2; }
    var padL = 46, padR = 12, padT = 22, padB = 26; // 左边留足：-18° 刻度与首点标签不贴字
    function X(i) { return padL + (w - padL - padR) * i / 23; }
    function Y(t) { return padT + (h - padT - padB) * (1 - (t - min) / (max - min)); }

    // 网格线与纵轴刻度
    c.strokeStyle = palette().chartGrid; c.fillStyle = palette().chartAxis;
    c.font = "11px sans-serif"; c.lineWidth = 1;
    c.textAlign = "right";
    [min, (min + max) / 2, max].forEach(function (t) {
      c.beginPath(); c.moveTo(padL, Y(t)); c.lineTo(w - padR, Y(t)); c.stroke();
      c.fillText(Math.round(t) + "°", padL - 7, Y(t) + 4);
    });
    c.textAlign = "left";
    // 连续槽位分段：缺失槽断开，面积与折线都按段画
    var segments = [], seg = [];
    slots.forEach(function (sl, i) {
      if (sl.temp === null) { if (seg.length) segments.push(seg); seg = []; }
      else seg.push(i);
    });
    if (seg.length) segments.push(seg);
    segments.forEach(function (idxs) {
      if (idxs.length < 2) return;
      c.beginPath();
      idxs.forEach(function (i, j) {
        j === 0 ? c.moveTo(X(i), Y(slots[i].temp)) : c.lineTo(X(i), Y(slots[i].temp));
      });
      c.lineTo(X(idxs[idxs.length - 1]), h - padB); c.lineTo(X(idxs[0]), h - padB);
      c.closePath();
      c.fillStyle = palette().chartArea; c.fill();
    });
    segments.forEach(function (idxs) {
      c.beginPath();
      idxs.forEach(function (i, j) {
        j === 0 ? c.moveTo(X(i), Y(slots[i].temp)) : c.lineTo(X(i), Y(slots[i].temp));
      });
      c.strokeStyle = palette().chartLine; c.lineWidth = 2; c.stroke();
    });
    // 数据点与标签（每 3 小时标一次；缺失槽只标时间不标温度）
    slots.forEach(function (sl, i) {
      if (i % 3 !== 0) return;
      var labelX = Math.max(20, Math.min(w - 20, X(i))); // 首尾标签不溢出画布
      if (sl.temp !== null) {
        c.beginPath(); c.arc(X(i), Y(sl.temp), 3, 0, Math.PI * 2);
        c.fillStyle = tempColor(sl.temp); c.fill();
        c.fillStyle = palette().chartLabel; c.textAlign = "center";
        c.fillText(Math.round(sl.temp) + "°", labelX, Y(sl.temp) - 8);
      }
      c.fillStyle = palette().chartAxis; c.textAlign = "center";
      c.fillText(sl.label, labelX, h - 8);
      c.textAlign = "left";
    });
  }

  // ---------- 地球仪（Canvas 正射投影） ----------
  var DEG = Math.PI / 180;
  // 经纬度 -> 单位球面三维坐标
  function toVec(lat, lon) {
    var la = lat * DEG, lo = lon * DEG;
    return [Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo)];
  }
  // 投影器：旋转的三角函数每帧只算一次，闭包内复用。
  // 返回 [x, y, z]，z>0 为正面可见。先绕 Y 轴转经度，再绕 X 轴转纬度。
  function makeProjector(cx, cy, radius) {
    var lon0 = state.rotLon * DEG, lat0 = state.rotLat * DEG;
    var cosLon = Math.cos(lon0), sinLon = Math.sin(lon0);
    var cosLat = Math.cos(lat0), sinLat = Math.sin(lat0);
    return function (vec) {
      var x1 = vec[0] * cosLon - vec[2] * sinLon;
      var z1 = vec[0] * sinLon + vec[2] * cosLon;
      var y2 = vec[1] * cosLat - z1 * sinLat;
      var z2 = vec[1] * sinLat + z1 * cosLat;
      return [cx + x1 * radius, cy - y2 * radius, z2];
    };
  }
  function project(vec, cx, cy, radius) {
    return makeProjector(cx, cy, radius)(vec);
  }
  // 经纬网球面坐标静态，启动预计算一次，不再每帧做三角函数
  var GRATICULE = [];
  (function () {
    var lat, lon, line;
    for (lon = -180; lon < 180; lon += 20) {
      line = [];
      for (lat = -90; lat <= 90; lat += 3) line.push(toVec(lat, lon));
      GRATICULE.push(line);
    }
    for (lat = -60; lat <= 60; lat += 20) {
      line = [];
      for (lon = -180; lon <= 180; lon += 3) line.push(toVec(lat, lon));
      GRATICULE.push(line);
    }
  })();
  // 城市球面坐标缓存（预置 + 搜索/收藏的非预置城市）
  var cityVecCache = {};
  function cityVec(city) {
    var k = cityKey(city);
    if (!cityVecCache[k]) cityVecCache[k] = toVec(city.lat, city.lon);
    return cityVecCache[k];
  }
  // 全球陆地轮廓（js/land.js，Natural Earth 110m，公共领域）：
  // 预计算单位球面坐标，并把过长的边按大圆弧加密（每段 ≤2.5°），
  // 保证多边形跨越地球边缘（临边）时裁剪准确、不拉横线。
  var LAND = (window.LAND_RINGS || []).map(function (ring) {
    var pts = [];
    var n = ring.length / 2;
    for (var i = 0; i < n; i++) {
      var a = toVec(ring[i * 2 + 1], ring[i * 2]);
      var j = (i + 1) % n;
      var b = toVec(ring[j * 2 + 1], ring[j * 2]);
      pts.push(a);
      var dot = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
      var ang = Math.acos(dot);
      var steps = Math.floor(ang / (2.5 * DEG));
      for (var s = 1; s <= steps; s++) {
        var f = s / (steps + 1);
        var sinAng = Math.sin(ang);
        var ka = Math.sin((1 - f) * ang) / sinAng;
        var kb = Math.sin(f * ang) / sinAng;
        pts.push([a[0] * ka + b[0] * kb, a[1] * ka + b[1] * kb, a[2] * ka + b[2] * kb]);
      }
    }
    return { pts: pts, ll: ring };
  });

  // 经纬度射线法判断点是否在环内（向北作射线数交点）。
  // 对含极点的南极洲环也成立，是下面临边补弧方向判定的基础。
  function pipLonLat(lon, lat, ll) {
    var inside = false;
    var n = ll.length / 2;
    for (var i = 0; i < n; i++) {
      var j = (i + 1) % n;
      var x1 = ll[i * 2], y1 = ll[i * 2 + 1];
      var x2 = ll[j * 2], y2 = ll[j * 2 + 1];
      while (x1 - lon > 180) x1 -= 360;
      while (x1 - lon < -180) x1 += 360;
      while (x2 - x1 > 180) x2 -= 360;
      while (x2 - x1 < -180) x2 += 360;
      if ((x1 > lon) !== (x2 > lon)) {
        var y = y1 + (lon - x1) * (y2 - y1) / (x2 - x1);
        if (y > lat) inside = !inside;
      }
    }
    return inside;
  }

  // 绘制陆地填充，返回海岸线路径（供昼夜压暗后再描边）。
  // 只画正面半球：边跨越临边时求交点，陆地在背面绕行的一段
  // 用沿临边的圆弧补齐。补弧走小弧还是大弧不能一刀切（海湾
  // 缺口与大洲切边两种情况都有），判定方法：取小弧中点略向
  // 盘内一点测是否在陆地内，在则走小弧；不在再测大弧中点，
  // 在则走大弧；都不在（缺口）走小弧。已用逐像素真值掩码
  // 在 12 个中心视角下验证，填充与真值一致（仅海岸线 1px 级
  // 光栅化差异）。
  function drawLand(cx, cy, radius, sun) {
    if (!LAND.length) return null;
    var lon0 = state.rotLon * DEG, lat0 = state.rotLat * DEG;
    var cosLon = Math.cos(lon0), sinLon = Math.sin(lon0);
    var cosLat = Math.cos(lat0), sinLat = Math.sin(lat0);
    var fill = new Path2D();
    var coast = new Path2D();
    // 临边方向 (mx,my) 略向盘内一点是否在该环内
    function insideNearLimb(mx, my, ll) {
      var x1 = mx * 0.98, y2 = my * 0.98, z2 = 0.199; // sqrt(1-0.98^2)
      var wy = y2 * cosLat + z2 * sinLat;
      var z1 = -y2 * sinLat + z2 * cosLat;
      var wx = x1 * cosLon + z1 * sinLon;
      var wz = -x1 * sinLon + z1 * cosLon;
      var lat = Math.asin(Math.max(-1, Math.min(1, wy))) / DEG;
      var lon = Math.atan2(wx, wz) / DEG;
      return pipLonLat(lon, lat, ll);
    }
    // 补弧方向：返回 ctx.arc 的 anticlockwise 参数
    function arcAnticlockwise(exitInfo, entryAng, entryIx, entryIy, ll) {
      var d = Math.atan2(Math.sin(entryAng - exitInfo.ang),
        Math.cos(entryAng - exitInfo.ang));
      var minorCCW = d < 0; // 小弧对应 canvas 角度递减
      var mx = exitInfo.ix + entryIx, my = exitInfo.iy + entryIy;
      var ml = Math.hypot(mx, my);
      if (ml < 1e-6) return true;
      mx /= ml; my /= ml;
      if (insideNearLimb(mx, my, ll)) return minorCCW;
      if (insideNearLimb(-mx, -my, ll)) return !minorCCW;
      return minorCCW;
    }
    LAND.forEach(function (ring) {
      var vec = ring.pts;
      var n = vec.length;
      // 投影结果写进环自带的复用缓冲区（每点 x,y,z,sx,sy 五个数），
      // 不再每帧为几千个陆地顶点新建临时对象
      if (!ring.buf) ring.buf = new Float64Array(n * 5);
      var buf = ring.buf;
      for (var i = 0; i < n; i++) {
        var v = vec[i];
        var x1 = v[0] * cosLon - v[2] * sinLon;
        var z1 = v[0] * sinLon + v[2] * cosLon;
        var y2 = v[1] * cosLat - z1 * sinLat;
        var z2 = v[1] * sinLat + z1 * cosLat;
        var o = i * 5;
        buf[o] = x1; buf[o + 1] = y2; buf[o + 2] = z2;
        buf[o + 3] = cx + x1 * radius; buf[o + 4] = cy - y2 * radius;
      }
      var started = false;     // 当前是否在正面描绘中
      var exitInfo = null;     // 最近一次穿出临边的信息，等待穿回时补弧
      var firstEntry = null;
      for (var k = 0; k < n; k++) {
        var oa = k * 5, ob = ((k + 1) % n) * 5;
        var az = buf[oa + 2], bz = buf[ob + 2];
        var aFront = az > 0, bFront = bz > 0;
        if (aFront) {
          if (!started) { fill.moveTo(buf[oa + 3], buf[oa + 4]); coast.moveTo(buf[oa + 3], buf[oa + 4]); started = true; }
          else { fill.lineTo(buf[oa + 3], buf[oa + 4]); coast.lineTo(buf[oa + 3], buf[oa + 4]); }
        }
        if (aFront !== bFront) {
          var t = az / (az - bz);
          var ix = buf[oa] + (buf[ob] - buf[oa]) * t;
          var iy = buf[oa + 1] + (buf[ob + 1] - buf[oa + 1]) * t;
          var len = Math.hypot(ix, iy) || 1;
          ix /= len; iy /= len;
          var sx = cx + ix * radius, sy = cy - iy * radius;
          var ang = Math.atan2(-iy, ix);
          if (aFront) {
            // 穿出临边：连到交点，记下位置
            fill.lineTo(sx, sy); coast.lineTo(sx, sy);
            exitInfo = { ang: ang, ix: ix, iy: iy }; started = false;
          } else {
            // 穿回正面：沿临边补弧到交点
            if (exitInfo !== null) {
              fill.arc(cx, cy, radius, exitInfo.ang, ang,
                arcAnticlockwise(exitInfo, ang, ix, iy, ring.ll));
              exitInfo = null;
            } else {
              fill.moveTo(sx, sy);
              if (firstEntry === null) firstEntry = { ang: ang, ix: ix, iy: iy };
            }
            coast.moveTo(sx, sy);
            started = true;
          }
        }
      }
      if (exitInfo !== null && firstEntry !== null) {
        // 环首在背面、环尾穿出：补弧回到最初的穿入点再闭合
        fill.arc(cx, cy, radius, exitInfo.ang, firstEntry.ang,
          arcAnticlockwise(exitInfo, firstEntry.ang, firstEntry.ix, firstEntry.iy, ring.ll));
      }
      if (started || exitInfo !== null) fill.closePath();
    });
    var landGrad = ctx.createRadialGradient(sun[0], sun[1], radius * 0.1, cx, cy, radius * 1.25);
    landGrad.addColorStop(0, palette().land[0]);
    landGrad.addColorStop(0.55, palette().land[1]);
    landGrad.addColorStop(1, palette().land[2]);
    ctx.fillStyle = landGrad;
    ctx.fill(fill, "evenodd");
    return coast;
  }

  // 太阳直射点（近似）：用于昼夜明暗渐变
  function sunVec(date) {
    var start = Date.UTC(date.getUTCFullYear(), 0, 0);
    var dayOfYear = Math.floor((date.getTime() - start) / 86400000);
    var decl = -23.44 * Math.cos((360 / 365) * (dayOfYear + 10) * DEG);
    var utcHours = date.getUTCHours() + date.getUTCMinutes() / 60;
    var sunLon = 180 - utcHours * 15;
    return toVec(decl, sunLon);
  }

  // 省会 / 直辖市 / 主要大城市：标签优先级高于普通地级市
  var MAJOR_CITIES = {};
  ("北京 天津 上海 重庆 石家庄 太原 呼和浩特 沈阳 长春 哈尔滨 南京 杭州 合肥 福州 " +
   "南昌 济南 郑州 武汉 长沙 广州 南宁 海口 成都 贵阳 昆明 拉萨 西安 兰州 西宁 " +
   "银川 乌鲁木齐 台北 香港 澳门 深圳 苏州 青岛 大连 厦门 宁波 无锡 佛山 东莞")
    .split(" ").forEach(function (n) { MAJOR_CITIES[n] = true; });

  var markerScreen = []; // 最近一帧标记的屏幕位置，用于点击命中
  function drawGlobe() {
    var dpr = window.devicePixelRatio || 1;
    var w = globe.clientWidth, h = globe.clientHeight;
    if (!w || !h) return;
    // 宽高任一变化都要重置画布，只查宽度会让高度变化时画面拉伸/模糊
    if (globe.width !== Math.round(w * dpr) || globe.height !== Math.round(h * dpr)) {
      globe.width = Math.round(w * dpr); globe.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    var cx = w / 2, cy = h / 2;
    var radius = Math.min(w, h) * 0.44 * state.zoom;
    var proj = makeProjector(cx, cy, radius);

    // 海洋底色 + 昼夜渐变。必须看太阳的 z：z<0 时太阳在地球背面，
    // 它的 (x,y) 投影会落回盘面中央，若直接拿来做高光，午夜半球
    // 正中央会被照亮。太阳在背面时把高光中心推到临边之外，
    // 只在晨昏线一侧留一点亮边，夜半球整体压暗（见下方 nightAlpha）。
    var sun = proj(sunVec(new Date()));
    var sunZ = sun[2];
    var sdx = sun[0] - cx, sdy = sun[1] - cy;
    var sLen = Math.hypot(sdx, sdy);
    var ux = sLen > 1e-6 ? sdx / sLen : 1, uy = sLen > 1e-6 ? sdy / sLen : 0;
    var hl = sunZ >= 0 ? [sun[0], sun[1]] :
      [cx + ux * radius * 1.25, cy + uy * radius * 1.25];
    var grad = ctx.createRadialGradient(hl[0], hl[1], radius * 0.1, cx, cy, radius * 1.25);
    grad.addColorStop(0, palette().ocean[0]);
    grad.addColorStop(0.55, palette().ocean[1]);
    grad.addColorStop(1, palette().ocean[2]);
    ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = grad; ctx.fill();
    ctx.strokeStyle = palette().rim; ctx.lineWidth = 1.5; ctx.stroke();

    // 陆地轮廓底图（Natural Earth），再叠经纬网
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.clip();
    var coastPath = drawLand(cx, cy, radius, hl);

    // 经纬网（每 20 度一条，球面坐标已预计算）
    ctx.strokeStyle = palette().graticule; ctx.lineWidth = 1;
    GRATICULE.forEach(function (line) {
      ctx.beginPath();
      var started = false;
      for (var i = 0; i < line.length; i++) {
        var p = proj(line[i]);
        if (p[2] > 0) { started ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); started = true; }
        else started = false;
      }
      ctx.stroke();
    });
    // 夜晚侧压暗：压暗中心在太阳反方向，强度随太阳 z 变化——
    // 太阳在正面（z→1）只压边缘一侧，太阳在背面（z→-1）整个夜半球压暗
    var nightDist = radius * (0.4 + 0.9 * Math.max(0, sunZ));
    var night = ctx.createRadialGradient(
      cx - ux * nightDist, cy - uy * nightDist, radius * 0.2,
      cx, cy, radius * 1.3);
    night.addColorStop(0, palette().night[0]);
    night.addColorStop(0.6, palette().night[1]);
    night.addColorStop(1, palette().night[2]);
    ctx.globalAlpha = 0.35 + 0.65 * Math.max(0, Math.min(1, (0.3 - sunZ) / 1.3));
    ctx.fillStyle = night;
    ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
    ctx.globalAlpha = 1;
    // 海岸线描边（压暗之后画，夜晚侧也看得清轮廓）
    if (coastPath) {
      ctx.strokeStyle = palette().coast; ctx.lineWidth = 1;
      ctx.stroke(coastPath);
    }
    ctx.restore();

    // 城市标记（按温度着色）+ 标签疏密优化：
    // 按缩放分级显示标签（选中 > 收藏 > 省会/大城市 > 普通地级市），
    // 标签按优先级贪心摆放、保持最小间距，重叠的次要标签自动隐藏，
    // 不用引线；标记大小随缩放收敛（sqrt 增长并封顶），放大不糊成一团。
    markerScreen = [];
    var favKeys = {};
    favorites.forEach(function (c) { favKeys[cityKey(c)] = true; });
    var zoom = state.zoom;
    var labelCandidates = [];
    // 绘制集合 = 预置城市 + 选中城市 + 收藏城市（去重）：搜索到的非预置
    // 城市（如京都、义乌）也要有标记和标签，不能在球面上隐身
    var drawSeen = {}, drawCities = [];
    CITIES.concat(favorites)
      .concat(state.selected ? [state.selected] : [])
      .forEach(function (c) {
        var k = cityKey(c);
        if (!drawSeen[k]) { drawSeen[k] = true; drawCities.push(c); }
      });
    var selectedKey = state.selected ? cityKey(state.selected) : null;
    drawCities.forEach(function (city) {
      var pt = proj(cityVec(city));
      if (pt[2] <= 0.02) return; // 背面不画
      var isSel = selectedKey !== null && cityKey(city) === selectedKey;
      var isFav = !!favKeys[cityKey(city)];
      var isMajor = !!MAJOR_CITIES[city.name] || city.region === "world";
      var t = state.temps[city.lat + "," + city.lon];
      // 标记半径：普通城市小而克制，放大时缓慢增长并封顶
      var r = isSel ? 6.5 :
        Math.min(isMajor || isFav ? 4.2 : 3.4,
          (isMajor || isFav ? 3.1 : 2.3) * Math.sqrt(zoom));
      ctx.beginPath(); ctx.arc(pt[0], pt[1], r, 0, Math.PI * 2);
      ctx.fillStyle = tempColor(t); ctx.fill();
      ctx.strokeStyle = isSel ? palette().selStroke :
        (isFav ? palette().favStroke : palette().markerStroke);
      ctx.lineWidth = isSel ? 2.5 : (isFav ? 1.6 : 1); ctx.stroke();
      markerScreen.push({ city: city, x: pt[0], y: pt[1], r: Math.max(r, 10) });

      // 标签资格：缩放不够时只留高优先级，普通地级市够放大（或已按省
      // 筛选到它所在省）才出现；画布外的不参与，避免边缘挤标签
      if (pt[0] < -10 || pt[0] > w + 10 || pt[1] < 14 || pt[1] > h + 10) return;
      var inFilteredAdmin = state.admin !== "全部" && city.admin === state.admin &&
        city.region === state.tab;
      var eligible = isSel || isFav ||
        (isMajor && zoom >= 1.2) ||
        (zoom >= 1.7) ||
        (inFilteredAdmin && zoom >= 1.45);
      if (!eligible) return;
      var priority = isSel ? 100 : isFav ? 90 : isMajor ? 60 : 35;
      if (inFilteredAdmin) priority += 15;
      if (t != null) priority += 3;
      // 越靠近画面中心越优先（二次惩罚）：放大看局部时，本地地级市要能
      // 赢过远处大城市，不能让南京/大阪挤掉吉林市/辽源的标签名额
      var centerDist = Math.hypot(pt[0] - cx, pt[1] - cy) / Math.max(w, h);
      priority += pt[2] * 5 - centerDist * centerDist * 180;
      labelCandidates.push({
        city: city, x: pt[0], y: pt[1], r: r, t: t,
        isSel: isSel, isFav: isFav, priority: priority
      });
    });

    // 标签摆放：高优先级先占位；每个标签依次试标记的上/下/右/左四个
    // 位置，任一位置与已放标签保持最小间距就放下，四个位置都挤才隐藏
    // 次要标签（不画引线）。选中城市最先摆放，永远可见。
    var maxLabels = zoom < 1.2 ? 6 : zoom < 1.6 ? 10 : zoom < 2.2 ? 14 : 18;
    labelCandidates.sort(function (a, b) { return b.priority - a.priority; });
    var placed = [];
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (var li = 0; li < labelCandidates.length && placed.length < maxLabels; li++) {
      var cand = labelCandidates[li];
      var text = (cand.isFav && !cand.isSel ? "★" : "") + cand.city.name +
        (cand.t != null ? " " + Math.round(cand.t) + "°" : "");
      ctx.font = (cand.isSel ? "bold 12.5px" : "11px") + " sans-serif";
      var tw = ctx.measureText(text).width;
      var boxW = tw + 10, boxH = cand.isSel ? 19 : 16;
      var anchors = [
        [cand.x - boxW / 2, cand.y - cand.r - boxH - 7],   // 上
        [cand.x - boxW / 2, cand.y + cand.r + 7],          // 下
        [cand.x + cand.r + 7, cand.y - boxH / 2],          // 右
        [cand.x - cand.r - boxW - 7, cand.y - boxH / 2]    // 左
      ];
      var boxX = null, boxY = null;
      for (var ai = 0; ai < anchors.length; ai++) {
        var ax = Math.max(2, Math.min(w - boxW - 2, anchors[ai][0]));
        var ay = Math.max(2, Math.min(h - boxH - 2, anchors[ai][1]));
        var clash = false;
        for (var pi = 0; pi < placed.length; pi++) {
          var p = placed[pi];
          if (ax < p.x + p.w + 6 && ax + boxW + 6 > p.x &&
              ay < p.y + p.h + 4 && ay + boxH + 4 > p.y) { clash = true; break; }
        }
        if (!clash) { boxX = ax; boxY = ay; break; }
      }
      if (boxX === null) continue; // 四个位置都挤，次要标签让位
      placed.push({ x: boxX, y: boxY, w: boxW, h: boxH });
      // 半透明底 + 细描边：压在陆地/海洋上都可读，又不糊
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(boxX, boxY, boxW, boxH, 5);
      else ctx.rect(boxX, boxY, boxW, boxH);
      ctx.fillStyle = cand.isSel ? palette().selLabelBg : palette().labelBg;
      ctx.fill();
      ctx.strokeStyle = cand.isSel ? palette().selLabelBorder : palette().labelBorder;
      ctx.lineWidth = 1; ctx.stroke();
      ctx.fillStyle = cand.isSel ? palette().selLabelText : palette().labelText;
      ctx.fillText(text, boxX + boxW / 2, boxY + boxH / 2 + 0.5);
    }
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
  }

  function normLon(lon) { return ((lon + 540) % 360) - 180; }
  // 动画循环：空闲时缓慢自转（按帧间隔 dt 计算，高刷屏不加速；
  // rotLon 随时归一化到 [-180,180]，挂机再久切城市也走最短路径）。
  // 放大看局部（zoom>1.3）或已按省份筛选时暂停自转，免得目标漂走。
  // 静止且无变化时不全帧重绘，只在 needsDraw 或每分钟（昼夜线移动）画一次。
  var lastTickAt = 0, lastDrawAt = 0;
  function tick(now) {
    now = now || performance.now();
    var dt = lastTickAt ? Math.min(0.1, (now - lastTickAt) / 1000) : 0;
    lastTickAt = now;
    var idle = Date.now() - state.lastInteract > 4000;
    var rotating = idle && !state.dragging && !state.animating &&
      state.zoom <= 1.3 && state.admin === "全部" && !document.hidden;
    if (rotating) {
      state.rotLon = normLon(state.rotLon + 1.8 * dt); // 1.8°/秒 ≈ 原 0.03°/帧@60Hz
      needsDraw = true;
    }
    if (state.dragging || state.animating || needsDraw ||
        now - lastDrawAt > 60000) {
      drawGlobe();
      needsDraw = false;
      lastDrawAt = now;
    }
    requestAnimationFrame(tick);
  }
  // 平滑把地球转到目标城市
  function rotateTo(city) {
    var targetLon = city.lon;
    var targetLat = Math.max(-60, Math.min(60, city.lat));
    var startLon = normLon(state.rotLon), startLat = state.rotLat;
    // 经度走最短路径：JS 负数 % 结果为负，必须双重取模，
    // 否则 rotLon 累积过大时 dLon 会落进 (-540,-180] 反向猛转
    var dLon = ((((targetLon - startLon) % 360) + 540) % 360) - 180;
    var dLat = targetLat - startLat;
    var start = performance.now(), duration = 750;
    state.animating = true;
    var token = (state.animToken = (state.animToken || 0) + 1);
    function step(now) {
      if (token !== state.animToken) return; // 已有新的旋转动画，旧的直接放弃
      var f = Math.min(1, (now - start) / duration);
      var ease = 1 - Math.pow(1 - f, 3);
      state.rotLon = normLon(startLon + dLon * ease);
      state.rotLat = startLat + dLat * ease;
      if (f < 1) requestAnimationFrame(step);
      else state.animating = false;
    }
    requestAnimationFrame(step);
  }

  // 拖动旋转 + 点击标记 + 滚轮/双指缩放
  var pointers = {};
  var dragMoved = 0, lastX = 0, lastY = 0, pinchDist = 0;
  globe.addEventListener("pointerdown", function (e) {
    if (e.pointerType === "mouse" && e.button !== 0) return; // 右键不误选/不拖动
    pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    state.dragging = true; dragMoved = 0;
    lastX = e.clientX; lastY = e.clientY;
    state.lastInteract = Date.now();
    // 上手拖动就取消正在进行的 rotateTo 动画，不跟手抢控制权
    if (state.animating) {
      state.animToken = (state.animToken || 0) + 1;
      state.animating = false;
    }
    globe.setPointerCapture(e.pointerId);
  });
  globe.addEventListener("pointermove", function (e) {
    if (!pointers[e.pointerId]) return;
    pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    var ids = Object.keys(pointers);
    state.lastInteract = Date.now();
    if (ids.length === 2) {
      // 双指捏合缩放
      var a = pointers[ids[0]], b = pointers[ids[1]];
      var dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchDist > 0) {
        state.zoom = Math.max(0.7, Math.min(5, state.zoom * dist / pinchDist));
      }
      pinchDist = dist; dragMoved += 10;
      return;
    }
    var dx = e.clientX - lastX, dy = e.clientY - lastY;
    lastX = e.clientX; lastY = e.clientY;
    dragMoved += Math.abs(dx) + Math.abs(dy);
    // 放大时拖动灵敏度同步降低，避免局部视图一拖飞走
    var dragScale = 0.35 / Math.max(1, state.zoom * 0.55);
    state.rotLon = normLon(state.rotLon - dx * dragScale); // 向右拖动时地表跟随右移，中心经度减小
    state.rotLat = Math.max(-75, Math.min(75, state.rotLat + dy * dragScale * 0.86));
  });
  function endPointer(e, isCancel) {
    // pointercancel（系统打断触摸等）不能当成点击选城市
    var wasClick = !isCancel && state.dragging && dragMoved < 6 &&
      Object.keys(pointers).length === 1 &&
      !(e.pointerType === "mouse" && e.button !== 0);
    delete pointers[e.pointerId];
    var remaining = Object.keys(pointers);
    if (remaining.length < 2) pinchDist = 0;
    if (remaining.length === 1) {
      // 双指捏合松开一指：把单指拖动基准重置到剩下那根手指，
      // 否则下一帧会和旧坐标作差，地球猛跳几十度
      lastX = pointers[remaining[0]].x;
      lastY = pointers[remaining[0]].y;
      dragMoved += 10; // 捏合后的松手不算点击
    }
    if (remaining.length === 0) state.dragging = false;
    state.lastInteract = Date.now();
    if (wasClick) {
      var rect = globe.getBoundingClientRect();
      var mx = e.clientX - rect.left, my = e.clientY - rect.top;
      var best = null, bestDist = 1e9;
      markerScreen.forEach(function (m) {
        var d = Math.hypot(m.x - mx, m.y - my);
        if (d < m.r + 6 && d < bestDist) { best = m; bestDist = d; }
      });
      if (best) selectCity(best.city, false);
    }
  }
  globe.addEventListener("pointerup", function (e) { endPointer(e, false); });
  globe.addEventListener("pointercancel", function (e) { endPointer(e, true); });
  globe.addEventListener("wheel", function (e) {
    e.preventDefault();
    if (e.deltaY === 0) return; // 触控板横滑不误触发缩小
    state.lastInteract = Date.now();
    state.zoom = Math.max(0.7, Math.min(5, state.zoom * (e.deltaY < 0 ? 1.1 : 0.9)));
    needsDraw = true;
  }, { passive: false });

  // ---------- 城市列表（标签页 + 省份/国家筛选） ----------
  function renderAdminFilter() {
    var admins = [];
    CITIES.forEach(function (c) {
      if (c.region === state.tab && admins.indexOf(c.admin) < 0) admins.push(c.admin);
    });
    var allLabel = state.tab === "china" ? "全部省份" : "全部国家/地区";
    adminFilter.innerHTML = '<option value="全部">' + allLabel + "</option>" +
      admins.map(function (a) {
        return '<option value="' + esc(a) + '"' +
          (a === state.admin ? " selected" : "") + ">" + esc(a) + "</option>";
      }).join("");
  }
  function renderCityList() {
    var scrollTop = cityListEl.scrollTop; // 温度分批到达/收藏切换会重渲染，不能把列表滚动位置打回顶部
    var list = visibleCities();
    state.currentList = list;
    cityCountEl.textContent = "共 " + list.length + " 个城市";
    cityListEl.innerHTML = list.map(function (c, i) {
      var t = state.temps[c.lat + "," + c.lon];
      var sel = state.selected && cityKey(c) === cityKey(state.selected);
      var fav = isFavorite(c);
      return '<div class="city-chip' + (sel ? " selected" : "") + '">' +
        '<button type="button" class="city-main" data-i="' + i + '" title="' + esc(c.admin) + '">' +
        '<span class="city-name">' + esc(c.name) + '</span>' +
        '<span class="t" style="color:' + tempColor(t) + '">' +
        (t != null ? Math.round(t) + "°" : "—") + "</span></button>" +
        '<button type="button" class="fav-star' + (fav ? " active" : "") +
        '" data-fav-i="' + i + '" title="' + (fav ? "取消收藏" : "收藏") + esc(c.name) +
        '" aria-label="' + (fav ? "取消收藏" : "收藏") + esc(c.name) + '">' +
        (fav ? "★" : "☆") + "</button></div>";
    }).join("");
    cityListEl.scrollTop = scrollTop;
  }
  // 事件委托：列表频繁重渲染（温度分批到达）时不用反复绑监听
  cityListEl.addEventListener("click", function (e) {
    var star = e.target.closest("[data-fav-i]");
    if (star) {
      var favCity = state.currentList[Number(star.dataset.favI)];
      if (favCity) toggleFavorite(favCity);
      return;
    }
    var btn = e.target.closest("[data-i]");
    if (btn) {
      var city = state.currentList[Number(btn.dataset.i)];
      if (city) selectCity(city, true);
    }
  });

  // ---------- 我的收藏（快速点选） ----------
  function renderFavorites() {
    if (!favListEl) return;
    if (!favorites.length) {
      favListEl.innerHTML = '<span class="fav-empty">暂无收藏，点城市旁边的 ☆ 或详情里的「收藏」即可添加</span>';
      return;
    }
    favListEl.innerHTML = favorites.map(function (c, i) {
      var t = state.temps[c.lat + "," + c.lon];
      var sel = state.selected && cityKey(c) === cityKey(state.selected);
      return '<span class="fav-chip' + (sel ? " selected" : "") + '">' +
        '<button type="button" class="fav-main" data-fi="' + i + '" title="' + esc(c.admin) + '">' +
        "★ " + esc(c.name) +
        '<span class="t" style="color:' + tempColor(t) + '">' +
        (t != null ? " " + Math.round(t) + "°" : "") + "</span></button>" +
        '<button type="button" class="fav-compare' + (isInCompare(c) ? " active" : "") +
        '" data-compare-fi="' + i + '" title="' +
        (isInCompare(c) ? "移出对比" : "加入对比") + esc(c.name) + '">' +
        (isInCompare(c) ? "✓对比" : "+对比") + "</button>" +
        '<button type="button" class="fav-remove" data-remove-fi="' + i +
        '" title="取消收藏' + esc(c.name) + '" aria-label="取消收藏' + esc(c.name) +
        '">×</button></span>';
    }).join("");
  }
  if (favListEl) {
    favListEl.addEventListener("click", function (e) {
      var cmp = e.target.closest("[data-compare-fi]");
      if (cmp) {
        var cc = favorites[Number(cmp.dataset.compareFi)];
        if (cc) toggleCompare(cc);
        return;
      }
      var remove = e.target.closest("[data-remove-fi]");
      if (remove) {
        var rc = favorites[Number(remove.dataset.removeFi)];
        if (rc) toggleFavorite(rc);
        return;
      }
      var btn = e.target.closest("[data-fi]");
      if (btn) {
        var city = favorites[Number(btn.dataset.fi)];
        if (city) selectCity(city, true);
      }
    });
  }
  // ---------- 多城市对比（2–5 城） ----------
  var COMPARE_COLORS = {
    dark: ["#4da3ff", "#ff7b54", "#3fd68f", "#ffd166", "#c792ea"],
    light: ["#1c6dd0", "#e85d3d", "#1d9e6c", "#c07f02", "#8e44ad"]
  };
  function compareColor(i) { return COMPARE_COLORS[currentTheme][i % COMPARE_COLORS[currentTheme].length]; }
  function isInCompare(city) {
    if (!validCity(city)) return false;
    var key = cityKey(canonicalCity(city));
    return compareCities.some(function (c) { return cityKey(c) === key; });
  }
  function toggleCompare(city) {
    if (!validCity(city)) return;
    city = canonicalCity(city);
    var key = cityKey(city);
    if (isInCompare(city)) {
      compareCities = compareCities.filter(function (c) { return cityKey(c) !== key; });
      delete compareData[key];
    } else {
      if (compareCities.length >= COMPARE_MAX) {
        showStatus("对比最多 " + COMPARE_MAX + " 个城市，先移出一个再添加。", 3500);
        return;
      }
      compareCities.push(slimCity(city));
      if (isEphemeral(city)) {
        showStatus("「当前位置」仅本次会话保留在对比中，刷新后自动移出。", 3500);
      }
    }
    lsSet(LS_COMPARE, compareCities.filter(function (c) { return !isEphemeral(c); }));
    renderFavorites();
    renderCompare();
    loadCompare(false);
    var btn = document.getElementById("compareBtn");
    if (btn && state.selected && cityKey(state.selected) === key) {
      var on = isInCompare(city);
      btn.textContent = on ? "✓ 已加入对比" : "⇄ 加入对比";
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    }
  }
  // 加载对比数据：复用数据层缓存/竞态守卫，限并发 2 防配额突发，
  // 单城失败只降级该列（有缓存显示缓存），不拖垮整表。
  function loadCompare(force, cycleId) {
    var seq = ++compareSeq;
    var queue = compareCities.slice();
    if (!queue.length) { renderCompare(); return Promise.resolve(); }
    queue.forEach(function (c) {
      var k = cityKey(c);
      if (!compareData[k]) compareData[k] = { city: c, loading: true };
    });
    renderCompare();
    var idx = 0;
    function worker() {
      if (idx >= queue.length) return Promise.resolve();
      var city = queue[idx++];
      return fetchCityWeather(city, force, cycleId).then(function (res) {
        if (seq !== compareSeq) return;
        var prev = compareData[cityKey(city)];
        // 版本守卫：旧请求晚返回不许把对比表打回旧值（与详情不一致）
        if (prev && isNum(prev.seq) && isNum(res.seq) && prev.seq > res.seq) return;
        compareData[cityKey(city)] = { city: city, fc: res.fc, aq: res.aq,
          fromCache: res.fromCache, savedAt: res.savedAt, error: res.error || null,
          aqSavedAt: res.aqSavedAt, aqStale: res.aqStale, seq: res.seq };
        renderCompare();
      }).catch(function (err) {
        if (seq !== compareSeq) return;
        compareData[cityKey(city)] = { city: city, error: err };
        renderCompare();
      }).then(worker);
    }
    return Promise.all([worker(), worker()]);
  }
  // 从详情数据提取对比指标；降水概率取未来 24 小时最高（旧缓存无小时降水时
  // 退到今日预报降水概率），其余取当前值。
  function compareMetrics(entry) {
    var fc = (entry && entry.fc) || {};
    var cur = fc.current || {};
    var precip = null;
    // 降水概率取未来 24 个时间槽内最高，缺失小时不借第 25 点
    hourlySlots(fc.hourly || {}, cur.time).forEach(function (sl) {
      if (sl.precip !== null) {
        precip = precip === null ? sl.precip : Math.max(precip, sl.precip);
      }
    });
    if (precip === null && fc.daily &&
        Array.isArray(fc.daily.precipitation_probability_max)) {
      precip = fc.daily.precipitation_probability_max[0];
    }
    return {
      temp: cur.temperature_2m,
      precip: precip,
      humidity: cur.relative_humidity_2m,
      wind: cur.wind_speed_10m,
      windDir: windDir(cur.wind_direction_10m),
      aqi: entry && entry.aq && entry.aq.current ? entry.aq.current.us_aqi : null,
      aqSavedAt: entry ? entry.aqSavedAt : null,
      aqStale: !!(entry && entry.aqStale)
    };
  }
  function compareHourlyTemps(entry) {
    var fc = (entry && entry.fc) || {};
    // 与详情曲线同一槽位对齐：缺失小时为 null 断线，不整体前移
    return hourlySlots(fc.hourly || {}, fc.current && fc.current.time)
      .map(function (sl) { return sl.temp; });
  }
  function renderCompare() {
    if (!comparePanelEl || !compareCities) return;
    var html = '<div class="compare-head"><h3>⇄ 多城市对比</h3>' +
      '<span class="compare-tip">2–' + COMPARE_MAX + ' 个城市 · 选择保存在本机</span></div>';
    html += '<div class="compare-chips">';
    compareCities.forEach(function (c, i) {
      html += '<span class="compare-chip"><span class="compare-dot" style="background:' +
        compareColor(i) + '"></span>' + esc(c.name) +
        '<button type="button" class="compare-remove" data-compare-remove="' + i +
        '" title="移出对比" aria-label="移出对比' + esc(c.name) + '">×</button></span>';
    });
    if (state.selected && !isInCompare(state.selected) &&
        compareCities.length < COMPARE_MAX) {
      html += '<button type="button" class="compare-add" id="compareAddCurrent">+ 加入当前城市（' +
        esc(state.selected.name) + "）</button>";
    }
    html += "</div>";
    if (compareCities.length < 2) {
      html += '<p class="compare-empty">再加入 ' + (2 - compareCities.length) +
        ' 个城市即可对比：在城市详情点「加入对比」，或在收藏栏点「+对比」。</p>';
    }
    if (compareCities.length) {
      var metrics = compareCities.map(function (c) {
        return compareMetrics(compareData[cityKey(c)]);
      });
      function cell(i, fn) {
        var entry = compareData[cityKey(compareCities[i])];
        if (entry && entry.loading && !entry.fc) return "加载中…";
        if (entry && entry.error && !entry.fc) return "加载失败";
        return fn(metrics[i]);
      }
      function num(v, unit) { return isNum(v) ? fmt(v) + unit : "—"; }
      html += '<div class="compare-table-wrap"><table class="compare-table"><thead><tr>' +
        '<th class="metric">指标</th>' +
        compareCities.map(function (c, i) {
          return '<th><span class="compare-dot" style="background:' + compareColor(i) +
            ';display:inline-block;vertical-align:middle;margin-right:4px"></span>' +
            esc(c.name) + "</th>";
        }).join("") + "</tr></thead><tbody>";
      var rows = [
        ["当前温度", function (m) {
          return '<span class="big">' + num(m.temp, "°") + "</span>";
        }],
        ["降水概率", function (m) { return num(m.precip, "%"); }],
        ["湿度", function (m) { return num(m.humidity, "%"); }],
        ["风速", function (m) {
          return num(m.wind, " km/h") +
            (m.windDir ? '<span class="sub-note">' + esc(m.windDir) + "</span>" : "");
        }],
        ["AQI", function (m) {
          return num(m.aqi, "") +
            (isNum(m.aqi) ? '<span class="sub-note">' + aqiLevel(m.aqi) +
              (m.aqStale ? " · 可能已过期" : "") + "</span>" : "");
        }]
      ];
      rows.forEach(function (row) {
        html += '<tr><td class="metric">' + row[0] + "</td>" +
          compareCities.map(function (c, i) {
            return "<td>" + cell(i, row[1]) + "</td>";
          }).join("") + "</tr>";
      });
      html += "</tbody></table></div>";
      var cacheNotes = compareCities.map(function (c) {
        var e = compareData[cityKey(c)];
        var notes = [];
        if (e && e.fromCache && e.savedAt) {
          notes.push(c.name + "缓存于 " + fmtCacheTime(e.savedAt));
        }
        if (e && e.aqStale && e.aq && e.aq.current) {
          notes.push(c.name + " " + aqStaleNote(e));
        }
        return notes.length ? notes.join("；") : null;
      }).filter(Boolean);
      var withData = compareCities.filter(function (c) {
        var e = compareData[cityKey(c)];
        return e && e.fc;
      }).length;
      if (compareCities.length >= 2 && withData >= 2) {
        html += '<h3 class="section-title">未来 24 小时温度曲线</h3>' +
          '<canvas id="compareChart"></canvas>' +
          '<p class="compare-note">横轴为各城市当地时间起的未来 24 小时（不同时区城市按各自当地时间对齐）。' +
          (cacheNotes.length ? "其中 " + esc(cacheNotes.join("、")) + "。" : "") + "</p>";
      } else if (cacheNotes.length) {
        html += '<p class="compare-note">' + esc(cacheNotes.join("、")) + "。</p>";
      }
    }
    comparePanelEl.innerHTML = html;
    var addBtn = document.getElementById("compareAddCurrent");
    if (addBtn) {
      addBtn.addEventListener("click", function () {
        if (state.selected) toggleCompare(state.selected);
      });
    }
    Array.prototype.forEach.call(
      comparePanelEl.querySelectorAll("[data-compare-remove]"), function (btn) {
        btn.addEventListener("click", function () {
          var c = compareCities[Number(btn.dataset.compareRemove)];
          if (c) toggleCompare(c);
        });
      });
    drawCompareChart();
  }
  // 多线温度曲线：null 点断线不连成 0°C，颜色与图例色点一致
  function drawCompareChart() {
    var canvas = document.getElementById("compareChart");
    if (!canvas || compareCities.length < 2) return;
    var series = compareCities.map(function (c, i) {
      return { name: c.name, color: compareColor(i),
        temps: compareHourlyTemps(compareData[cityKey(c)]) };
    }).filter(function (s) {
      return s.temps.some(function (t) { return t !== null; });
    });
    if (series.length < 2) return;
    var all = [];
    series.forEach(function (s) {
      s.temps.forEach(function (t) { if (t !== null) all.push(t); });
    });
    var min = Math.min.apply(null, all), max = Math.max.apply(null, all);
    if (max - min < 4) { max += 2; min -= 2; }
    var dpr = window.devicePixelRatio || 1;
    var w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    canvas.width = w * dpr; canvas.height = h * dpr;
    var c = canvas.getContext("2d");
    c.scale(dpr, dpr);
    var padL = 40, padR = 12, padT = 16, padB = 26;
    function X(i) { return padL + (w - padL - padR) * i / 23; }
    function Y(t) { return padT + (h - padT - padB) * (1 - (t - min) / (max - min)); }
    c.strokeStyle = palette().chartGrid; c.fillStyle = palette().chartAxis;
    c.font = "11px sans-serif"; c.lineWidth = 1; c.textAlign = "right";
    [min, (min + max) / 2, max].forEach(function (t) {
      c.beginPath(); c.moveTo(padL, Y(t)); c.lineTo(w - padR, Y(t)); c.stroke();
      c.fillText(Math.round(t) + "°", padL - 7, Y(t) + 4);
    });
    c.textAlign = "center";
    [0, 6, 12, 18, 23].forEach(function (i) {
      c.fillText(i === 0 ? "现在" : "+" + i + "h",
        Math.max(20, Math.min(w - 20, X(i))), h - 8);
    });
    series.forEach(function (s) {
      c.beginPath();
      var pen = false;
      s.temps.forEach(function (t, i) {
        if (t === null) { pen = false; return; }
        if (!pen) { c.moveTo(X(i), Y(t)); pen = true; }
        else c.lineTo(X(i), Y(t));
      });
      c.strokeStyle = s.color; c.lineWidth = 2; c.stroke();
      // 线端标城市名，图例之外再对一次号（挤不下时靠色点图例）
      var lastIdx = -1;
      s.temps.forEach(function (t, i) { if (t !== null) lastIdx = i; });
      if (lastIdx >= 0) {
        c.beginPath(); c.arc(X(lastIdx), Y(s.temps[lastIdx]), 3, 0, Math.PI * 2);
        c.fillStyle = s.color; c.fill();
      }
    });
    c.textAlign = "left";
  }

  Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (tab) {
    tab.addEventListener("click", function () {
      state.tab = tab.dataset.tab;
      state.admin = "全部";
      Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (t) {
        t.classList.toggle("active", t === tab);
      });
      renderAdminFilter();
      renderCityList();
      needsDraw = true; // 筛选变化影响标签资格
      loadMarkerTemps();
    });
  });
  adminFilter.addEventListener("change", function () {
    state.admin = adminFilter.value;
    renderCityList();
    needsDraw = true;
    loadMarkerTemps();
  });

  // ---------- 选中城市 ----------
  function selectCity(city, rotate, opts) {
    if (!validCity(city)) return;
    city = canonicalCity(city); // 搜索命中的预置城市归一，收藏/高亮才互通
    state.selected = city;
    needsDraw = true;
    state.lastInteract = Date.now();
    if (isEphemeral(city)) {
      // 临时定位位置仅内存：登记温度键供落盘过滤，并清掉旧版本
      // 可能已落盘的该位置详情/温度缓存
      ephemeralTempKeys[city.lat + "," + city.lon] = true;
      if (detailCache[cityKey(city)]) {
        delete detailCache[cityKey(city)];
        lsSet(LS_DETAIL_CACHE, detailCache);
      }
      saveTempsCache();
    }
    // 记住上次查看的城市；定位的临时位置不保存（近似坐标不落盘）
    if (!isEphemeral(city) && (!opts || opts.persist !== false)) {
      lsSet(LS_LAST_CITY, slimCity(city));
    }
    if (rotate) rotateTo(city);
    renderCityList();
    renderFavorites();
    renderCompare(); // 「加入当前城市」入口随选中城市更新
    loadCityDetail(city);
  }

  // ---------- 搜索任意城市（Open-Meteo 地理编码） ----------
  var searchTimer = null;
  var searchSeq = 0; // 旧搜索响应不许覆盖新输入的结果
  searchInput.addEventListener("input", function () {
    clearTimeout(searchTimer);
    var q = searchInput.value.trim();
    var seq = ++searchSeq;
    if (q.length < 1) { searchResults.hidden = true; return; }
    searchTimer = setTimeout(function () {
      var url = "https://geocoding-api.open-meteo.com/v1/search?name=" +
        encodeURIComponent(q) + "&count=8&language=zh&format=json";
      fetchJSON(url).then(function (data) {
        if (seq !== searchSeq) return;
        var results = data.results || [];
        if (!results.length) {
          searchResults.innerHTML = '<div class="search-empty">没有找到这个城市，换个名字试试</div>';
          searchResults.hidden = false;
          return;
        }
        searchResults.innerHTML = results.map(function (r, i) {
          var sub = [r.admin1, r.country].filter(Boolean).join(" · ");
          return '<div class="search-item" data-i="' + i + '">' + esc(r.name) +
            "<small>" + esc(sub) + "</small></div>";
        }).join("");
        searchResults.hidden = false;
        Array.prototype.forEach.call(searchResults.children, function (item) {
          item.addEventListener("click", function () {
            var r = results[Number(item.dataset.i)];
            searchResults.hidden = true;
            searchInput.value = r.name;
            selectCity({
              name: r.name, en: "", lat: r.latitude, lon: r.longitude,
              region: "search", admin: [r.admin1, r.country].filter(Boolean).join(" · ")
            }, true);
          });
        });
      }).catch(function () {
        if (seq !== searchSeq) return;
        searchResults.innerHTML = '<div class="search-empty">搜索失败，请检查网络后重试</div>';
        searchResults.hidden = false;
      });
    }, 350);
  });
  document.addEventListener("click", function (e) {
    if (!e.target.closest(".search-box")) searchResults.hidden = true;
  });

  // ---------- 状态提示 / 离线 / 定位 / PWA ----------
  var statusTimer = null;
  function showStatus(msg, ms) {
    if (!statusBannerEl) return;
    statusBannerEl.textContent = msg;
    statusBannerEl.hidden = false;
    clearTimeout(statusTimer);
    if (ms) {
      statusTimer = setTimeout(function () {
        if (navigator.onLine) statusBannerEl.hidden = true;
        else updateOfflineBanner();
      }, ms);
    }
  }
  function updateOfflineBanner() {
    if (!statusBannerEl) return;
    if (navigator.onLine) { statusBannerEl.hidden = true; return; }
    var cached = state.selected ? getCachedDetail(state.selected) : null;
    showStatus("📴 当前离线，显示本地缓存" +
      (cached ? "（" + state.selected.name + "缓存于 " + fmtCacheTime(cached.savedAt) + "）" : "") +
      "，恢复网络后自动刷新。");
  }
  window.addEventListener("offline", updateOfflineBanner);
  window.addEventListener("online", function () {
    showStatus("✅ 网络已恢复，正在刷新数据…", 3000);
    refreshAll();
  });

  // 自动定位：只在用户主动点击并授权后请求；精确坐标不上传、不保存。
  // 命中附近预置城市就打开该城市（按普通城市处理）；否则以取整到
  // 2 位小数（约 1 公里）的临时「当前位置」打开详情——近似坐标也只
  // 保存在本次会话内存，不写任何本地缓存，刷新即消失。
  var locateBtn = document.getElementById("locateBtn");
  if (locateBtn) {
    locateBtn.addEventListener("click", function () {
      if (!window.isSecureContext || !navigator.geolocation) {
        showStatus("当前环境不支持定位（需要 HTTPS 或 localhost），可继续搜索或点选城市。", 5000);
        return;
      }
      locateBtn.disabled = true;
      locateBtn.textContent = "定位中…";
      navigator.geolocation.getCurrentPosition(function (pos) {
        locateBtn.disabled = false;
        locateBtn.textContent = "📍 定位";
        var lat = pos.coords.latitude, lon = pos.coords.longitude;
        var best = null, bestDist = 1e9;
        CITIES.forEach(function (c) {
          var dLat = c.lat - lat, dLon = c.lon - lon;
          var d = Math.sqrt(dLat * dLat + dLon * dLon);
          if (d < bestDist) { bestDist = d; best = c; }
        });
        if (best && bestDist < 0.6) { // 约 60 公里内视为该城市
          showStatus("📍 已定位到 " + best.name + " 附近。", 3500);
          selectCity(best, true);
        } else {
          showStatus("📍 已定位到当前位置（坐标取整约 1 公里，仅本次会话内存，刷新即消失）。", 4500);
          selectCity({
            name: "当前位置", en: "",
            lat: Math.round(lat * 100) / 100, lon: Math.round(lon * 100) / 100,
            region: "search", admin: "定位位置", ephemeral: true
          }, true, { persist: false });
        }
      }, function (err) {
        locateBtn.disabled = false;
        locateBtn.textContent = "📍 定位";
        var msg = err && err.code === 1 ?
          "定位权限被拒绝，没关系，搜索或点选城市照常使用。" :
          err && err.code === 3 ?
          "定位超时，请稍后再试，或直接搜索城市。" :
          "定位失败，请检查系统定位开关，或直接搜索城市。";
        showStatus(msg, 5000);
      }, { timeout: 10000, maximumAge: 5 * 60 * 1000 });
    });
  }

  // PWA：注册 service worker 缓存应用外壳，离线可打开并看本地缓存数据。
  // file:// 或非安全上下文静默跳过；路径相对当前目录，兼容 GitHub Pages 子路径。
  if ("serviceWorker" in navigator && window.isSecureContext &&
      /^https?:$/.test(window.location.protocol)) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js").catch(function () {
        /* 注册失败不影响在线使用 */
      });
    });
  }

  // ---------- 刷新与初始化 ----------
  var refreshBtn = document.getElementById("refreshBtn");
  var refreshCycle = 0; // 同一次刷新共用一个周期号，详情与对比同城共享请求
  function refreshAll() {
    if (state.refreshing) return; // 防重复点击并发刷新
    state.refreshing = true;
    state.lastRefreshAt = Date.now();
    refreshBtn.disabled = true;
    refreshBtn.textContent = "刷新中…";
    // 不清空旧温度：先显示缓存/旧数据，后台刷新成功后覆盖，避免标记闪烁变灰
    var cycleId = ++refreshCycle;
    var jobs = [loadMarkerTemps(true), loadCompare(true, cycleId)];
    if (state.selected) jobs.push(loadCityDetail(state.selected, true, cycleId));
    Promise.all(jobs).then(done, done);
    function done() {
      state.refreshing = false;
      refreshBtn.disabled = false;
      refreshBtn.textContent = "⟳ 刷新";
    }
  }
  refreshBtn.addEventListener("click", refreshAll);
  // 窗口尺寸变化（拖宽浏览器 / 手机横竖屏）：地球仪重绘，
  // 24 小时曲线按新宽度防抖重绘，不被 CSS 拉扯发糊
  var resizeTimer = null;
  window.addEventListener("resize", function () {
    needsDraw = true;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      if (lastDetailRender && lastDetailRender.fc) {
        drawHourlyChart(lastDetailRender.fc.hourly || {},
          lastDetailRender.fc.current && lastDetailRender.fc.current.time);
      }
      drawCompareChart(); // 对比曲线同样按新宽度重绘
    }, 150);
  });
  setInterval(function () {
    if (!document.hidden) refreshAll(); // 后台标签页不空转请求
  }, 60 * 60 * 1000); // 每小时自动刷新
  document.addEventListener("visibilitychange", function () {
    // 回到前台时若距上次刷新已超过 1 小时，补刷一次
    if (!document.hidden && Date.now() - state.lastRefreshAt > 60 * 60 * 1000) {
      refreshAll();
    }
  });

  // 恢复上次查看的城市（无记录或记录损坏时默认长春）
  var lastCity = lsGet(LS_LAST_CITY, null);
  if (lastCity && (lastCity.ephemeral || lastCity.name === "当前位置")) lastCity = null;
  var initialCity = validCity(lastCity) ? slimCity(lastCity) :
    (CITIES.filter(function (c) { return c.name === "长春"; })[0] || CITIES[0]);
  if (initialCity.region === "china" || initialCity.region === "world") {
    state.tab = initialCity.region;
    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (t) {
      t.classList.toggle("active", t.dataset.tab === state.tab);
    });
  }
  renderAdminFilter();
  renderCityList();      // 先用本地缓存温度渲染
  renderFavorites();
  loadMarkerTemps(false); // 走 30 分钟缓存新鲜度：缓存新鲜时启动零请求，不撞限流
  selectCity(initialCity, true);
  loadCompare(false); // 对比数据走同一缓存策略：新鲜零请求，过期限并发刷新
  updateOfflineBanner();
  requestAnimationFrame(tick);
})();
