// 零依赖回归测试：node tests/run.mjs
// 覆盖：JS 语法（ES 模块）、城市数据完整性、关键修复守卫（null 数值、经度归一、
// 竞态版本、超时正文、搜索标记合并）、v0.6 对比/定位/PWA 结构、
// v0.7 模块拆分/气象图层/时间轴守卫、安全自查。
// 真浏览器行为测试见 tests/browser.mjs（可选，需 puppeteer-core + Chrome）。
import { readFileSync, existsSync, writeFileSync, mkdtempSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
let pass = 0, fail = 0;
function check(name, cond, extra = "") {
  if (cond) { pass++; console.log("PASS", name, extra); }
  else { fail++; console.log("FAIL", name, extra); }
}

// 1) 全部 JS 语法（ES 模块复制为 .mjs 用 node --check，sw.js 为经典脚本）
const MODULES = ["js/app.js", "js/data.js", "js/globe.js", "js/ui.js",
  "js/cities.js", "js/china-cities.js", "js/land.js"];
const tmpCheck = join(mkdtempSync(join(tmpdir(), "gwd-check-")), "check.mjs");
for (const f of MODULES) {
  try {
    writeFileSync(tmpCheck, read(f));
    execFileSync(process.execPath, ["--check", tmpCheck], { stdio: "pipe" });
    check("语法 " + f, true);
  } catch (e) { check("语法 " + f, false, String(e.stderr || e.message).slice(0, 200)); }
}
try { new vm.Script(read("sw.js"), { filename: "sw.js" }); check("语法 sw.js", true); }
catch (e) { check("语法 sw.js", false, e.message); }

// 2) 城市数据：数量、坐标范围、重名
const china = (await import(pathToFileURL(join(root, "js/china-cities.js")).href)).CHINA_CITIES || [];
const world = (await import(pathToFileURL(join(root, "js/cities.js")).href)).WORLD_CITIES || [];
const land = (await import(pathToFileURL(join(root, "js/land.js")).href)).LAND_RINGS || [];
check("陆地轮廓数据为数组且非空", Array.isArray(land) && land.length > 50, String(land.length));
check("中国地级行政区 375 个", china.length === 375, String(china.length));
check("全球城市 40 个", world.length === 40, String(world.length));
const all = china.concat(world);
check("坐标全部在合法范围", all.every((c) =>
  typeof c.lat === "number" && typeof c.lon === "number" &&
  c.lat >= -90 && c.lat <= 90 && c.lon >= -180 && c.lon <= 180));
const keys = new Set(all.map((c) => c.name + "|" + c.lat + "," + c.lon));
check("城市无重复键", keys.size === all.length, keys.size + "/" + all.length);
check("长春/四平/南京在目录中",
  ["长春", "四平", "南京"].every((n) => all.some((c) => c.name === n)));

// 3) 关键修复守卫（防回归：这些字符串消失说明修复被改没了）
// 守卫在全部模块拼接文本上查（拆分后修复逻辑分布在 data/globe/ui/app）
const app = MODULES.map((f) => read(f)).join("\n");
const dataJs = read("js/data.js"), globeJs = read("js/globe.js"),
  uiJs = read("js/ui.js"), appJs = read("js/app.js");
check("isNum 类型检查存在", /function isNum\(v\) \{ return typeof v === "number"/.test(app));
const bareIsFinite = app.split("\n").filter((l) =>
  /(^|[^.\w])isFinite\(/.test(l) && !l.trim().startsWith("//") &&
  !l.includes("function isNum")).length;
check("裸 isFinite 只剩 isNum 内部一处", bareIsFinite === 0, String(bareIsFinite));
check("经度归一化 normLon", app.includes("function normLon"));
check("竞态版本守卫 nextDataSeq", app.includes("function nextDataSeq") &&
  app.includes("tempsVer") && app.includes("detailCacheVer"));
check("超时覆盖正文解析", app.includes("计时器覆盖到正文解析完成"));
check("地球仪合并选中/收藏城市绘制", app.includes("canonicalCity") &&
  /favorites/.test(app) && app.includes("state.selected"));
check("主题三态轮换", app.includes("gwd:theme:v1") && app.includes("跟随系统"));
check("收藏与上次城市持久化", app.includes("gwd:favorites:v1") &&
  app.includes("gwd:lastCity:v1"));

// 4) v0.6 功能结构
check("对比上限 5 城", app.includes("COMPARE_MAX = 5"));
check("对比选择持久化", app.includes("gwd:compare:v1"));
check("对比限并发 2", app.includes("Promise.all([worker(), worker()])"));
check("数据层统一入口 fetchCityWeather", app.includes("function fetchCityWeather"));
check("定位只在点击后请求", (app.match(/getCurrentPosition/g) || []).length === 1 &&
  app.includes('locateBtn.addEventListener("click"'));
check("定位坐标取整且不持久化", app.includes("Math.round(lat * 100) / 100") &&
  app.includes("persist: false"));
check("SW 注册兼容子路径且 file 跳过", app.includes('register("sw.js")') &&
  app.includes("isSecureContext"));
const index = read("index.html");
check("页面含定位按钮/对比区/manifest",
  index.includes('id="locateBtn"') && index.includes('id="comparePanel"') &&
  index.includes('rel="manifest"'));
const sw = read("sw.js");
check("SW 版本化缓存+导航 network-first+API 不缓存",
  sw.includes("CACHE_VERSION") && sw.includes('req.mode === "navigate"') &&
  sw.includes("url.origin !== self.location.origin"));
const manifest = JSON.parse(read("manifest.webmanifest"));
check("manifest 中文名与 standalone",
  manifest.name === "全球天气动态" && manifest.display === "standalone" &&
  manifest.lang === "zh-CN");
for (const icon of manifest.icons) {
  const p = join(root, icon.src);
  const okFile = existsSync(p);
  let dims = "";
  if (okFile) {
    const buf = readFileSync(p);
    const isPng = buf.slice(1, 4).toString() === "PNG";
    dims = buf.readUInt32BE(16) + "x" + buf.readUInt32BE(20);
    check("图标 " + icon.src + " 为 PNG " + icon.sizes,
      isPng && dims === icon.sizes, dims);
  } else check("图标 " + icon.src + " 存在", false);
}

// 4b) v0.6.1 修复守卫（第二轮审查五项）
check("SW 只清理本项目旧缓存", sw.includes('key.indexOf("gwd-") === 0') &&
  sw.includes('CACHE_VERSION = "gwd-v0.7.1"'));
check("同刷新周期同城共享请求", app.includes("cycleResults") &&
  app.includes("existing.force") && app.includes("refreshCycle"));
check("AQI 独立数据时间与过期标注", app.includes("aqSavedAt") &&
  app.includes("aqStaleNote") && app.includes("可能已过期"));
check("24 小时槽位对齐不补位", app.includes("function hourlySlots") &&
  app.includes("缺失小时：槽位留空"));
check("定位临时位置仅内存不落盘", app.includes("isEphemeral") &&
  app.includes("ephemeralTempKeys") && app.includes("ephemeral: true"));
check("页脚隐私说明写清定位缓存范围",
  index.includes("只保存在本次会话内存") && index.includes("刷新即消失"));


// 4c) v0.7 模块拆分 + 气象图层 + 时间轴守卫
check("入口为 ES 模块且无旧全局脚本", index.includes('type="module" src="js/app.js"') &&
  !index.includes("window.CHINA_CITIES") && !app.includes("window.CHINA_CITIES") &&
  !app.includes("window.LAND_RINGS"));
check("模块分工 data/globe/ui/app", dataJs.includes("fetchCityWeather") &&
  globeJs.includes("function drawGlobe") && uiJs.includes("function renderDetail") &&
  appJs.includes("hooks.renderCityList"));
check("SW 缓存清单含新模块", ["js/data.js", "js/globe.js", "js/ui.js"]
  .every((f) => sw.includes(f)));
check("图层按钮全中文四档", ["关闭", "温度", "降水", "风速"]
  .every((t) => index.includes(">" + t + "</button>")) &&
  index.includes('data-layer="temperature"'));
check("时间轴滑杆 0-24 与播放/现在", index.includes('id="layerSlider"') &&
  index.includes('max="24"') && index.includes('id="layerPlayBtn"') &&
  index.includes('id="layerNowBtn"') && uiJs.includes("layerPlayTimer"));
check("图层批量请求分片与字段裁剪", dataJs.includes("function fetchLayerData") &&
  dataJs.includes("i += 100") &&
  dataJs.includes("hourly=temperature_2m,precipitation_probability,wind_speed_10m") &&
  dataJs.includes("start_hour=") && dataJs.includes("end_hour="));
check("图层降采样代表站约166站共2批", dataJs.includes("function selectLayerStations") &&
  dataJs.includes("var CELL = 2.5") && dataJs.includes("LAYER_STATIONS = selectLayerStations()") &&
  dataJs.includes("i += LAYER_CHUNK"));
check("图层统一北京时间轴", dataJs.includes("timezone=Asia%2FShanghai") &&
  dataJs.includes("beijingHourBase") && index.includes("北京时间"));
check("图层 60 分钟缓存与过期兜底", dataJs.includes("LAYER_FRESH_MS = 60 * 60 * 1000") &&
  dataJs.includes("gwd:layerCache:v2") && dataJs.includes("layerDataFresh") &&
  dataJs.includes("LAYER_STALE_MAX_MS") && uiJs.includes("可能已过期"));
check("图层 429 退避重试", dataJs.includes("LAYER_RETRY_DELAYS = [1500, 4000]") &&
  dataJs.includes("isRateLimitError") && dataJs.includes("httpErr.status = r.status") &&
  uiJs.includes("接口限流，正在等待后自动重试"));
check("SW 缓存版本 v0.7.1", sw.includes("gwd-v0.7.1"));
check("图层失败只关图层降级", uiJs.includes("已关闭图层") &&
  uiJs.includes("其他功能不受影响"));
check("IDW 插值与稀疏降透明", globeJs.includes("function renderLayerGrid") &&
  globeJs.includes("sumWV / sumW") && globeJs.includes("无站点覆盖：保持透明"));
check("诚实标注站点插值非卫星云图", index.includes("非卫星云图") &&
  uiJs.includes("城市站点插值"));
check("图例带单位", uiJs.includes('"-25°C"') && uiJs.includes('"100%"') &&
  uiJs.includes('"80 km/h"') && index.includes('id="legendBar"'));
check("标记温度随时间轴", globeJs.includes("layerValueAt(city, \"temperature\""));
check("缺失小时不造假", dataJs.includes("缺失小时保留 null"));
check("README 写清 file 预览限制", read("README.md").includes("file://") &&
  read("README.md").includes("静态服务器"));

// 5) 安全自查：无密钥/邮箱/IP
const secretRe = /(api[_-]?key|secret|password|token\s*[:=]\s*["'][^"']+|[\w.+-]+@[\w-]+\.[\w.]+|\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b)/i;
for (const f of ["index.html", "js/app.js", "js/data.js", "js/globe.js",
                 "js/ui.js", "js/cities.js", "js/china-cities.js", "sw.js",
                 "manifest.webmanifest", "css/style.css", "README.md",
                 "CHANGELOG.md"]) {
  const hits = read(f).split("\n").filter((l) => secretRe.test(l) &&
    !l.includes("animToken") && !l.includes("127.0.0.1") && !l.includes("localhost"));
  check("安全自查 " + f, hits.length === 0, hits[0] || "");
}

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
