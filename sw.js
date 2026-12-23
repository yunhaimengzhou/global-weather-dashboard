// 全球天气动态 service worker（PWA 离线外壳）
// 策略：
// - 应用外壳（HTML/CSS/JS/图标）版本化缓存，离线可打开页面；
// - 导航请求 network-first：在线永远拿最新 index.html，离线才用缓存，
//   避免旧版本卡死；静态资源 stale-while-revalidate：先用缓存秒开、
//   后台更新，下次打开即新版；
// - 天气 API 数据不进 SW 缓存（数据新鲜度由页面 localStorage 缓存与
//   缓存时间提示负责），离线时页面显示本地缓存并注明时间。
// 发版时改 CACHE_VERSION，activate 会清理旧版本缓存。
"use strict";

var CACHE_VERSION = "gwd-v0.7.0";
var SHELL = [
  "./",
  "index.html",
  "css/style.css",
  "js/land.js",
  "js/china-cities.js",
  "js/cities.js",
  "js/data.js",
  "js/globe.js",
  "js/ui.js",
  "js/app.js",
  "manifest.webmanifest",
  "assets/icon-192.png",
  "assets/icon-512.png"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then(function (cache) { return cache.addAll(SHELL); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      // 只清理本项目旧版缓存（gwd- 前缀）：同一域名下可能还有其他项目，
      // 不能把别人的缓存一起删掉
      return Promise.all(keys.map(function (key) {
        return key.indexOf("gwd-") === 0 && key !== CACHE_VERSION ?
          caches.delete(key) : null;
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("fetch", function (event) {
  var req = event.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);
  // 跨域（Open-Meteo 等 API）直通网络，不缓存
  if (url.origin !== self.location.origin) return;

  if (req.mode === "navigate") {
    // network-first：在线拿最新页面并更新缓存，离线回退缓存外壳
    event.respondWith(
      fetch(req).then(function (res) {
        var copy = res.clone();
        caches.open(CACHE_VERSION).then(function (cache) {
          cache.put("index.html", copy);
        });
        return res;
      }).catch(function () {
        return caches.match("index.html").then(function (cached) {
          return cached || caches.match("./");
        });
      })
    );
    return;
  }

  // 静态资源 stale-while-revalidate
  event.respondWith(
    caches.match(req).then(function (cached) {
      var network = fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE_VERSION).then(function (cache) {
            cache.put(req, copy);
          });
        }
        return res;
      }).catch(function () { return cached; });
      return cached || network;
    })
  );
});
