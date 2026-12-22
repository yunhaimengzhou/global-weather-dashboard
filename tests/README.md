# 回归测试

零依赖检查（语法、城市数据、关键修复守卫、PWA 结构、安全自查）：

```bash
node tests/run.mjs
```

真浏览器行为测试（可选，对比增删与上限、定位成功/拒绝、PWA 注册、手机宽度溢出；自带静态服务器与 Open-Meteo mock，不消耗真实 API 配额）：

```bash
npm i puppeteer-core
CHROME_PATH=/path/to/chrome node tests/browser.mjs
```

若 `puppeteer-core` 不在默认解析路径，可用 `PUPPETEER_CORE_PATH=/path/to/puppeteer-core` 指定。未安装时脚本会明确 SKIP 并以非零码退出，不会假装通过。
