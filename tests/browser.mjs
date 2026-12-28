// 真浏览器回归测试（可选）：需要 puppeteer-core 与 Chrome/Chromium。
// 用法：
//   npm i puppeteer-core   # 或用已有安装
//   CHROME_PATH=/path/to/chrome node tests/browser.mjs
// 若 puppeteer-core 不在默认解析路径：PUPPETEER_CORE_PATH=/path/to/puppeteer-core node tests/browser.mjs
// 脚本自带静态服务器与 Open-Meteo mock，不消耗真实 API 配额。
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const MIME = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript",
  ".png": "image/png", ".webmanifest": "application/manifest+json", ".md": "text/plain" };
const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (p.endsWith("/")) p += "index.html";
    const file = normalize(join(root, p));
    if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
    const data = await readFile(file);
    res.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream" });
    res.end(data);
  } catch { res.writeHead(404); res.end("not found"); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = "http://127.0.0.1:" + server.address().port + "/";

let puppeteer;
try {
  let spec = process.env.PUPPETEER_CORE_PATH || "puppeteer-core";
  if (spec.startsWith("/")) {
    const { pathToFileURL } = await import("node:url");
    const { existsSync } = await import("node:fs");
    const entry = join(spec, "lib/puppeteer/puppeteer-core.js");
    spec = pathToFileURL(existsSync(entry) ? entry : spec).href;
  }
  puppeteer = (await import(spec)).default;
} catch (e) {
  console.log("SKIP 未找到 puppeteer-core，请先安装或设置 PUPPETEER_CORE_PATH");
  server.close(); process.exit(2);
}
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  headless: true, args: ["--no-sandbox"]
});
let pass = 0, fail = 0;
const check = (n, c, x = "") => { c ? pass++ : fail++; console.log(c ? "PASS" : "FAIL", n, x); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let mockMode = "normal"; // normal | race | aqfail | missingHour | layerfail
let layerRequests = 0; const layerChunkSizes = [];
let nanjingDetailCount = 0;
const NJ = { name: "南京", en: "", lat: 32.0436, lon: 118.7622, region: "china", admin: "江苏" };
const CC = { name: "长春", en: "", lat: 43.8844, lon: 125.318, region: "china", admin: "吉林" };
function mock(url) {
  const u = new URL(url);
  if (u.hostname.startsWith("air-quality")) return { current: { us_aqi: 68, pm2_5: 32 } };
  if (u.hostname.startsWith("geocoding")) return { results: [] };
  const lats = u.searchParams.get("latitude").split(",").map(Number);
  const lons = u.searchParams.get("longitude").split(",").map(Number);
  const tempAt = (lat, lon) => Math.round((30 - lat * 1.05 + Math.sin(lon) * 2) * 10) / 10;
  if ((u.searchParams.get("hourly") || "").includes("wind_speed_10m")) {
    // v0.7 图层批量：统一北京时间轴 25 小时，温度随小时明显变化便于断言
    layerRequests++; layerChunkSizes.push(lats.length);
    const start = u.searchParams.get("start_hour") || "2026-12-23T09:00";
    const baseMs = Date.parse(start + ":00Z");
    const times = [], pad2 = (n) => String(n).padStart(2, "0");
    for (let h = 0; h < 25; h++) {
      const d = new Date(baseMs + h * 3600e3);
      times.push(d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" +
        pad2(d.getUTCDate()) + "T" + pad2(d.getUTCHours()) + ":00");
    }
    return lats.map((lat, i) => {
      const b = tempAt(lat, lons[i]);
      return { timezone: "Asia/Shanghai", hourly: { time: times,
        temperature_2m: times.map((_, h) => Math.round((b + h * 0.8) * 10) / 10),
        precipitation_probability: times.map((_, h) => (h * 4) % 101),
        wind_speed_10m: times.map((_, h) => 5 + h) } };
    });
  }
  if (!(u.searchParams.get("hourly") || "").includes("temperature_2m")) {
    const items = lats.map((lat, i) => ({ current: { temperature_2m: tempAt(lat, lons[i]) } }));
    return items.length === 1 ? items[0] : items;
  }
  const base = tempAt(lats[0], lons[0]), pad = (n) => String(n).padStart(2, "0");
  const hT = [], hTemp = [], hRain = [];
  for (let d = 0; d < 10; d++) for (let h = 0; h < 24; h++) {
    if (mockMode === "missingHour" && d === 0 && h === 18) continue; // 缺 18:00
    hT.push("2026-12-" + (22 + d) + "T" + pad(h) + ":00");
    hTemp.push(Math.round((base + Math.sin((h - 9) / 24 * Math.PI * 2) * 4) * 10) / 10);
    hRain.push(20 + ((h * 7) % 50));
  }
  const dT = [], dC = [], dMax = [], dMin = [], sr = [], ss = [], uv = [], rain = [];
  for (let d = 0; d < 10; d++) {
    dT.push("2026-12-" + (22 + d)); dC.push(0);
    dMax.push(Math.round(base + 5)); dMin.push(Math.round(base - 4));
    sr.push("2026-12-" + (22 + d) + "T07:05"); ss.push("2026-12-" + (22 + d) + "T16:12");
    uv.push(2.1); rain.push(30);
  }
  return { timezone: "Asia/Shanghai",
    current: { time: "2026-12-22T16:30", temperature_2m: base, relative_humidity_2m: 54,
      apparent_temperature: base - 3, is_day: 1, weather_code: 0,
      wind_speed_10m: 11.2, wind_direction_10m: 315 },
    hourly: { time: hT, temperature_2m: hTemp, precipitation_probability: hRain },
    daily: { time: dT, weather_code: dC, temperature_2m_max: dMax,
      temperature_2m_min: dMin, sunrise: sr, sunset: ss, uv_index_max: uv,
      precipitation_probability_max: rain } };
}
async function newPage(ctx) {
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log("PAGEERROR", e.message));
  await page.setRequestInterception(true);
  page.on("request", async (req) => {
    if (!req.url().includes("open-meteo.com")) { req.continue().catch(() => {}); return; }
    try {
      const u = new URL(req.url());
      if (mockMode === "layer429" &&
          (u.searchParams.get("hourly") || "").includes("wind_speed_10m") &&
          layerRequests === 0) {
        layerRequests++;
        await req.respond({ status: 429, headers: { "Access-Control-Allow-Origin": "*" }, body: "{}" });
        return;
      }
      if (mockMode === "layerfail" &&
          (u.searchParams.get("hourly") || "").includes("wind_speed_10m")) {
        layerRequests++;
        await req.respond({ status: 500, headers: { "Access-Control-Allow-Origin": "*" }, body: "{}" });
        return;
      }
      if (mockMode === "aqfail" && u.hostname.startsWith("air-quality")) {
        await req.respond({ status: 500, headers: { "Access-Control-Allow-Origin": "*" }, body: "{}" });
        return;
      }
      const body = mock(req.url());
      const hourly = (u.searchParams.get("hourly") || "").includes("temperature_2m");
      if (mockMode === "race" && hourly &&
          Math.abs(Number(u.searchParams.get("latitude")) - NJ.lat) < 0.01) {
        nanjingDetailCount++;
        if (nanjingDetailCount === 1) { body.current.temperature_2m = 10; await sleep(900); }
        else body.current.temperature_2m = 25;
      }
      await req.respond({ status: 200, contentType: "application/json",
        headers: { "Access-Control-Allow-Origin": "*" },
        body: JSON.stringify(body) });
    } catch { req.abort().catch(() => {}); }
  });
  return page;
}

const ctx = await browser.createBrowserContext();
const page = await newPage(ctx);
await page.setViewport({ width: 1280, height: 900 });
await page.goto(BASE, { waitUntil: "networkidle2", timeout: 30000 });
await sleep(800);
check("首屏详情加载", await page.$eval("#detail", (e) => e.textContent.includes("长春")));
check("对比区存在", await page.$eval("#comparePanel", (e) => e.textContent.includes("多城市对比")));

// 加入对比：当前城市 + 收藏栏路径各一，凑 2 城看表格与曲线
await page.click("#compareBtn"); await sleep(600);
await page.evaluate(() => {
  const chip = [...document.querySelectorAll(".city-main")]
    .find((b) => b.textContent.includes("南京"));
  if (chip) chip.click();
});
await sleep(800);
await page.click("#compareBtn"); await sleep(800);
const cmpText = await page.$eval("#comparePanel", (e) => e.textContent);
check("对比 2 城表格含降水/湿度/风速/AQI",
  ["降水概率", "湿度", "风速", "AQI", "长春", "南京"].every((s) => cmpText.includes(s)));
check("对比曲线 canvas 存在", !!(await page.$("#compareChart")));

// 上限 5 城：再加 4 个（第 6 个应被拒绝并提示）
for (const name of ["北京", "上海", "广州", "深圳"]) {
  await page.evaluate((n) => {
    const chip = [...document.querySelectorAll(".city-main")]
      .find((b) => b.textContent.includes(n));
    if (chip) chip.click();
  }, name);
  await sleep(500);
  const btn = await page.$("#compareBtn");
  if (btn) await btn.click();
  await sleep(500);
}
const chipCount = await page.$$eval(".compare-chip", (e) => e.length);
check("对比上限 5 城", chipCount === 5, String(chipCount));
check("超限有中文提示", await page.$eval("#statusBanner",
  (e) => !e.hidden && e.textContent.includes("最多 5 个")));

// PWA：manifest 可达、SW 注册成功
const manifestOk = await page.evaluate(async () => {
  const r = await fetch("manifest.webmanifest"); const m = await r.json();
  return m.name === "全球天气动态" && m.icons.length >= 2;
});
check("manifest 正常", manifestOk);
await sleep(1500);
check("service worker 已注册", await page.evaluate(async () => {
  const reg = await navigator.serviceWorker.getRegistration();
  return !!(reg && (reg.active || reg.installing || reg.waiting));
}));

// 定位成功（mock 到南京附近）
await ctx.overridePermissions(BASE, ["geolocation"]);
await page.setGeolocation({ latitude: 32.05, longitude: 118.78 });
await page.click("#locateBtn"); await sleep(1000);
check("定位成功打开南京", await page.$eval("#detail",
  (e) => e.querySelector("h2").textContent.includes("南京")));

// 手机宽度无横向溢出
await page.setViewport({ width: 375, height: 812 });
await sleep(600);
const overflow = await page.evaluate(() =>
  document.documentElement.scrollWidth - document.documentElement.clientWidth);
check("375px 无横向溢出", overflow <= 0, String(overflow));

// 定位拒绝（新上下文无权限）
const ctx2 = await browser.createBrowserContext();
const page2 = await newPage(ctx2);
await page2.goto(BASE, { waitUntil: "networkidle2", timeout: 30000 });
await sleep(600);
await page2.click("#locateBtn"); await sleep(1500);
check("定位拒绝有友好提示且详情可用", await page2.evaluate(() =>
  !document.getElementById("statusBanner").hidden &&
  document.getElementById("detail").textContent.includes("°")));

// ---- v0.6.1 回归（第二轮审查五项） ----
// 1) SW 只清理本项目旧缓存，不删其他应用缓存
{
  const c = await browser.createBrowserContext();
  const pg = await newPage(c);
  await pg.goto(BASE + "manifest.webmanifest", { waitUntil: "load" });
  await pg.evaluate(async () => {
    await caches.open("unrelated-test-cache");
    await caches.open("gwd-v0.5.0");
  });
  await pg.goto(BASE, { waitUntil: "networkidle2", timeout: 30000 });
  await sleep(2000);
  const keys = await pg.evaluate(async () => caches.keys());
  check("SW 保留其他应用缓存", keys.includes("unrelated-test-cache"), keys.join(","));
  check("SW 清理本项目旧缓存", !keys.includes("gwd-v0.5.0") && keys.includes("gwd-v0.7.1"), keys.join(","));
  await c.close();
}
// 2) 同城同时是选中+对比城市刷新：共享一次请求，详情与对比一致
{
  const c = await browser.createBrowserContext();
  const pg = await newPage(c);
  await pg.evaluateOnNewDocument((nj, cc) => {
    localStorage.setItem("gwd:lastCity:v1", JSON.stringify(nj));
    localStorage.setItem("gwd:compare:v1", JSON.stringify([nj, cc]));
  }, NJ, CC);
  await pg.goto(BASE, { waitUntil: "networkidle2", timeout: 30000 });
  await sleep(1000);
  mockMode = "race"; nanjingDetailCount = 0;
  await pg.click("#refreshBtn");
  await sleep(2500);
  const detail = await pg.$eval("#detail", (e) => e.textContent);
  const cmp = await pg.$eval("#comparePanel", (e) => e.textContent);
  check("刷新同城只发一次预报请求", nanjingDetailCount === 1, String(nanjingDetailCount));
  // 共享同一请求结果：详情与对比同为该请求的 10°，不再一处 25° 一处 10°
  check("详情与对比温度一致", detail.includes("10°") && cmp.includes("10°") && !cmp.includes("25°"));
  mockMode = "normal";
  await c.close();
}
// 3) AQI 接口失败回退旧值时标注数据时间与过期
{
  const c = await browser.createBrowserContext();
  const pg = await newPage(c);
  await pg.evaluateOnNewDocument((nj) => {
    const fc = { timezone: "Asia/Shanghai",
      current: { time: "2026-12-21T16:30", temperature_2m: 5, relative_humidity_2m: 50, apparent_temperature: 3, is_day: 1, weather_code: 0, wind_speed_10m: 10, wind_direction_10m: 315 },
      hourly: { time: ["2026-12-21T16:00"], temperature_2m: [5], precipitation_probability: [10] },
      daily: { time: ["2026-12-21"], weather_code: [0], temperature_2m_max: [9], temperature_2m_min: [1], sunrise: ["2026-12-21T07:05"], sunset: ["2026-12-21T16:12"], uv_index_max: [2], precipitation_probability_max: [10] } };
    const cache = {};
    cache[nj.name + "|" + nj.lat.toFixed(3) + "," + nj.lon.toFixed(3)] = {
      savedAt: Date.now() - 24 * 3600 * 1000, fc,
      aq: { current: { us_aqi: 79, pm2_5: 40 } },
      aqSavedAt: Date.now() - 24 * 3600 * 1000 };
    localStorage.setItem("gwd:detailCache:v1", JSON.stringify(cache));
    localStorage.setItem("gwd:lastCity:v1", JSON.stringify(nj));
    localStorage.setItem("gwd:compare:v1", JSON.stringify([nj,
      { name: "长春", en: "", lat: 43.8844, lon: 125.318, region: "china", admin: "吉林" }]));
  }, NJ);
  mockMode = "aqfail";
  await pg.goto(BASE, { waitUntil: "networkidle2", timeout: 30000 });
  await sleep(1500);
  const detail = await pg.$eval("#detail", (e) => e.textContent);
  const cmp = await pg.$eval("#comparePanel", (e) => e.textContent);
  check("详情旧 AQI 标注过期与数据时间",
    detail.includes("79") && detail.includes("可能已过期") && detail.includes("AQI 数据于"));
  check("对比表旧 AQI 标注过期", cmp.includes("可能已过期"));
  mockMode = "normal";
  await c.close();
}
// 4) 缺失一小时数据时曲线槽位留空断线，不取第 25 点补位
{
  mockMode = "missingHour";
  const c = await browser.createBrowserContext();
  const pg = await newPage(c);
  await pg.evaluateOnNewDocument(() => {
    window.__pts = [];
    const om = CanvasRenderingContext2D.prototype.moveTo;
    const ol = CanvasRenderingContext2D.prototype.lineTo;
    CanvasRenderingContext2D.prototype.moveTo = function (x, y) {
      if (this.canvas.id === "hourlyChart") window.__pts.push(x); return om.call(this, x, y);
    };
    CanvasRenderingContext2D.prototype.lineTo = function (x, y) {
      if (this.canvas.id === "hourlyChart") window.__pts.push(x); return ol.call(this, x, y);
    };
  });
  await pg.goto(BASE, { waitUntil: "networkidle2", timeout: 30000 });
  await sleep(1000);
  const gap = await pg.evaluate(() => {
    const w = document.getElementById("hourlyChart").clientWidth;
    const slotX = (i) => 46 + (w - 58) * i / 23;
    const has = (i) => window.__pts.some((x) => Math.abs(x - slotX(i)) < 1.5);
    return { slot1: has(1), slot2: has(2), slot3: has(3) };
  });
  check("缺失小时槽位无数据点且两侧正常", gap.slot1 && !gap.slot2 && gap.slot3,
    JSON.stringify(gap));
  mockMode = "normal";
  await c.close();
}
// 5) 定位临时位置近似坐标不写入任何本地缓存（含收藏/对比）
{
  const c = await browser.createBrowserContext();
  await c.overridePermissions(BASE, ["geolocation"]);
  const pg = await newPage(c);
  await pg.setGeolocation({ latitude: 15.1234, longitude: 125.3456 });
  await pg.goto(BASE, { waitUntil: "networkidle2", timeout: 30000 });
  await sleep(800);
  await pg.click("#locateBtn");
  await sleep(1500);
  check("远距离定位打开当前位置", await pg.$eval("#detail",
    (e) => e.textContent.includes("当前位置")));
  await pg.click("#compareBtn"); await sleep(600);
  await pg.click("#favBtn"); await sleep(600);
  const leaked = await pg.evaluate(() => {
    const hits = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i), v = localStorage.getItem(k) || "";
      if (v.includes("15.12") || v.includes("125.35")) hits.push(k);
    }
    return hits;
  });
  check("近似坐标未写入 localStorage", leaked.length === 0, leaked.join(","));
  await c.close();
}

// ---- v0.7 气象图层 + 时间轴 ----
{
  const c = await browser.createBrowserContext();
  const pg = await newPage(c);
  await pg.setViewport({ width: 1280, height: 900 });
  layerRequests = 0; layerChunkSizes.length = 0;
  await pg.goto(BASE, { waitUntil: "networkidle2", timeout: 30000 });
  await sleep(800);
  check("图层默认关闭且零图层请求", layerRequests === 0 &&
    await pg.$eval("#layerTimeline", (e) => e.hidden));
  // 按省筛选暂停自转，像素对比才稳定
  await pg.select("#adminFilter", "吉林");
  await sleep(1200);
  // 球盘区域网格采样（单点可能恰落在颜色相近处，区域均差才可靠）
  const centerPixel = () => pg.evaluate(() => {
    const cv = document.getElementById("globe");
    const ctx2 = cv.getContext("2d");
    const pts = [];
    for (let fy = 0.25; fy <= 0.75; fy += 0.05)
      for (let fx = 0.25; fx <= 0.75; fx += 0.05) {
        const d = ctx2.getImageData(Math.floor(cv.width * fx),
          Math.floor(cv.height * fy), 1, 1).data;
        pts.push(d[0], d[1], d[2]);
      }
    return pts;
  });
  const meanDiff = (a, b) =>
    a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length;
  const detailBefore = await pg.$eval("#detail .big-temp", (e) => e.textContent);
  const pxOff = await centerPixel();
  await pg.click('[data-layer="temperature"]');
  await sleep(1500);
  check("开启温度图层批量请求 2 批", layerRequests === 2, String(layerRequests));
  check("图层分片 100/66（约166代表站）",
    layerChunkSizes.join(",") === "100,66", layerChunkSizes.join(","));
  check("时间轴显示且标注北京时间现在", await pg.evaluate(() =>
    !document.getElementById("layerTimeline").hidden &&
    document.getElementById("layerHourLabel").textContent.includes("北京时间") &&
    document.getElementById("layerHourLabel").textContent.includes("现在")));
  check("温度图例带单位", await pg.evaluate(() =>
    document.getElementById("legendTitle").textContent === "温度" &&
    document.getElementById("legendLeft").textContent === "-25°C" &&
    document.getElementById("legendRight").textContent === "42°C"));
  check("图层说明诚实标注站点插值", await pg.$eval("#layerNote",
    (e) => e.textContent.includes("站点插值") && e.textContent.includes("非卫星云图")));
  const pxOn = await centerPixel();
  check("开启图层后球面像素变化", meanDiff(pxOn, pxOff) > 2, meanDiff(pxOn, pxOff).toFixed(2));
  // 拖动滑杆到 +24 小时：图层/标记随时刻变，详情不变，零新请求
  await pg.evaluate(() => {
    const sl = document.getElementById("layerSlider");
    sl.value = "24"; sl.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await sleep(600);
  const px24 = await centerPixel();
  check("滑杆 +24 小时球面像素再变", meanDiff(px24, pxOn) > 2, meanDiff(px24, pxOn).toFixed(2));
  check("时刻标签 +24 小时", await pg.$eval("#layerHourLabel",
    (e) => e.textContent.includes("+24 小时")));
  check("时间轴不改详情数据", await pg.$eval("#detail .big-temp",
    (e) => e.textContent) === detailBefore);
  check("拖动时间轴零新请求", layerRequests === 2, String(layerRequests));
  // 现在复位 + 播放/暂停
  await pg.click("#layerNowBtn"); await sleep(300);
  check("现在一键复位", await pg.evaluate(() =>
    document.getElementById("layerSlider").value === "0" &&
    document.getElementById("layerHourLabel").textContent.includes("现在")));
  await pg.click("#layerPlayBtn"); await sleep(2100);
  const playedTo = await pg.$eval("#layerSlider", (e) => Number(e.value));
  check("播放自动推进时刻", playedTo >= 1, String(playedTo));
  await pg.click("#layerPlayBtn"); await sleep(200);
  check("暂停按钮文案恢复", await pg.$eval("#layerPlayBtn",
    (e) => e.textContent.includes("播放")));
  // 切换降水/风速图层：零新请求，图例单位切换
  await pg.click('[data-layer="precipitation"]'); await sleep(500);
  check("降水图层图例与零新请求", layerRequests === 2 &&
    await pg.evaluate(() =>
      document.getElementById("legendTitle").textContent === "降水概率" &&
      document.getElementById("legendRight").textContent === "100%"));
  await pg.click('[data-layer="wind"]'); await sleep(500);
  check("风速图层图例带 km/h", await pg.evaluate(() =>
    document.getElementById("legendTitle").textContent === "风速" &&
    document.getElementById("legendRight").textContent === "80 km/h"));
  // 深浅主题下图层可读（切换不报错、图例仍在）
  const theme0 = await pg.evaluate(() =>
    document.documentElement.getAttribute("data-theme"));
  await pg.click("#themeBtn"); await sleep(500);
  await pg.click("#themeBtn"); await sleep(500);
  const theme1 = await pg.evaluate(() =>
    document.documentElement.getAttribute("data-theme"));
  check("主题轮换后图层仍开启", theme0 !== theme1 &&
    await pg.$eval('[data-layer="wind"]', (e) => e.classList.contains("active")),
    theme0 + "->" + theme1);
  // 关闭图层：时间轴隐藏，图例恢复冷/热
  await pg.click('[data-layer="off"]'); await sleep(400);
  check("关闭图层恢复默认图例", await pg.evaluate(() =>
    document.getElementById("layerTimeline").hidden &&
    document.getElementById("legendLeft").textContent === "冷"));
  // 60 分钟缓存：重载后开启图层零新请求（localStorage 缓存命中）
  await pg.reload({ waitUntil: "networkidle2", timeout: 30000 });
  await sleep(800);
  await pg.click('[data-layer="temperature"]'); await sleep(800);
  check("重载后图层走 60 分钟缓存零请求", layerRequests === 2,
    String(layerRequests));
  check("缓存命中后时间轴可用", await pg.evaluate(() =>
    !document.getElementById("layerTimeline").hidden &&
    document.getElementById("layerNote").textContent.includes("站点插值")));
  // 手机 375px：图层开启无横向溢出
  await pg.setViewport({ width: 375, height: 812 });
  await sleep(700);
  const ov = await pg.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check("375px 图层开启无横向溢出", ov <= 0, String(ov));
  // 性能：图层开启自转时帧率（软件渲染环境宽松阈值，只防数量级卡顿）
  await pg.setViewport({ width: 1280, height: 900 });
  await pg.select("#adminFilter", "全部");
  await sleep(4500); // 等空闲自转开始
  const frames = await pg.evaluate(() => new Promise((resolve) => {
    let n = 0; const t0 = performance.now();
    function step() {
      n++;
      if (performance.now() - t0 < 2000) requestAnimationFrame(step);
      else resolve(n);
    }
    requestAnimationFrame(step);
  }));
  check("图层开启自转帧率可接受(2秒帧数)", frames >= 24, String(frames));
  await c.close();
}
// 图层加载失败：只关图层，详情照常
{
  mockMode = "layerfail"; layerRequests = 0;
  const c = await browser.createBrowserContext();
  const pg = await newPage(c);
  await pg.goto(BASE, { waitUntil: "networkidle2", timeout: 30000 });
  await sleep(800);
  await pg.click('[data-layer="temperature"]');
  await sleep(1500);
  check("图层失败自动关闭并提示", await pg.evaluate(() =>
    document.querySelector('[data-layer="off"]').classList.contains("active") &&
    document.getElementById("layerTimeline").hidden &&
    document.getElementById("layerNote").textContent.includes("加载失败")));
  check("图层失败不影响详情", await pg.$eval("#detail",
    (e) => e.textContent.includes("°")));
  mockMode = "normal";
  await c.close();
}


// 429 限流退避：首批 429 后自动重试成功，图层正常开启
{
  mockMode = "layer429"; layerRequests = 0; layerChunkSizes.length = 0;
  const c = await browser.createBrowserContext();
  const pg = await newPage(c);
  await pg.goto(BASE, { waitUntil: "networkidle2", timeout: 30000 });
  await sleep(800);
  await pg.click('[data-layer="temperature"]');
  await sleep(4500); // 1.5s 退避 + 两批串行
  check("429 退避重试后图层开启", await pg.evaluate(() =>
    !document.getElementById("layerTimeline").hidden &&
    document.querySelector('[data-layer="temperature"]').classList.contains("active")),
    "requests=" + layerRequests);
  check("429 只多发一次请求", layerRequests === 3, String(layerRequests));
  mockMode = "normal";
  await c.close();
}
// 过期缓存兜底：有 2 小时前图层缓存且刷新失败，继续显示旧图层并标注过期
{
  const c = await browser.createBrowserContext();
  const pg = await newPage(c);
  await pg.goto(BASE, { waitUntil: "networkidle2", timeout: 30000 });
  await sleep(800);
  await pg.evaluate(() => {
    const wall = new Date(Date.now() + 8 * 3600e3 - 2 * 3600e3);
    const base = Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(),
      wall.getUTCDate(), wall.getUTCHours());
    const arr = (v) => Array.from({ length: 25 }, (_, h) => v + h * 0.5);
    localStorage.setItem("gwd:layerCache:v2", JSON.stringify({
      baseHourMs: base, fetchedAt: Date.now() - 2 * 3600e3,
      stations: [[43.8844, 125.318, arr(-6), arr(10), arr(8)],
                 [32.0436, 118.7622, arr(5), arr(20), arr(9)]] }));
  });
  mockMode = "layerfail"; layerRequests = 0;
  await pg.reload({ waitUntil: "networkidle2", timeout: 30000 });
  await sleep(800);
  await pg.click('[data-layer="temperature"]');
  await sleep(2000);
  check("过期缓存兜底不关图层并标注可能已过期", await pg.evaluate(() =>
    !document.getElementById("layerTimeline").hidden &&
    document.querySelector('[data-layer="temperature"]').classList.contains("active") &&
    document.getElementById("layerNote").textContent.includes("可能已过期")));
  mockMode = "normal";
  await c.close();
}

await browser.close();
server.close();
console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
