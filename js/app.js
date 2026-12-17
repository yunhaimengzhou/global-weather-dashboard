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
    tab: "china",
    admin: "全部",           // 省份 / 国家筛选，全部表示不过滤
    rotLon: 115,             // 地球仪中心经度（初始朝向东亚）
    rotLat: 28,              // 地球仪中心纬度
    zoom: 1,                 // 缩放倍数
    dragging: false,
    animating: false,
    lastInteract: 0
  };

  var globe = document.getElementById("globe");
  var ctx = globe.getContext("2d");
  var detailEl = document.getElementById("detail");
  var cityListEl = document.getElementById("cityList");
  var searchInput = document.getElementById("searchInput");
  var searchResults = document.getElementById("searchResults");
  var adminFilter = document.getElementById("adminFilter");
  var cityCountEl = document.getElementById("cityCount");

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
  function weatherIcon(code) { return (WEATHER[code] || ["未知", "🌡️"])[1]; }
  // 风向角度 -> 中文方位
  function windDir(deg) {
    if (deg === null || deg === undefined) return "";
    var dirs = ["北", "东北", "东", "东南", "南", "西南", "西", "西北"];
    return dirs[Math.round(deg / 45) % 8] + "风";
  }
  // 紫外线等级
  function uvLevel(uv) {
    if (uv === null || uv === undefined) return "—";
    if (uv < 3) return "低";
    if (uv < 6) return "中等";
    if (uv < 8) return "高";
    if (uv < 11) return "很高";
    return "极高";
  }
  // AQI（美国标准）等级
  function aqiLevel(aqi) {
    if (aqi === null || aqi === undefined) return "—";
    if (aqi <= 50) return "优";
    if (aqi <= 100) return "良";
    if (aqi <= 150) return "轻度污染";
    if (aqi <= 200) return "中度污染";
    if (aqi <= 300) return "重度污染";
    return "严重污染";
  }
  // 温度 -> 标记颜色（冷蓝到热红）
  function tempColor(t) {
    if (t === null || t === undefined || isNaN(t)) return "#9db4d4";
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
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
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
  function loadMarkerTemps() {
    var list = visibleCities().filter(function (c) {
      return state.temps[c.lat + "," + c.lon] === undefined;
    });
    if (!list.length) { renderCityList(); return Promise.resolve(); }
    var seq = ++tempLoadSeq;
    var chunks = [];
    for (var i = 0; i < list.length; i += 100) chunks.push(list.slice(i, i + 100));
    var chain = Promise.resolve();
    chunks.forEach(function (chunk) {
      chain = chain.then(function () {
        if (seq !== tempLoadSeq) return; // 筛选已切换，放弃旧批次
        var lats = chunk.map(function (c) { return c.lat; }).join(",");
        var lons = chunk.map(function (c) { return c.lon; }).join(",");
        var url = "https://api.open-meteo.com/v1/forecast?latitude=" + lats +
          "&longitude=" + lons + "&current=temperature_2m&timezone=auto";
        return fetchJSON(url).then(function (data) {
          var arr = Array.isArray(data) ? data : [data];
          arr.forEach(function (item, j) {
            if (item && item.current && chunk[j]) {
              state.temps[chunk[j].lat + "," + chunk[j].lon] = item.current.temperature_2m;
            }
          });
          renderCityList();
        }).catch(function () { /* 单批失败不阻塞，标记显示中性色 */ });
      });
    });
    return chain;
  }
  // 拉取单个城市详情：预报 + 空气质量（空气质量失败时降级为无数据）
  function loadCityDetail(city) {
    detailEl.innerHTML = '<p class="placeholder">正在加载 ' + esc(city.name) + ' 的天气…</p>';
    var forecastUrl = "https://api.open-meteo.com/v1/forecast?latitude=" + city.lat +
      "&longitude=" + city.lon +
      "&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m,wind_direction_10m" +
      "&hourly=temperature_2m,precipitation_probability,weather_code" +
      "&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max,precipitation_probability_max" +
      "&timezone=auto&forecast_days=10";
    var aqUrl = "https://air-quality-api.open-meteo.com/v1/air-quality?latitude=" + city.lat +
      "&longitude=" + city.lon + "&current=us_aqi,pm2_5,pm10";
    var aqPromise = fetchJSON(aqUrl).catch(function () { return null; });
    return Promise.all([fetchJSON(forecastUrl), aqPromise]).then(function (res) {
      renderDetail(city, res[0], res[1]);
    }).catch(function (err) {
      detailEl.innerHTML =
        '<div class="error-box"><p>😢 ' + esc(city.name) + ' 的天气数据加载失败（' + esc(err.message) +
        '）。<br>请检查网络连接后重试。</p>' +
        '<button class="retry-btn" id="retryBtn" type="button">重试</button></div>';
      document.getElementById("retryBtn").addEventListener("click", function () {
        loadCityDetail(city);
      });
    });
  }

  // ---------- 详情渲染 ----------
  function renderDetail(city, fc, aq) {
    var cur = fc.current || {};
    var daily = fc.daily || {};
    var hourly = fc.hourly || {};
    var aqi = aq && aq.current ? aq.current.us_aqi : null;
    var pm25 = aq && aq.current ? aq.current.pm2_5 : null;
    var todayUv = daily.uv_index_max ? daily.uv_index_max[0] : null;
    var sunrise = daily.sunrise && daily.sunrise[0] ? daily.sunrise[0].slice(11, 16) : "—";
    var sunset = daily.sunset && daily.sunset[0] ? daily.sunset[0].slice(11, 16) : "—";
    var sub = [city.admin, city.en, fc.timezone].filter(Boolean).join(" · ");

    var html = "";
    html += '<div class="detail-head"><div><h2>' + weatherIcon(cur.weather_code) + " " + esc(city.name) +
      '</h2><div class="sub">' + esc(sub) + "</div></div>" +
      '<div style="text-align:right"><div class="big-temp">' + fmt(cur.temperature_2m) + '°</div>' +
      '<div class="condition">' + weatherText(cur.weather_code) + "</div></div></div>";

    html += '<div class="grid">';
    html += card("体感温度", fmt(cur.apparent_temperature) + "°C");
    html += card("相对湿度", fmt(cur.relative_humidity_2m) + "%");
    html += card("风速", fmt(cur.wind_speed_10m) + " km/h", windDir(cur.wind_direction_10m));
    html += card("紫外线（今日最高）", fmt(todayUv, 1), uvLevel(todayUv));
    html += card("空气质量 AQI", fmt(aqi), aqiLevel(aqi) + (pm25 != null ? " · PM2.5 " + fmt(pm25) : ""));
    html += card("日出 / 日落", sunrise + " / " + sunset);
    html += "</div>";

    html += '<h3 class="section-title">未来 24 小时温度</h3><canvas id="hourlyChart"></canvas>';

    html += '<h3 class="section-title">未来 10 天预报</h3><div class="daily">';
    var weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
    (daily.time || []).forEach(function (dateStr, i) {
      var d = new Date(dateStr + "T00:00:00");
      var label = i === 0 ? "今天" : weekdays[d.getDay()];
      var rain = daily.precipitation_probability_max ? daily.precipitation_probability_max[i] : null;
      html += '<div class="daily-row"><span>' + label + " " + dateStr.slice(5) + "</span>" +
        '<span class="cond">' + weatherIcon(daily.weather_code[i]) + " " + weatherText(daily.weather_code[i]) + "</span>" +
        '<span class="rain">' + (rain != null ? "💧" + fmt(rain) + "%" : "") + "</span>" +
        '<span class="range">' + fmt(daily.temperature_2m_min[i]) + "° ~ " +
        fmt(daily.temperature_2m_max[i]) + "°</span></div>";
    });
    html += "</div>";
    html += '<p class="updated">数据更新时间：' + esc((cur.time || "").replace("T", " ")) +
      "（当地时间）· 来源 Open-Meteo</p>";
    detailEl.innerHTML = html;

    drawHourlyChart(hourly, cur.time);
    function card(label, value, note) {
      return '<div class="card"><div class="label">' + label + '</div><div class="value">' +
        value + "</div>" + (note ? '<div class="note">' + esc(note) + "</div>" : "") + "</div>";
    }
  }

  // 24 小时温度曲线（Canvas 手绘，零依赖）
  function drawHourlyChart(hourly, currentTime) {
    var canvas = document.getElementById("hourlyChart");
    if (!canvas || !hourly.time) return;
    var startIdx = 0;
    if (currentTime) {
      var hourKey = currentTime.slice(0, 13) + ":00";
      var idx = hourly.time.indexOf(hourKey);
      if (idx >= 0) startIdx = idx;
    }
    var times = hourly.time.slice(startIdx, startIdx + 24);
    var temps = hourly.temperature_2m.slice(startIdx, startIdx + 24);
    if (!temps.length) return;

    var dpr = window.devicePixelRatio || 1;
    var w = canvas.clientWidth, h = canvas.clientHeight;
    canvas.width = w * dpr; canvas.height = h * dpr;
    var c = canvas.getContext("2d");
    c.scale(dpr, dpr);

    var min = Math.min.apply(null, temps), max = Math.max.apply(null, temps);
    if (max - min < 4) { max += 2; min -= 2; }
    var padL = 34, padR = 12, padT = 22, padB = 26;
    function X(i) { return padL + (w - padL - padR) * i / (temps.length - 1); }
    function Y(t) { return padT + (h - padT - padB) * (1 - (t - min) / (max - min)); }

    // 网格线与纵轴刻度
    c.strokeStyle = "rgba(147,167,196,.25)"; c.fillStyle = "#93a7c4";
    c.font = "11px sans-serif"; c.lineWidth = 1;
    [min, (min + max) / 2, max].forEach(function (t) {
      c.beginPath(); c.moveTo(padL, Y(t)); c.lineTo(w - padR, Y(t)); c.stroke();
      c.fillText(Math.round(t) + "°", 6, Y(t) + 4);
    });
    // 面积填充
    c.beginPath();
    temps.forEach(function (t, i) { i === 0 ? c.moveTo(X(i), Y(t)) : c.lineTo(X(i), Y(t)); });
    c.lineTo(X(temps.length - 1), h - padB); c.lineTo(X(0), h - padB); c.closePath();
    c.fillStyle = "rgba(77,163,255,.18)"; c.fill();
    // 折线
    c.beginPath();
    temps.forEach(function (t, i) { i === 0 ? c.moveTo(X(i), Y(t)) : c.lineTo(X(i), Y(t)); });
    c.strokeStyle = "#4da3ff"; c.lineWidth = 2; c.stroke();
    // 数据点与标签（每 3 小时标一次）
    temps.forEach(function (t, i) {
      if (i % 3 !== 0) return;
      c.beginPath(); c.arc(X(i), Y(t), 3, 0, Math.PI * 2);
      c.fillStyle = tempColor(t); c.fill();
      c.fillStyle = "#e8f0fb"; c.textAlign = "center";
      c.fillText(Math.round(t) + "°", X(i), Y(t) - 8);
      c.fillStyle = "#93a7c4";
      c.fillText(times[i].slice(11, 16), X(i), h - 8);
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
  // 按当前旋转把三维坐标投影到屏幕，返回 [x, y, z]，z>0 为正面可见
  function project(vec, cx, cy, radius) {
    var lon0 = state.rotLon * DEG, lat0 = state.rotLat * DEG;
    // 先绕 Y 轴转经度，再绕 X 轴转纬度
    var x1 = vec[0] * Math.cos(lon0) - vec[2] * Math.sin(lon0);
    var z1 = vec[0] * Math.sin(lon0) + vec[2] * Math.cos(lon0);
    var y2 = vec[1] * Math.cos(lat0) - z1 * Math.sin(lat0);
    var z2 = vec[1] * Math.sin(lat0) + z1 * Math.cos(lat0);
    return [cx + x1 * radius, cy - y2 * radius, z2];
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
      var pts = new Array(n);
      for (var i = 0; i < n; i++) {
        var v = vec[i];
        var x1 = v[0] * cosLon - v[2] * sinLon;
        var z1 = v[0] * sinLon + v[2] * cosLon;
        var y2 = v[1] * cosLat - z1 * sinLat;
        var z2 = v[1] * sinLat + z1 * cosLat;
        pts[i] = { x: x1, y: y2, z: z2, sx: cx + x1 * radius, sy: cy - y2 * radius };
      }
      var started = false;     // 当前是否在正面描绘中
      var exitInfo = null;     // 最近一次穿出临边的信息，等待穿回时补弧
      var firstEntry = null;
      for (var k = 0; k < n; k++) {
        var a = pts[k], b = pts[(k + 1) % n];
        var aFront = a.z > 0, bFront = b.z > 0;
        if (aFront) {
          if (!started) { fill.moveTo(a.sx, a.sy); coast.moveTo(a.sx, a.sy); started = true; }
          else { fill.lineTo(a.sx, a.sy); coast.lineTo(a.sx, a.sy); }
        }
        if (aFront !== bFront) {
          var t = a.z / (a.z - b.z);
          var ix = a.x + (b.x - a.x) * t;
          var iy = a.y + (b.y - a.y) * t;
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
    landGrad.addColorStop(0, "#5da271");
    landGrad.addColorStop(0.55, "#3d7a52");
    landGrad.addColorStop(1, "#26543c");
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

  var markerScreen = []; // 最近一帧标记的屏幕位置，用于点击命中
  function drawGlobe() {
    var dpr = window.devicePixelRatio || 1;
    var w = globe.clientWidth, h = globe.clientHeight;
    if (globe.width !== w * dpr) { globe.width = w * dpr; globe.height = h * dpr; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    var cx = w / 2, cy = h / 2;
    var radius = Math.min(w, h) * 0.44 * state.zoom;

    // 海洋底色 + 昼夜渐变
    var sun = project(sunVec(new Date()), cx, cy, radius);
    var grad = ctx.createRadialGradient(sun[0], sun[1], radius * 0.1, cx, cy, radius * 1.25);
    grad.addColorStop(0, "#2e6fb8");
    grad.addColorStop(0.55, "#1d4e86");
    grad.addColorStop(1, "#0e2c52");
    ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = grad; ctx.fill();
    ctx.strokeStyle = "rgba(140,190,255,.55)"; ctx.lineWidth = 1.5; ctx.stroke();

    // 陆地轮廓底图（Natural Earth），再叠经纬网
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.clip();
    var coastPath = drawLand(cx, cy, radius, sun);

    // 经纬网（每 20 度一条）
    ctx.strokeStyle = "rgba(180,215,255,.22)"; ctx.lineWidth = 1;
    var lat, lon, p, started;
    for (lon = -180; lon < 180; lon += 20) {
      ctx.beginPath(); started = false;
      for (lat = -90; lat <= 90; lat += 3) {
        p = project(toVec(lat, lon), cx, cy, radius);
        if (p[2] > 0) { started ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); started = true; }
        else started = false;
      }
      ctx.stroke();
    }
    for (lat = -60; lat <= 60; lat += 20) {
      ctx.beginPath(); started = false;
      for (lon = -180; lon <= 180; lon += 3) {
        p = project(toVec(lat, lon), cx, cy, radius);
        if (p[2] > 0) { started ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); started = true; }
        else started = false;
      }
      ctx.stroke();
    }
    // 夜晚侧压暗（太阳方向的反侧）
    var night = ctx.createRadialGradient(
      cx - (sun[0] - cx) * 1.4, cy - (sun[1] - cy) * 1.4, radius * 0.2,
      cx, cy, radius * 1.3);
    night.addColorStop(0, "rgba(2,8,24,.55)");
    night.addColorStop(0.6, "rgba(2,8,24,.12)");
    night.addColorStop(1, "rgba(2,8,24,0)");
    ctx.fillStyle = night;
    ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
    // 海岸线描边（压暗之后画，夜晚侧也看得清轮廓）
    if (coastPath) {
      ctx.strokeStyle = "rgba(205,242,214,.8)"; ctx.lineWidth = 1;
      ctx.stroke(coastPath);
    }
    ctx.restore();

    // 城市标记（按温度着色，选中城市放大并加白圈）
    markerScreen = [];
    CITIES.forEach(function (city) {
      var pt = project(toVec(city.lat, city.lon), cx, cy, radius);
      if (pt[2] <= 0.02) return; // 背面不画
      var isSel = state.selected && city.name === state.selected.name &&
        Math.abs(city.lat - state.selected.lat) < 0.01;
      var t = state.temps[city.lat + "," + city.lon];
      var r = (isSel ? 7 : 3.4) * Math.max(0.8, state.zoom * 0.9);
      ctx.beginPath(); ctx.arc(pt[0], pt[1], r, 0, Math.PI * 2);
      ctx.fillStyle = tempColor(t); ctx.fill();
      ctx.strokeStyle = isSel ? "#ffffff" : "rgba(10,20,40,.65)";
      ctx.lineWidth = isSel ? 2.5 : 1; ctx.stroke();
      if (isSel || (state.zoom > 1.6 && t != null &&
          (state.tab === "world" || state.admin !== "全部"))) {
        ctx.fillStyle = "#e8f0fb"; ctx.font = "12px sans-serif"; ctx.textAlign = "center";
        ctx.fillText(city.name + (t != null ? " " + Math.round(t) + "°" : ""), pt[0], pt[1] - r - 5);
        ctx.textAlign = "left";
      }
      markerScreen.push({ city: city, x: pt[0], y: pt[1], r: Math.max(r, 10) });
    });
  }

  // 动画循环：空闲时缓慢自转，拖动/动画时不自转
  function tick() {
    var idle = Date.now() - state.lastInteract > 4000;
    if (idle && !state.dragging && !state.animating) state.rotLon += 0.03;
    drawGlobe();
    requestAnimationFrame(tick);
  }
  // 平滑把地球转到目标城市
  function rotateTo(city) {
    var targetLon = city.lon;
    var targetLat = Math.max(-60, Math.min(60, city.lat));
    var startLon = state.rotLon, startLat = state.rotLat;
    // 经度走最短路径
    var dLon = ((targetLon - startLon + 540) % 360) - 180;
    var dLat = targetLat - startLat;
    var start = performance.now(), duration = 750;
    state.animating = true;
    function step(now) {
      var f = Math.min(1, (now - start) / duration);
      var ease = 1 - Math.pow(1 - f, 3);
      state.rotLon = startLon + dLon * ease;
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
    pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    state.dragging = true; dragMoved = 0;
    lastX = e.clientX; lastY = e.clientY;
    state.lastInteract = Date.now();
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
        state.zoom = Math.max(0.7, Math.min(2.4, state.zoom * dist / pinchDist));
      }
      pinchDist = dist; dragMoved += 10;
      return;
    }
    var dx = e.clientX - lastX, dy = e.clientY - lastY;
    lastX = e.clientX; lastY = e.clientY;
    dragMoved += Math.abs(dx) + Math.abs(dy);
    state.rotLon -= dx * 0.35; // 向右拖动时地表跟随右移，中心经度减小
    state.rotLat = Math.max(-75, Math.min(75, state.rotLat + dy * 0.3));
  });
  function endPointer(e) {
    var wasClick = state.dragging && dragMoved < 6 && Object.keys(pointers).length === 1;
    delete pointers[e.pointerId];
    if (Object.keys(pointers).length < 2) pinchDist = 0;
    if (Object.keys(pointers).length === 0) state.dragging = false;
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
  globe.addEventListener("pointerup", endPointer);
  globe.addEventListener("pointercancel", endPointer);
  globe.addEventListener("wheel", function (e) {
    e.preventDefault();
    state.lastInteract = Date.now();
    state.zoom = Math.max(0.7, Math.min(2.4, state.zoom * (e.deltaY < 0 ? 1.1 : 0.9)));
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
    var list = visibleCities();
    cityCountEl.textContent = "共 " + list.length + " 个城市";
    cityListEl.innerHTML = list.map(function (c, i) {
      var t = state.temps[c.lat + "," + c.lon];
      var sel = state.selected && c.name === state.selected.name &&
        Math.abs(c.lat - state.selected.lat) < 0.01 &&
        Math.abs(c.lon - state.selected.lon) < 0.01;
      return '<button type="button" class="city-chip' + (sel ? " selected" : "") +
        '" data-i="' + i + '" title="' + esc(c.admin) + '"><span>' + esc(c.name) + '</span>' +
        '<span class="t" style="color:' + tempColor(t) + '">' +
        (t != null ? Math.round(t) + "°" : "—") + "</span></button>";
    }).join("");
    Array.prototype.forEach.call(cityListEl.children, function (btn) {
      btn.addEventListener("click", function () {
        var city = list[Number(btn.dataset.i)];
        if (city) selectCity(city, true);
      });
    });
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
      loadMarkerTemps();
    });
  });
  adminFilter.addEventListener("change", function () {
    state.admin = adminFilter.value;
    renderCityList();
    loadMarkerTemps();
  });

  // ---------- 选中城市 ----------
  function selectCity(city, rotate) {
    state.selected = city;
    state.lastInteract = Date.now();
    if (rotate) rotateTo(city);
    renderCityList();
    loadCityDetail(city);
  }

  // ---------- 搜索任意城市（Open-Meteo 地理编码） ----------
  var searchTimer = null;
  searchInput.addEventListener("input", function () {
    clearTimeout(searchTimer);
    var q = searchInput.value.trim();
    if (q.length < 1) { searchResults.hidden = true; return; }
    searchTimer = setTimeout(function () {
      var url = "https://geocoding-api.open-meteo.com/v1/search?name=" +
        encodeURIComponent(q) + "&count=8&language=zh&format=json";
      fetchJSON(url).then(function (data) {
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
              name: r.name, en: r.name, lat: r.latitude, lon: r.longitude,
              region: "search", admin: [r.admin1, r.country].filter(Boolean).join(" · ")
            }, true);
          });
        });
      }).catch(function () {
        searchResults.innerHTML = '<div class="search-empty">搜索失败，请检查网络后重试</div>';
        searchResults.hidden = false;
      });
    }, 350);
  });
  document.addEventListener("click", function (e) {
    if (!e.target.closest(".search-box")) searchResults.hidden = true;
  });

  // ---------- 刷新与初始化 ----------
  function refreshAll() {
    state.temps = {};
    renderCityList();
    loadMarkerTemps();
    if (state.selected) loadCityDetail(state.selected);
  }
  document.getElementById("refreshBtn").addEventListener("click", refreshAll);
  setInterval(refreshAll, 60 * 60 * 1000); // 每小时自动刷新

  renderAdminFilter();
  renderCityList();
  loadMarkerTemps();
  var defaultCity = CITIES.filter(function (c) { return c.name === "长春"; })[0] || CITIES[0];
  selectCity(defaultCity, true);
  requestAnimationFrame(tick);
})();
