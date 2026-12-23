// 零依赖回归测试：node tests/run.mjs
// 覆盖：JS 语法、城市数据完整性、关键修复守卫（null 数值、经度归一、
// 竞态版本、超时正文、搜索标记合并）、v0.6 对比/定位/PWA 结构、安全自查。
// 真浏览器行为测试见 tests/browser.mjs（可选，需 puppeteer-core + Chrome）。
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
let pass = 0, fail = 0;
function check(name, cond, extra = "") {
  if (cond) { pass++; console.log("PASS", name, extra); }
  else { fail++; console.log("FAIL", name, extra); }
}

// 1) 全部 JS 语法
for (const f of ["js/app.js", "js/cities.js", "js/china-cities.js", "js/land.js", "sw.js"]) {
  try { new vm.Script(read(f), { filename: f }); check("语法 " + f, true); }
  catch (e) { check("语法 " + f, false, e.message); }
}

// 2) 城市数据：数量、坐标范围、重名
const sandbox = { window: {} };
vm.createContext(sandbox);
vm.runInContext(read("js/china-cities.js"), sandbox);
vm.runInContext(read("js/cities.js"), sandbox);
const china = sandbox.window.CHINA_CITIES || [];
const world = sandbox.window.WORLD_CITIES || [];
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
const app = read("js/app.js");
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
  sw.includes('CACHE_VERSION = "gwd-v0.6.1"'));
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

// 5) 安全自查：无密钥/邮箱/IP
const secretRe = /(api[_-]?key|secret|password|token\s*[:=]\s*["'][^"']+|[\w.+-]+@[\w-]+\.[\w.]+|\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b)/i;
for (const f of ["index.html", "js/app.js", "sw.js", "manifest.webmanifest",
                 "css/style.css", "README.md", "CHANGELOG.md"]) {
  const hits = read(f).split("\n").filter((l) => secretRe.test(l) &&
    !l.includes("animToken") && !l.includes("127.0.0.1") && !l.includes("localhost"));
  check("安全自查 " + f, hits.length === 0, hits[0] || "");
}

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
