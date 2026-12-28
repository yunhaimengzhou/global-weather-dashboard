// 全球天气动态 - 界面层（原生 ES 模块，零构建）
// 职责：城市详情/24 小时曲线、城市列表、收藏、多城市对比、搜索、
// 选中城市、状态提示、定位，以及 v0.7 气象图层按钮与时间轴控件。
// 数据一律走 data.js 数据层；地球仪旋转走 globe.js。
import { CITIES, state, hooks, palette, tempColor, cityKey, canonicalCity,
  validCity, slimCity, isEphemeral, ephemeralTempKeys, isFavorite,
  isNum, fmt, esc, weatherText, weatherIcon, windDir, uvLevel, aqiLevel,
  lsSet, LS_FAVORITES, LS_LAST_CITY, LS_DETAIL_CACHE, LS_COMPARE,
  COMPARE_MAX, TEMP_FRESH_MS, detailCache, getCachedDetail, aqMetaFor, aqStaleNote,
  fmtCacheTime, hourlySlots, fetchJSON, visibleCities, fetchCityWeather,
  loadMarkerTemps, saveTempsCache,
  layerHourLabel, fmtBeijingTime, fetchLayerData, layerDataFresh, layerDataStale, LAYER_STATIONS,
  getLayerData } from "./data.js";
import { rotateTo } from "./globe.js";

var detailEl = document.getElementById("detail");
var cityListEl = document.getElementById("cityList");
var searchInput = document.getElementById("searchInput");
var searchResults = document.getElementById("searchResults");
var adminFilter = document.getElementById("adminFilter");
var cityCountEl = document.getElementById("cityCount");
var favListEl = document.getElementById("favList");
var comparePanelEl = document.getElementById("comparePanel");
var statusBannerEl = document.getElementById("statusBanner");
var compareData = {}; // cityKey -> {city, fc, aq, fromCache, savedAt, error, loading}
var compareSeq = 0;   // 对比列表变化后旧批次结果不许回填

function toggleFavorite(city) {
  if (!validCity(city)) return;
  city = canonicalCity(city);
  var key = cityKey(city);
  if (isFavorite(city)) {
    state.favorites = state.favorites.filter(function (c) { return cityKey(c) !== key; });
  } else {
    if (state.favorites.length >= 50) state.favorites.shift(); // 满 50 个时挤掉最早收藏
    state.favorites.push(slimCity(city));
    if (isEphemeral(city)) {
      showStatus("「当前位置」仅本次会话保留在收藏中，刷新后自动移出。", 3500);
    }
  }
  lsSet(LS_FAVORITES, state.favorites.filter(function (c) { return !isEphemeral(c); }));
  state.needsDraw = true; // 收藏金色标记/标签要立刻反映到地球仪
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

var detailSeq = 0;
function loadCityDetail(city, force, cycleId) {
  var key = cityKey(city);
  var seq = ++detailSeq;
  // 换了城市就清掉旧详情的主题重画记录，避免切换主题时把上一个城市画回来
  if (state.lastDetailRender && cityKey(state.lastDetailRender.city) !== key) state.lastDetailRender = null;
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
  state.lastDetailRender = { city: city, fc: fc, aq: aq, notice: notice,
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
  if (!state.favorites.length) {
    favListEl.innerHTML = '<span class="fav-empty">暂无收藏，点城市旁边的 ☆ 或详情里的「收藏」即可添加</span>';
    return;
  }
  favListEl.innerHTML = state.favorites.map(function (c, i) {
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
      var cc = state.favorites[Number(cmp.dataset.compareFi)];
      if (cc) toggleCompare(cc);
      return;
    }
    var remove = e.target.closest("[data-remove-fi]");
    if (remove) {
      var rc = state.favorites[Number(remove.dataset.removeFi)];
      if (rc) toggleFavorite(rc);
      return;
    }
    var btn = e.target.closest("[data-fi]");
    if (btn) {
      var city = state.favorites[Number(btn.dataset.fi)];
      if (city) selectCity(city, true);
    }
  });
}
// ---------- 多城市对比（2–5 城） ----------
var COMPARE_COLORS = {
  dark: ["#4da3ff", "#ff7b54", "#3fd68f", "#ffd166", "#c792ea"],
  light: ["#1c6dd0", "#e85d3d", "#1d9e6c", "#c07f02", "#8e44ad"]
};
function compareColor(i) { return COMPARE_COLORS[state.currentTheme][i % COMPARE_COLORS[state.currentTheme].length]; }
function isInCompare(city) {
  if (!validCity(city)) return false;
  var key = cityKey(canonicalCity(city));
  return state.compareCities.some(function (c) { return cityKey(c) === key; });
}
function toggleCompare(city) {
  if (!validCity(city)) return;
  city = canonicalCity(city);
  var key = cityKey(city);
  if (isInCompare(city)) {
    state.compareCities = state.compareCities.filter(function (c) { return cityKey(c) !== key; });
    delete compareData[key];
  } else {
    if (state.compareCities.length >= COMPARE_MAX) {
      showStatus("对比最多 " + COMPARE_MAX + " 个城市，先移出一个再添加。", 3500);
      return;
    }
    state.compareCities.push(slimCity(city));
    if (isEphemeral(city)) {
      showStatus("「当前位置」仅本次会话保留在对比中，刷新后自动移出。", 3500);
    }
  }
  lsSet(LS_COMPARE, state.compareCities.filter(function (c) { return !isEphemeral(c); }));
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
  var queue = state.compareCities.slice();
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
  if (!comparePanelEl || !state.compareCities) return;
  var html = '<div class="compare-head"><h3>⇄ 多城市对比</h3>' +
    '<span class="compare-tip">2–' + COMPARE_MAX + ' 个城市 · 选择保存在本机</span></div>';
  html += '<div class="compare-chips">';
  state.compareCities.forEach(function (c, i) {
    html += '<span class="compare-chip"><span class="compare-dot" style="background:' +
      compareColor(i) + '"></span>' + esc(c.name) +
      '<button type="button" class="compare-remove" data-compare-remove="' + i +
      '" title="移出对比" aria-label="移出对比' + esc(c.name) + '">×</button></span>';
  });
  if (state.selected && !isInCompare(state.selected) &&
      state.compareCities.length < COMPARE_MAX) {
    html += '<button type="button" class="compare-add" id="compareAddCurrent">+ 加入当前城市（' +
      esc(state.selected.name) + "）</button>";
  }
  html += "</div>";
  if (state.compareCities.length < 2) {
    html += '<p class="compare-empty">再加入 ' + (2 - state.compareCities.length) +
      ' 个城市即可对比：在城市详情点「加入对比」，或在收藏栏点「+对比」。</p>';
  }
  if (state.compareCities.length) {
    var metrics = state.compareCities.map(function (c) {
      return compareMetrics(compareData[cityKey(c)]);
    });
    function cell(i, fn) {
      var entry = compareData[cityKey(state.compareCities[i])];
      if (entry && entry.loading && !entry.fc) return "加载中…";
      if (entry && entry.error && !entry.fc) return "加载失败";
      return fn(metrics[i]);
    }
    function num(v, unit) { return isNum(v) ? fmt(v) + unit : "—"; }
    html += '<div class="compare-table-wrap"><table class="compare-table"><thead><tr>' +
      '<th class="metric">指标</th>' +
      state.compareCities.map(function (c, i) {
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
        state.compareCities.map(function (c, i) {
          return "<td>" + cell(i, row[1]) + "</td>";
        }).join("") + "</tr>";
    });
    html += "</tbody></table></div>";
    var cacheNotes = state.compareCities.map(function (c) {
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
    var withData = state.compareCities.filter(function (c) {
      var e = compareData[cityKey(c)];
      return e && e.fc;
    }).length;
    if (state.compareCities.length >= 2 && withData >= 2) {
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
        var c = state.compareCities[Number(btn.dataset.compareRemove)];
        if (c) toggleCompare(c);
      });
    });
  drawCompareChart();
}
// 多线温度曲线：null 点断线不连成 0°C，颜色与图例色点一致
function drawCompareChart() {
  var canvas = document.getElementById("compareChart");
  if (!canvas || state.compareCities.length < 2) return;
  var series = state.compareCities.map(function (c, i) {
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
    state.needsDraw = true; // 筛选变化影响标签资格
    loadMarkerTemps();
  });
});
adminFilter.addEventListener("change", function () {
  state.admin = adminFilter.value;
  renderCityList();
  state.needsDraw = true;
  loadMarkerTemps();
});


// ---------- 选中城市 ----------
function selectCity(city, rotate, opts) {
  if (!validCity(city)) return;
  city = canonicalCity(city); // 搜索命中的预置城市归一，收藏/高亮才互通
  state.selected = city;
  state.needsDraw = true;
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
  hooks.refreshAll();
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

// ---------- 气象图层控件与时间轴（v0.7） ----------
// 图层按钮：关闭 / 温度 / 降水 / 风速；时间轴：未来 24 小时滑杆 +
// 播放/暂停 + 「现在」复位。时间轴统一北京时间（界面注明），只影响
// 地球仪图层与标记温度展示，不改详情/列表数据。数据走 data.js 的
// fetchLayerData（约 166 代表站分片批量、60 分钟缓存、429 退避、
// 过期兜底）；无缓存且加载失败才关图层
// 并中文提示，原有功能不受影响。
var LAYER_LEGENDS = {
  off: { title: "", left: "冷", right: "热",
    bar: "linear-gradient(90deg,#3b6fe0,#39c2d7,#3fd68f,#ffd166,#ff7b54,#e5484d)" },
  temperature: { title: "温度", left: "-25°C", right: "42°C",
    bar: "linear-gradient(90deg,#3b6fe0,#39c2d7,#3fd68f,#ffd166,#ff7b54,#e5484d)" },
  precipitation: { title: "降水概率", left: "0%", right: "100%",
    bar: "linear-gradient(90deg,#bee1fa,#78bef5,#3c8ceb,#2850d2,#5a28b4)" },
  wind: { title: "风速", left: "0 km/h", right: "80 km/h",
    bar: "linear-gradient(90deg,#8cdcaa,#bee178,#ffd166,#ff7b54,#e5484d,#963cb4)" }
};
var layerPlayTimer = null;
function layerEls() {
  return {
    btns: document.querySelectorAll("[data-layer]"),
    timeline: document.getElementById("layerTimeline"),
    slider: document.getElementById("layerSlider"),
    playBtn: document.getElementById("layerPlayBtn"),
    nowBtn: document.getElementById("layerNowBtn"),
    hourLabel: document.getElementById("layerHourLabel"),
    note: document.getElementById("layerNote"),
    legendTitle: document.getElementById("legendTitle"),
    legendLeft: document.getElementById("legendLeft"),
    legendBar: document.getElementById("legendBar"),
    legendRight: document.getElementById("legendRight")
  };
}
function stopLayerPlayback() {
  state.layerPlaying = false;
  if (layerPlayTimer) { clearInterval(layerPlayTimer); layerPlayTimer = null; }
}
function updateLayerUI() {
  var els = layerEls();
  Array.prototype.forEach.call(els.btns, function (btn) {
    var on = btn.dataset.layer === state.layer;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
  });
  if (els.timeline) els.timeline.hidden = state.layer === "off";
  if (els.slider) els.slider.value = String(state.layerHour);
  if (els.hourLabel) els.hourLabel.textContent = layerHourLabel(state.layerHour);
  if (els.playBtn) {
    els.playBtn.textContent = state.layerPlaying ? "⏸ 暂停" : "▶ 播放";
    els.playBtn.setAttribute("aria-label",
      state.layerPlaying ? "暂停时间轴播放" : "播放未来 24 小时");
  }
  var legend = LAYER_LEGENDS[state.layer] || LAYER_LEGENDS.off;
  if (els.legendTitle) els.legendTitle.textContent = legend.title;
  if (els.legendLeft) els.legendLeft.textContent = legend.left;
  if (els.legendRight) els.legendRight.textContent = legend.right;
  if (els.legendBar) els.legendBar.style.background = legend.bar;
}
function setLayerNote(text) {
  var note = document.getElementById("layerNote");
  if (note) note.textContent = text;
}
function layerReadyNote() {
  var data = getLayerData();
  var when = data ? fmtBeijingTime(data.fetchedAt) : "";
  var n = data && data.stations ? data.stations.length : LAYER_STATIONS.length;
  var stale = data && (data.stale || layerDataStale());
  return "基于 " + n + " 个代表站点插值（非卫星云图），" +
    "大洋等数据稀疏区自动变淡；时间轴为北京时间" +
    (when ? "，图层数据北京时间 " + when + " 更新" : "") +
    (stale ? "，刷新失败，显示旧图层，可能已过期" : "") + "。";
}
function layerRetryNote(attempt) {
  setLayerNote("接口限流，正在等待后自动重试（第 " + attempt + " 次）…" +
    (getLayerData() ? "当前先显示已有图层。" : ""));
}
function closeLayer(message) {
  stopLayerPlayback();
  state.layer = "off";
  state.layerHour = 0;
  state.needsDraw = true;
  setLayerNote(message ||
    "开启后显示基于城市站点插值的气象分布（非卫星云图），时间轴为北京时间。");
  updateLayerUI();
}
function setLayer(layer) {
  if (layer === "off") { closeLayer(); return Promise.resolve(); }
  state.layer = layer;
  state.needsDraw = true;
  updateLayerUI();
  if (layerDataFresh()) { setLayerNote(layerReadyNote()); return Promise.resolve(); }
  setLayerNote(getLayerData() ?
    "正在刷新图层数据，先显示已有图层…" :
    "正在加载图层数据（" + LAYER_STATIONS.length + " 个代表站批量请求）…");
  return fetchLayerData(false, layerRetryNote).then(function () {
    if (state.layer !== layer) return; // 用户已切换/关闭，旧结果不回填界面
    setLayerNote(layerReadyNote());
    state.needsDraw = true;
    updateLayerUI();
  }).catch(function () {
    if (state.layer !== layer) return;
    // 失败降级：只关图层，其他功能照常
    closeLayer("气象图层加载失败，已关闭图层；详情、列表与地球仪照常使用，稍后可重试。");
    showStatus("气象图层加载失败，已关闭图层，其他功能不受影响。", 5000);
  });
}
// 刷新时图层数据跟随：手动刷新强制重拉，自动刷新只在过期时重拉
function refreshLayerIfNeeded(force) {
  if (state.layer === "off") return Promise.resolve();
  if (!force && layerDataFresh()) return Promise.resolve();
  var layer = state.layer;
  return fetchLayerData(!!force, layerRetryNote).then(function () {
    if (state.layer === layer) { setLayerNote(layerReadyNote()); updateLayerUI(); }
  }).catch(function () {
    if (state.layer === layer) {
      closeLayer("气象图层刷新失败，已关闭图层；其他功能照常使用。");
      showStatus("气象图层刷新失败，已关闭图层，其他功能不受影响。", 5000);
    }
  });
}
function initLayerControls() {
  var els = layerEls();
  Array.prototype.forEach.call(els.btns, function (btn) {
    btn.addEventListener("click", function () { setLayer(btn.dataset.layer); });
  });
  if (els.slider) {
    els.slider.addEventListener("input", function () {
      stopLayerPlayback(); // 手动拖动即暂停，避免播放跟手抢
      state.layerHour = Math.max(0, Math.min(24, Number(els.slider.value) || 0));
      state.needsDraw = true;
      updateLayerUI();
    });
  }
  if (els.playBtn) {
    els.playBtn.addEventListener("click", function () {
      if (state.layerPlaying) { stopLayerPlayback(); updateLayerUI(); return; }
      if (state.layerHour >= 24) state.layerHour = 0; // 播完再点从现在重播
      state.layerPlaying = true;
      updateLayerUI();
      layerPlayTimer = setInterval(function () {
        if (state.layerHour >= 24) {
          stopLayerPlayback(); updateLayerUI(); return; // 播到 +24 小时停住
        }
        state.layerHour += 1;
        state.needsDraw = true;
        updateLayerUI();
      }, 900);
    });
  }
  if (els.nowBtn) {
    els.nowBtn.addEventListener("click", function () {
      stopLayerPlayback();
      state.layerHour = 0;
      state.needsDraw = true;
      updateLayerUI();
    });
  }
  updateLayerUI();
}


export { toggleFavorite, loadCityDetail, renderDetail, drawHourlyChart,
  renderAdminFilter, renderCityList, renderFavorites, isInCompare,
  toggleCompare, loadCompare, renderCompare, drawCompareChart,
  selectCity, showStatus, updateOfflineBanner, initLayerControls,
  refreshLayerIfNeeded };
