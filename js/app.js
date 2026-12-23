// 全球天气动态 - 入口组装（原生 ES 模块，零构建、零运行时依赖）
// 数据来自 Open-Meteo 免费免密钥 API。模块拆分（v0.7）：
//   js/data.js          数据层：状态/缓存/竞态守卫/请求（含图层批量）
//   js/globe.js         地球仪渲染、标记标签、气象热力图层、交互
//   js/ui.js            详情/列表/收藏/对比/搜索/定位/图层与时间轴控件
//   js/cities.js        全球主要城市目录
//   js/china-cities.js  中国地级行政区目录
//   js/land.js          全球陆地轮廓（Natural Earth，公共领域）
// 注意：ES 模块在 file:// 下受 CORS 限制，本地预览请用静态服务器
// （如 python3 -m http.server），GitHub Pages 直接部署不受影响。
import { CITIES, state, hooks, lsGet, validCity, slimCity,
  LS_LAST_CITY, loadMarkerTemps } from "./data.js";
import { tick } from "./globe.js";
import { renderAdminFilter, renderCityList, renderFavorites,
  renderDetail, drawHourlyChart, loadCompare, renderCompare,
  drawCompareChart, loadCityDetail, selectCity, showStatus,
  updateOfflineBanner, initLayerControls,
  refreshLayerIfNeeded } from "./ui.js";

// 组装回调：数据层/地球仪经 hooks 调用界面层，避免循环依赖
hooks.renderCityList = renderCityList;
hooks.renderFavorites = renderFavorites;
hooks.renderCompare = renderCompare;
hooks.selectCity = selectCity;
hooks.showStatus = showStatus;
hooks.onThemeRedraw = function () {
  if (state.lastDetailRender) {
    renderDetail(state.lastDetailRender.city, state.lastDetailRender.fc,
      state.lastDetailRender.aq, state.lastDetailRender.notice,
      state.lastDetailRender.showRetry, state.lastDetailRender.aqMeta);
  }
  renderCompare(); // 对比曲线/色点随主题配色重画
};
hooks.refreshAll = function () { refreshAll(false); };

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
function refreshAll(manual) {
  if (state.refreshing) return; // 防重复点击并发刷新
  state.refreshing = true;
  state.lastRefreshAt = Date.now();
  refreshBtn.disabled = true;
  refreshBtn.textContent = "刷新中…";
  // 不清空旧温度：先显示缓存/旧数据，后台刷新成功后覆盖，避免标记闪烁变灰
  var cycleId = ++refreshCycle;
  var jobs = [loadMarkerTemps(true), loadCompare(true, cycleId),
    refreshLayerIfNeeded(manual === true)];
  if (state.selected) jobs.push(loadCityDetail(state.selected, true, cycleId));
  Promise.all(jobs).then(done, done);
  function done() {
    state.refreshing = false;
    refreshBtn.disabled = false;
    refreshBtn.textContent = "⟳ 刷新";
  }
}
refreshBtn.addEventListener("click", function () { refreshAll(true); });
// 窗口尺寸变化（拖宽浏览器 / 手机横竖屏）：地球仪重绘，
// 24 小时曲线按新宽度防抖重绘，不被 CSS 拉扯发糊
var resizeTimer = null;
window.addEventListener("resize", function () {
  state.needsDraw = true;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(function () {
    if (state.lastDetailRender && state.lastDetailRender.fc) {
      drawHourlyChart(state.lastDetailRender.fc.hourly || {},
        state.lastDetailRender.fc.current && state.lastDetailRender.fc.current.time);
    }
    drawCompareChart(); // 对比曲线同样按新宽度重绘
  }, 150);
});
setInterval(function () {
  if (!document.hidden) refreshAll(false); // 后台标签页不空转请求
}, 60 * 60 * 1000); // 每小时自动刷新
document.addEventListener("visibilitychange", function () {
  // 回到前台时若距上次刷新已超过 1 小时，补刷一次
  if (!document.hidden && Date.now() - state.lastRefreshAt > 60 * 60 * 1000) {
    refreshAll(false);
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
initLayerControls();
renderAdminFilter();
renderCityList();      // 先用本地缓存温度渲染
renderFavorites();
loadMarkerTemps(false); // 走 30 分钟缓存新鲜度：缓存新鲜时启动零请求，不撞限流
selectCity(initialCity, true);
loadCompare(false); // 对比数据走同一缓存策略：新鲜零请求，过期限并发刷新
updateOfflineBanner();
requestAnimationFrame(tick);
