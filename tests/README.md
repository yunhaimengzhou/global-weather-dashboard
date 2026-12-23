# 回归测试

零依赖检查（ES 模块语法、城市数据、关键修复守卫、PWA 结构、v0.7 模块/图层/时间轴守卫、安全自查）：

```bash
node tests/run.mjs
```

真浏览器行为测试（可选，对比增删与上限、定位成功/拒绝、PWA 注册、手机宽度溢出，v0.6.1 五项回归：SW 不误删其他应用缓存、刷新同城共享请求、AQI 过期标注、缺失小时曲线断线、定位坐标不落盘，以及 v0.7 图层/时间轴：批量请求批数与分片、切换/拖动零请求、30 分钟缓存、播放/复位、图例单位、深浅主题、375px 无溢出、图层失败降级；自带静态服务器与 Open-Meteo mock，不消耗真实 API 配额）：

```bash
npm i puppeteer-core
CHROME_PATH=/path/to/chrome node tests/browser.mjs
```

若 `puppeteer-core` 不在默认解析路径，可用 `PUPPETEER_CORE_PATH=/path/to/puppeteer-core` 指定。未安装时脚本会明确 SKIP 并以非零码退出，不会假装通过。
