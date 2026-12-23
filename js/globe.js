// 全球天气动态 - 地球仪渲染（原生 ES 模块，零构建）
// 职责：Canvas 正射投影、陆地轮廓/经纬网/昼夜、城市标记与标签疏密、
// 气象热力图层（城市站点 IDW 插值）、拖动/缩放/点击选城、空闲自转。
// 选城回调经 hooks.selectCity 注入（ui.js），本模块不依赖渲染层。
import { CITIES, state, hooks, palette, tempColor, tempColorRGB,
  cityKey, isNum, getLayerData, layerValueAt } from "./data.js";
import { LAND_RINGS } from "./land.js";

var globe = document.getElementById("globe");
var ctx = globe.getContext("2d");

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
var LAND = (LAND_RINGS || []).map(function (ring) {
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

// ---------- 气象热力图层（城市站点 IDW 插值，非卫星云图） ----------
// 渲染：低分辨率粗网格（桌面 56×56、手机 40×40）逐格做球面 IDW
// 插值到离屏画布，再平滑放大贴到球盘；结果按图层/时刻/视角/尺寸
// 缓存，静止时不重算（tick 本就按需重绘）。数据稀疏区域（远离所有
// 站点，如大洋中心）按最近站点距离降透明度直至透明，不假装全覆盖。
var LAYER_SCALES = {
  precipitation: [[0, [190, 225, 250]], [20, [120, 190, 245]],
    [50, [60, 140, 235]], [80, [40, 80, 210]], [100, [90, 40, 180]]],
  wind: [[0, [140, 220, 170]], [15, [190, 225, 120]], [30, [255, 209, 102]],
    [45, [255, 123, 84]], [60, [229, 72, 77]], [80, [150, 60, 180]]]
};
function layerScaleColor(layer, v) {
  if (layer === "temperature") return tempColorRGB(v); // 与标记同一色标
  var stops = LAYER_SCALES[layer];
  if (v <= stops[0][0]) return stops[0][1];
  for (var i = 1; i < stops.length; i++) {
    if (v <= stops[i][0]) {
      var a = stops[i - 1], b = stops[i];
      var f = (v - a[0]) / (b[0] - a[0]);
      return [0, 1, 2].map(function (k) {
        return Math.round(a[1][k] + (b[1][k] - a[1][k]) * f);
      });
    }
  }
  return stops[stops.length - 1][1];
}
var layerCanvas = document.createElement("canvas");
var layerCacheKey = "";
function drawLayer(cx, cy, radius, w) {
  if (state.layer === "off") return;
  var data = getLayerData();
  if (!data || !data.stations.length) return;
  var grid = w < 600 ? 40 : 56; // 手机端粗网格裁剪，保拖动流畅
  var key = [state.layer, state.layerHour, state.rotLon.toFixed(2),
    state.rotLat.toFixed(2), Math.round(radius), grid,
    state.currentTheme, data.fetchedAt].join("|");
  if (key !== layerCacheKey) {
    layerCacheKey = key;
    renderLayerGrid(data, grid);
  }
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(layerCanvas, cx - radius, cy - radius, radius * 2, radius * 2);
  ctx.restore();
}
function renderLayerGrid(data, grid) {
  layerCanvas.width = grid; layerCanvas.height = grid;
  var lctx = layerCanvas.getContext("2d");
  var img = lctx.createImageData(grid, grid);
  var px = img.data;
  // 站点球面坐标与当前图层/时刻的值（缺失为 NaN，插值时跳过）
  if (!data._vecs) {
    data._vecs = data.stations.map(function (s) { return toVec(s.lat, s.lon); });
  }
  var vecs = data._vecs;
  var vals = data.stations.map(function (s) {
    var v = s[state.layer][state.layerHour];
    return isNum(v) ? v : NaN;
  });
  // 只保留可能影响可见半球的站点（与盘心夹角 <125°），减少逐格计算
  var center = toVec(state.rotLat, state.rotLon);
  var cand = [];
  for (var si = 0; si < vecs.length; si++) {
    if (isNaN(vals[si])) continue;
    var v0 = vecs[si];
    if (v0[0] * center[0] + v0[1] * center[1] + v0[2] * center[2] > -0.57) {
      cand.push(si);
    }
  }
  var lon0 = state.rotLon * DEG, lat0 = state.rotLat * DEG;
  var cosLon = Math.cos(lon0), sinLon = Math.sin(lon0);
  var cosLat = Math.cos(lat0), sinLat = Math.sin(lat0);
  var CUT = 0.82; // cos(35°)：超过此角距离的站点权重可忽略且不计入覆盖
  for (var gy = 0; gy < grid; gy++) {
    var ny = 1 - (gy + 0.5) / grid * 2;
    for (var gx = 0; gx < grid; gx++) {
      var nx = (gx + 0.5) / grid * 2 - 1;
      var r2 = nx * nx + ny * ny;
      if (r2 > 1) continue; // 球盘外透明
      var nz = Math.sqrt(1 - r2);
      // 逆正射投影：盘面坐标 -> 单位球面坐标（makeProjector 的逆变换）
      var wy = ny * cosLat + nz * sinLat;
      var z1 = -ny * sinLat + nz * cosLat;
      var wx = nx * cosLon + z1 * sinLon;
      var wz = -nx * sinLon + z1 * cosLon;
      var sumW = 0, sumWV = 0, maxDot = -1;
      for (var ci = 0; ci < cand.length; ci++) {
        var idx = cand[ci];
        var sv = vecs[idx];
        var dot = wx * sv[0] + wy * sv[1] + wz * sv[2];
        if (dot < CUT) continue;
        if (dot > maxDot) maxDot = dot;
        var d2 = 2 - 2 * dot; // 弦长平方，近似角距离平方
        var weight = 1 / (d2 + 0.004);
        sumW += weight;
        sumWV += weight * vals[idx];
      }
      if (!sumW) continue; // 无站点覆盖：保持透明，诚实留白
      var value = sumWV / sumW;
      var rgb = layerScaleColor(state.layer, value);
      // 透明度：基础值按图层（降水概率低时更淡），再按最近站点
      // 距离衰减——离站点越远越淡，大洋等稀疏区不假装有数据
      var base = state.layer === "precipitation" ?
        0.10 + 0.55 * Math.min(1, Math.max(0, value) / 100) : 0.52;
      var fade = Math.max(0.12, Math.min(1, (maxDot - CUT) / 0.165));
      var o = (gy * grid + gx) * 4;
      px[o] = rgb[0]; px[o + 1] = rgb[1]; px[o + 2] = rgb[2];
      px[o + 3] = Math.round(255 * base * fade);
    }
  }
  lctx.putImageData(img, 0, 0);
}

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
  // 气象热力图层（开启时）：压在底图/昼夜之上、海岸线与标记之下，
  // 城市标记与标签保持可读，点击命中不受影响
  drawLayer(cx, cy, radius, w);
  ctx.restore();

  // 城市标记（按温度着色）+ 标签疏密优化：
  // 按缩放分级显示标签（选中 > 收藏 > 省会/大城市 > 普通地级市），
  // 标签按优先级贪心摆放、保持最小间距，重叠的次要标签自动隐藏，
  // 不用引线；标记大小随缩放收敛（sqrt 增长并封顶），放大不糊成一团。
  markerScreen = [];
  var favKeys = {};
  state.favorites.forEach(function (c) { favKeys[cityKey(c)] = true; });
  var zoom = state.zoom;
  var labelCandidates = [];
  // 绘制集合 = 预置城市 + 选中城市 + 收藏城市（去重）：搜索到的非预置
  // 城市（如京都、义乌）也要有标记和标签，不能在球面上隐身
  var drawSeen = {}, drawCities = [];
  CITIES.concat(state.favorites)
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
    if (state.layer !== "off") {
      // 时间轴只改地球仪标记展示，不改详情/列表数据；缺失时刻保留当前温度
      var layerT = layerValueAt(city, "temperature", state.layerHour);
      if (layerT !== null) t = layerT;
    }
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
    state.needsDraw = true;
  }
  if (state.dragging || state.animating || state.needsDraw ||
      now - lastDrawAt > 60000) {
    drawGlobe();
    state.needsDraw = false;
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
    if (best) hooks.selectCity(best.city, false);
  }
}
globe.addEventListener("pointerup", function (e) { endPointer(e, false); });
globe.addEventListener("pointercancel", function (e) { endPointer(e, true); });
globe.addEventListener("wheel", function (e) {
  e.preventDefault();
  if (e.deltaY === 0) return; // 触控板横滑不误触发缩小
  state.lastInteract = Date.now();
  state.zoom = Math.max(0.7, Math.min(5, state.zoom * (e.deltaY < 0 ? 1.1 : 0.9)));
  state.needsDraw = true;
}, { passive: false });


export { drawGlobe, tick, rotateTo, normLon, toVec, LAYER_SCALES, layerScaleColor };
