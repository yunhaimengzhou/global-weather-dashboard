// 全球天气动态 - 数据层（原生 ES 模块，零构建）
// 职责：共享状态 state、本地存储、城市工具、主题配色、详情/温度缓存、
// 竞态版本守卫、Open-Meteo 请求（详情/批量温度/图层批量逐小时）。
// 渲染回调通过 hooks 注册（ui.js / app.js 组装时注入），避免循环依赖：
// 数据层只管数据，不直接操作详情/列表 DOM。
import { CHINA_CITIES } from "./china-cities.js";
import { WORLD_CITIES } from "./cities.js";

// 中国地级行政区目录（js/china-cities.js）+ 全球主要城市（js/cities.js）
export const CITIES = CHINA_CITIES.concat(WORLD_CITIES);
export const state = {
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
  lastInteract: 0,
  needsDraw: true,         // 地球仪按需重绘：静止时不全帧空转（见 globe.js tick）
  favorites: [],           // 收藏城市（下方初始化时从 localStorage 恢复）
  compareCities: [],       // 多城市对比选择（同上）
  themeMode: "auto",       // auto / light / dark
  currentTheme: "light",   // 解析后的实际主题
  lastDetailRender: null,  // 最近一次详情渲染参数，切换主题时按新配色重画
  layer: "off",            // 气象图层：off / temperature / precipitation / wind
  layerHour: 0,            // 时间轴偏移（小时，0=现在，最大 24，北京时间轴）
  layerPlaying: false      // 时间轴是否播放中
};
// 渲染/组装回调（ui.js、app.js 注册；未注册时为空操作，数据层可独立加载）
export const hooks = {
  renderCityList: function () {},
  renderFavorites: function () {},
  renderCompare: function () {},
  onThemeRedraw: function () {},
  selectCity: function () {},
  showStatus: function () {},
  refreshAll: function () {}
};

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
state.themeMode = lsGet(LS_THEME, "auto");
if (state.themeMode !== "light" && state.themeMode !== "dark") state.themeMode = "auto";
var themeMedia = window.matchMedia ?
  window.matchMedia("(prefers-color-scheme: dark)") : null;
function resolvedTheme() {
  return (state.themeMode === "dark" ||
    (state.themeMode === "auto" && themeMedia && themeMedia.matches)) ? "dark" : "light";
}
state.currentTheme = resolvedTheme();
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
function palette() { return PALETTES[state.currentTheme]; }
var themeBtn = document.getElementById("themeBtn");
function applyTheme(redrawDetail) {
  state.currentTheme = resolvedTheme();
  state.needsDraw = true; // 地球仪配色随主题重绘（静止时 tick 不全帧空转）
  document.documentElement.setAttribute("data-theme", state.currentTheme);
  document.documentElement.setAttribute("data-theme-mode", state.themeMode);
  var meta = document.getElementById("themeColor");
  if (meta) meta.setAttribute("content", state.currentTheme === "dark" ? "#0b1526" : "#e9eff7");
  if (themeBtn) {
    themeBtn.textContent = state.themeMode === "auto" ? "🌓 跟随系统" :
      state.themeMode === "light" ? "☀️ 浅色" : "🌙 深色";
    themeBtn.setAttribute("aria-label",
      "当前主题：" + (state.themeMode === "auto" ? "跟随系统（" +
        (state.currentTheme === "dark" ? "深色" : "浅色") + "）" :
        state.themeMode === "light" ? "浅色" : "深色") + "，点击切换");
  }
  // 详情/对比曲线按新配色重画（回调由 ui.js 注册，避免数据层依赖渲染层）
  if (redrawDetail) hooks.onThemeRedraw();
}
if (themeBtn) {
  themeBtn.addEventListener("click", function () {
    // 轮换：跟随系统 → 浅色 → 深色 → 跟随系统，随时能回到跟随系统
    state.themeMode = state.themeMode === "auto" ? "light" :
      state.themeMode === "light" ? "dark" : "auto";
    lsSet(LS_THEME, state.themeMode);
    applyTheme(true);
  });
}
if (themeMedia) {
  var onSystemThemeChange = function () {
    if (state.themeMode === "auto") applyTheme(true); // 手动选过则不跟随系统变化
  };
  if (themeMedia.addEventListener) themeMedia.addEventListener("change", onSystemThemeChange);
  else if (themeMedia.addListener) themeMedia.addListener(onSystemThemeChange);
}
applyTheme(false);

// 收藏城市（去重、校验、限量，损坏条目自动丢弃）

state.favorites = (function () {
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
  return state.favorites.some(function (c) { return cityKey(c) === key; });
}

var COMPARE_MAX = 5;
state.compareCities = (function () {
  var raw = lsGet(LS_COMPARE, null);
  var list = Array.isArray(raw) ? raw : state.favorites.slice(0, 3);
  var seen = {}, out = [];
  list.forEach(function (c) {
    if (!validCity(c) || c.ephemeral || c.name === "当前位置" ||
        out.length >= COMPARE_MAX) return;
    c = canonicalCity(slimCity(c));
    if (!seen[cityKey(c)]) { seen[cityKey(c)] = true; out.push(slimCity(c)); }
  });
  return out;
})();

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
// 温度 -> 标记颜色（冷蓝到热红）；RGB 版供气象图层插值复用同一色标
function tempColorRGB(t) {
  var stops = [
    [-25, [59, 111, 224]], [-5, [57, 194, 215]], [10, [63, 214, 143]],
    [22, [255, 209, 102]], [32, [255, 123, 84]], [42, [229, 72, 77]]
  ];
  if (t <= stops[0][0]) return stops[0][1];
  for (var i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      var a = stops[i - 1], b = stops[i];
      var f = (t - a[0]) / (b[0] - a[0]);
      return [0, 1, 2].map(function (k) { return Math.round(a[1][k] + (b[1][k] - a[1][k]) * f); });
    }
  }
  return stops[stops.length - 1][1];
}
function tempColor(t) {
  if (t === null || t === undefined || isNaN(t)) return palette().unknownTemp;
  var c = tempColorRGB(t);
  return "rgb(" + c[0] + "," + c[1] + "," + c[2] + ")";
}


// ---------- 数据请求 ----------
function fetchJSON(url) {
  // 15 秒超时：接口挂住时不能让页面无限停在“正在加载”
  var controller = window.AbortController ? new AbortController() : null;
  var timer = controller ? setTimeout(function () { controller.abort(); }, 15000) : null;
  function done() { if (timer) clearTimeout(timer); }
  return fetch(url, controller ? { signal: controller.signal } : undefined)
    .then(function (r) {
      if (!r.ok) {
        var httpErr = new Error("HTTP " + r.status);
        httpErr.status = r.status; // 供图层 429 退避识别限流
        throw httpErr;
      }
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
  visibleCities().concat(state.favorites)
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
  if (!list.length) { hooks.renderCityList(); hooks.renderFavorites(); return Promise.resolve(); }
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
        state.needsDraw = true; // 标记颜色/标签温度更新
        hooks.renderCityList();
        hooks.renderFavorites();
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
        hooks.renderCityList();
        hooks.renderFavorites();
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


// ---------- 气象图层数据（v0.7：温度 / 降水概率 / 风速 + 24 小时时间轴） ----------
// 配额口径（v0.7.1 限流优化）：只在用户首次开启图层时拉取；站点由
// 415 城降采样到约 166 个代表站（中国 2.5° 网格每格一站、省会/大
// 城市优先，全球 40 城全保留），每批 100 站串行共 2 个多坐标批量
// 请求（旧版 5 批），只取温度、降水概率、风速 3 个字段与精确 25
// 小时窗口；切换图层/拖动时间轴零请求。缓存 60 分钟（内存 +
// localStorage），跨整点按槽位平移复用；刷新失败（含 429 退避重试
// 后仍失败）时继续显示旧图层并标注可能已过期，无缓存才关闭图层。
// 标记温度仍用全量城市批量温度，不受降采样影响；非站点城市的时间
// 轴标记温度由站点 IDW 插值（layerValueAt）。
// 时区口径：统一北京时间轴——请求 timezone=Asia/Shanghai，所有城市
// 返回同一套北京时间整点序列，时间轴标签即北京时间；各城市当地小时
// 由同一时刻换算（界面注明），不做逐城时区对齐，避免图层时刻错位。
var LS_LAYER_CACHE = "gwd:layerCache:v2";
var LAYER_FRESH_MS = 60 * 60 * 1000; // 图层数据 60 分钟内视为新鲜
var LAYER_STALE_MAX_MS = 6 * 3600 * 1000; // 过期兜底最多保留 6 小时旧图层
var LAYER_HOURS = 25; // 现在整点起 25 个槽位（0=现在 … 24=+24 小时）
var LAYER_CHUNK = 100;
var LAYER_RETRY_DELAYS = [1500, 4000]; // 429 退避：最多重试 2 次，间隔递增
var LAYER_CHUNK_GAP_MS = 250; // 分片串行批间小间隔，避免瞬时轰炸
var LAYER_DEFS = {
  temperature: { label: "温度", unit: "°C", field: "temperature_2m" },
  precipitation: { label: "降水概率", unit: "%", field: "precipitation_probability" },
  wind: { label: "风速", unit: "km/h", field: "wind_speed_10m" }
};
// 图层代表站降采样：省会/直辖市/大城市必选，中国其余城市按 2.5°
// 经纬网格每格选离格心最近一座（中国密度优先且空间均匀），全球
// 40 城全保留。415 -> 约 166 站，批量请求 5 批 -> 2 批。
var LAYER_MAJOR = {};
("北京 天津 上海 重庆 石家庄 太原 呼和浩特 沈阳 长春 哈尔滨 南京 杭州 合肥 福州 " +
 "南昌 济南 郑州 武汉 长沙 广州 南宁 海口 成都 贵阳 昆明 拉萨 西安 兰州 西宁 " +
 "银川 乌鲁木齐 台北 香港 澳门 深圳 苏州 青岛 大连 厦门 宁波 无锡 佛山 东莞")
  .split(" ").forEach(function (n) { LAYER_MAJOR[n] = true; });
function selectLayerStations() {
  var CELL = 2.5, picked = {}, cells = {}, occupied = {};
  CITIES.forEach(function (c) {
    var k = Math.floor(c.lat / CELL) + "," + Math.floor(c.lon / CELL);
    if (c.region === "world" || LAYER_MAJOR[c.name]) {
      picked[c.lat + "," + c.lon] = c;
      if (c.region !== "world") occupied[k] = true; // 省会所在格不再另选
    } else {
      (cells[k] = cells[k] || []).push(c);
    }
  });
  Object.keys(cells).forEach(function (k) {
    var arr = cells[k];
    if (occupied[k]) return;
    var clat = (Math.floor(arr[0].lat / CELL) + 0.5) * CELL;
    var clon = (Math.floor(arr[0].lon / CELL) + 0.5) * CELL;
    arr.sort(function (a, b) {
      return ((a.lat - clat) * (a.lat - clat) + (a.lon - clon) * (a.lon - clon)) -
             ((b.lat - clat) * (b.lat - clat) + (b.lon - clon) * (b.lon - clon));
    });
    picked[arr[0].lat + "," + arr[0].lon] = arr[0];
  });
  // 保持预置目录顺序，请求与缓存稳定可复现
  return CITIES.filter(function (c) { return picked[c.lat + "," + c.lon]; });
}
var LAYER_STATIONS = selectLayerStations();
var layerData = null; // {baseHourMs, fetchedAt, stale, stations:[...], byKey:{}}
var layerInFlight = null;
var layerSeq = 0;
// 北京时间当前整点（以“墙钟 epoch”表示：UTC 组件即北京时分，便于格式化）
function beijingHourBase(nowMs) {
  var wall = new Date((nowMs || Date.now()) + 8 * 3600 * 1000);
  return Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate(),
    wall.getUTCHours());
}
function fmtBeijingHour(baseHourMs, offset) {
  var d = new Date(baseHourMs + (offset || 0) * 3600 * 1000);
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  return pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate()) + " " +
    pad(d.getUTCHours()) + ":00";
}
function fmtBeijingTime(ms) {
  var d = new Date(ms + 8 * 3600 * 1000);
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  return pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes());
}
function layerHourLabel(offset) {
  var base = layerData ? layerData.baseHourMs : beijingHourBase();
  return "北京时间 " + fmtBeijingHour(base, offset) +
    (offset === 0 ? "（现在）" : "（+" + offset + " 小时）");
}
function indexLayerStations(data) {
  data.byKey = {};
  data.markerMemo = {};
  data.stations.forEach(function (s) { data.byKey[s.lat + "," + s.lon] = s; });
  return data;
}
// 把旧基准整点的数据平移到当前整点：已过去的槽位丢弃，尾部缺失
// 保留 null 不造假；平移后 fetchedAt 不变，新鲜度按真实年龄算。
function rebaseLayerData(data) {
  var elapsed = Math.round((beijingHourBase() - data.baseHourMs) / 3600000);
  if (elapsed <= 0) return data;
  if (elapsed >= LAYER_HOURS) return null;
  data.stations.forEach(function (s) {
    ["temperature", "precipitation", "wind"].forEach(function (f) {
      var arr = (s[f] || []).slice(elapsed);
      while (arr.length < LAYER_HOURS) arr.push(null);
      s[f] = arr;
    });
  });
  data.baseHourMs = beijingHourBase();
  data.markerMemo = {};
  return data;
}
function layerAgeMs() {
  return layerData ? Date.now() - layerData.fetchedAt : Infinity;
}
function layerDataFresh() {
  return !!layerData && layerAgeMs() < LAYER_FRESH_MS;
}
function layerDataStale() {
  return !!layerData && !layerDataFresh();
}
// 恢复本地图层缓存：60 分钟内直接用；过期但 6 小时内也保留作兜底
// （刷新失败时继续显示并标注过期），更旧的弃用不冒充。
(function loadLayerCache() {
  var raw = lsGet(LS_LAYER_CACHE, null);
  if (!raw || !isNum(raw.baseHourMs) || !isNum(raw.fetchedAt) ||
      !Array.isArray(raw.stations)) return;
  if (Date.now() - raw.fetchedAt > LAYER_STALE_MAX_MS) return;
  var stations = [];
  for (var i = 0; i < raw.stations.length; i++) {
    var s = raw.stations[i];
    if (!Array.isArray(s) || !isNum(s[0]) || !isNum(s[1])) return;
    stations.push({ lat: s[0], lon: s[1],
      temperature: s[2] || [], precipitation: s[3] || [], wind: s[4] || [] });
  }
  if (!stations.length) return;
  var data = rebaseLayerData({ baseHourMs: raw.baseHourMs,
    fetchedAt: raw.fetchedAt, stations: stations });
  if (data) layerData = indexLayerStations(data);
})();
function saveLayerCache() {
  if (!layerData) return;
  // 数值已取整裁剪（温度/风速 1 位小数、降水概率整数），体积可控；
  // 配额不足时 lsSet 静默失败，仅保留内存缓存，不影响使用
  lsSet(LS_LAYER_CACHE, {
    baseHourMs: layerData.baseHourMs, fetchedAt: layerData.fetchedAt,
    stations: layerData.stations.map(function (s) {
      return [s.lat, s.lon, s.temperature, s.precipitation, s.wind];
    })
  });
}
function getLayerData() { return layerData; }
function isRateLimitError(err) {
  return !!err && (err.status === 429 || /HTTP 429|rate.?limit|too many/i.test(err.message || ""));
}
function sleepMs(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}
// 单批请求：429/限流时指数退避重试有限次，其余错误直接抛。
// onRetry(attempt, delayMs) 供界面显示中文等待状态。
function fetchLayerChunk(url, onRetry) {
  var attempt = 0;
  function tryOnce() {
    return fetchJSON(url).catch(function (err) {
      if (!isRateLimitError(err) || attempt >= LAYER_RETRY_DELAYS.length) throw err;
      var delay = LAYER_RETRY_DELAYS[attempt];
      attempt++;
      if (onRetry) onRetry(attempt, delay);
      return sleepMs(delay).then(tryOnce);
    });
  }
  return tryOnce();
}
// 拉取图层批量数据。成功返回新数据；失败时若有旧图层（过期兜底）
// 返回旧数据并标 stale=true，由界面标注可能已过期；无缓存才抛错
// 由调用方关闭图层。force=true 时忽略新鲜度强制刷新（手动刷新）。
function fetchLayerData(force, onRetry) {
  if (!force && layerDataFresh()) {
    rebaseLayerData(layerData);
    return Promise.resolve(layerData);
  }
  if (layerInFlight) return layerInFlight;
  var seq = ++layerSeq;
  var baseHourMs = beijingHourBase();
  function isoHour(ms) {
    var d = new Date(ms);
    function pad(n) { return (n < 10 ? "0" : "") + n; }
    return d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" +
      pad(d.getUTCDate()) + "T" + pad(d.getUTCHours()) + ":00";
  }
  var chunks = [];
  for (var i = 0; i < LAYER_STATIONS.length; i += LAYER_CHUNK) {
    chunks.push(LAYER_STATIONS.slice(i, i + LAYER_CHUNK));
  }
  var stations = [];
  var chain = Promise.resolve();
  chunks.forEach(function (chunk, chunkIdx) {
    chain = chain.then(function () {
      if (seq !== layerSeq) throw new Error("已取消");
      // 批间小间隔串行，避免瞬时并发轰炸触发限流
      return chunkIdx ? sleepMs(LAYER_CHUNK_GAP_MS) : null;
    }).then(function () {
      if (seq !== layerSeq) throw new Error("已取消");
      var lats = chunk.map(function (c) { return c.lat.toFixed(3); }).join(",");
      var lons = chunk.map(function (c) { return c.lon.toFixed(3); }).join(",");
      var url = "https://api.open-meteo.com/v1/forecast?latitude=" + lats +
        "&longitude=" + lons +
        "&hourly=temperature_2m,precipitation_probability,wind_speed_10m" +
        "&timezone=Asia%2FShanghai" +
        "&start_hour=" + isoHour(baseHourMs) +
        "&end_hour=" + isoHour(baseHourMs + (LAYER_HOURS - 1) * 3600 * 1000);
      return fetchLayerChunk(url, onRetry).then(function (data) {
        var arr = Array.isArray(data) ? data : [data];
        if (arr.length !== chunk.length) throw new Error("图层数据不完整");
        arr.forEach(function (item, j) {
          var hourly = (item && item.hourly) || {};
          function pick(field, digits) {
            var src = Array.isArray(hourly[field]) ? hourly[field] : [];
            var out = [];
            for (var k = 0; k < LAYER_HOURS; k++) {
              // 缺失小时保留 null，渲染/插值跳过，不造假补位
              out.push(isNum(src[k]) ?
                Math.round(src[k] * Math.pow(10, digits)) / Math.pow(10, digits) : null);
            }
            return out;
          }
          stations.push({ lat: chunk[j].lat, lon: chunk[j].lon,
            temperature: pick("temperature_2m", 1),
            precipitation: pick("precipitation_probability", 0),
            wind: pick("wind_speed_10m", 1) });
        });
      });
    });
  });
  layerInFlight = chain.then(function () {
    if (seq !== layerSeq) throw new Error("已取消");
    layerData = indexLayerStations({ baseHourMs: baseHourMs,
      fetchedAt: Date.now(), stale: false, stations: stations });
    saveLayerCache();
    state.needsDraw = true;
    return layerData;
  }).then(function (d) { layerInFlight = null; return d; },
          function (err) {
            layerInFlight = null;
            // 过期兜底：刷新失败继续显示旧图层并标注，不直接关图层
            if (layerData && layerAgeMs() <= LAYER_STALE_MAX_MS) {
              rebaseLayerData(layerData);
              layerData.stale = true;
              state.needsDraw = true;
              return layerData;
            }
            throw err;
          });
  return layerInFlight;
}
// 某城市在当前时间轴时刻的图层值：站点城市取实测槽位，非站点城市
// 由代表站 IDW 插值（结果按城市+图层+时刻记忆，帧内不重复算）；
// 缺失/无覆盖返回 null，调用方保留当前温度。
function layerValueAt(city, layer, offset) {
  if (!layerData || !city) return null;
  var s = layerData.byKey[city.lat + "," + city.lon];
  if (s && Array.isArray(s[layer]) && isNum(s[layer][offset])) {
    return s[layer][offset];
  }
  var memoKey = city.lat + "," + city.lon + "|" + layer + "|" + offset;
  if (memoKey in layerData.markerMemo) return layerData.markerMemo[memoKey];
  var sumW = 0, sumWV = 0, cosLat = Math.cos(city.lat * Math.PI / 180);
  layerData.stations.forEach(function (st) {
    var v = Array.isArray(st[layer]) ? st[layer][offset] : null;
    if (!isNum(v)) return;
    var dLat = city.lat - st.lat, dLon = (city.lon - st.lon) * cosLat;
    var d = Math.sqrt(dLat * dLat + dLon * dLon);
    if (d > 35) return;
    var w = 1 / Math.pow(d + 0.35, 2);
    sumW += w; sumWV += w * v;
  });
  var out = sumW ? Math.round(sumWV / sumW * 10) / 10 : null;
  layerData.markerMemo[memoKey] = out;
  return out;
}

export {
  LS_FAVORITES, LS_LAST_CITY, LS_DETAIL_CACHE, LS_TEMPS_CACHE, LS_COMPARE,
  LS_THEME, DETAIL_CACHE_MAX, TEMP_FRESH_MS, COMPARE_MAX,
  lsGet, lsSet, isNum, validCity, slimCity, isEphemeral, ephemeralTempKeys,
  cityKey, canonicalCity, fmtCacheTime,
  resolvedTheme, PALETTES, palette, applyTheme,
  isFavorite, detailCache, getCachedDetail, aqMetaFor, aqStaleNote,
  parseHourEpoch, hourlySlots, slimDetailForCache, nextDataSeq,
  saveCachedDetail, saveTempsCache,
  fmt, esc, weatherText, weatherIcon, windDir, uvLevel, aqiLevel,
  tempColor, tempColorRGB,
  fetchJSON, visibleCities, loadMarkerTemps, fetchCityWeather,
  LAYER_DEFS, LAYER_HOURS, LAYER_FRESH_MS, beijingHourBase, fmtBeijingHour,
  layerHourLabel, fmtBeijingTime, layerDataFresh, layerDataStale, getLayerData,
  fetchLayerData, layerValueAt, LAYER_STATIONS
};
