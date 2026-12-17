# 贡献指南

感谢你对「全球天气动态」的兴趣！这是一个零构建、零依赖的纯静态项目，参与门槛很低。

## 本地开发

```bash
git clone https://github.com/yunhaimengzhou/global-weather-dashboard.git
cd global-weather-dashboard
python3 -m http.server 8000
# 浏览器打开 http://localhost:8000
```

改完代码刷新页面即可看到效果，不需要安装任何依赖。

## 提交规范

- 一个 PR 只做一件事，标题说清改了什么，例如：`新增：收藏城市功能`、`修复：手机端曲线溢出`。
- 代码注释以中文为主，保持与现有代码一致的风格（原生 JS，无框架）。
- 不要引入需要构建工具或 API Key 的依赖；数据源优先使用免费免密钥的 Open-Meteo。
- 不要提交任何密钥、token、个人邮箱、服务器地址等敏感信息。

## 报告问题

提 Issue 时请包含：浏览器与设备、复现步骤、期望表现与实际表现，最好附截图。

## 行为准则

友善交流，就事论事。维护者有权关闭与项目无关或不友善的讨论。
