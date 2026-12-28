# 全球天气动态 · Global Weather Dashboard

一个纯静态、零构建、零依赖的全球天气面板：左侧是可拖动旋转的地球仪，城市标记按温度着色；右侧是城市天气详情。数据来自免费、免密钥的 [Open-Meteo](https://open-meteo.com/) API，打开页面即可使用，不需要注册、不需要 API Key。

A zero-build, zero-dependency static weather dashboard with a draggable globe and per-city weather details, powered by the free, key-less [Open-Meteo](https://open-meteo.com/) API.

## 功能 Features

- 🌍 可拖动旋转的地球仪（Canvas 正射投影，Natural Earth 大陆轮廓底图 + 经纬网 + 昼夜明暗渐变，滚轮 / 双指缩放）
- 📍 内置中国 375 个地级行政区（地级市 / 地区 / 自治州 / 盟，含直辖市、省直辖县级市县及港澳台主要城市，覆盖 34 个省级行政区）+ 40 个全球主要城市
- 🗂️ 城市列表按省份（国内）/ 国家（全球）筛选；温度按当前筛选分批加载，标记按温度着色，点击标记或列表查看详情
- 🔎 搜索任意城市（中英文均可，Open-Meteo 地理编码接口）
- 🌡️ 城市详情：当前温度、天气状况、体感温度、相对湿度、风速风向、紫外线、空气质量 AQI（US AQI + PM2.5）、日出日落
- 📈 未来 24 小时温度曲线
- 📅 未来 10 天预报（天气、降水概率、最低 / 最高温）
- ⭐ 收藏城市：详情页或城市列表点 ☆ 收藏，左侧「我的收藏」栏快速点选；记住上次查看的城市，下次打开直接显示（localStorage，只存本机浏览器）
- 💾 本地缓存：打开先显示缓存天气再后台刷新，断网 / 接口失败时显示缓存并注明缓存时间
- 🏷️ 标签疏密优化：按缩放级别分级显示城市名（选中 > 收藏 > 省会/大城市 > 普通地级市），标签自动避让、保持间距，放大看局部不挤成一团；缩放上限 5 倍
- 🌓 深色 / 浅色主题切换：默认跟随系统，顶栏按钮可轮换「跟随系统 → 浅色 → 深色」，手动选择保存在本机浏览器；页面与地球仪两套配色
- ⇄ 多城市对比：2–5 个城市同屏对比当前温度、未来 24 小时温度曲线（多线同图）、降水概率、湿度、风速与 AQI；从详情「加入对比」或收藏栏「+对比」添加，选择保存在本机，首次默认带收藏城市
- 📍 自动定位：点击顶栏「定位」并授权后打开所在城市；精确坐标不上传、不保存。附近无预置城市时，取整约 1 公里的「当前位置」只保存在本次会话内存（不写详情 / 温度缓存、上次城市与对比选择，刷新即消失）；定位到预置城市则按普通城市处理。拒绝定位不影响其他功能
- 📲 PWA：可安装到桌面 / 主屏幕，离线可打开并查看本地缓存天气（注明缓存时间）；service worker 只缓存应用外壳且只清理本项目旧版缓存，天气数据走本地缓存
- 🗺️ 气象图层 + 时间轴：地球仪上可切换温度 / 降水概率 / 风速热力图层（基于约 166 个代表站 IDW 插值——中国 2.5° 网格每格一站、省会/大城市优先、全球 40 城全保留，非卫星云图，大洋等数据稀疏区自动变淡），拖动时间轴或播放查看未来 24 小时变化，图层与标记温度随时刻变化；时间轴统一北京时间，图层数据 2 个分片批量请求、60 分钟缓存，429 限流自动退避重试，刷新失败继续显示旧图层并标注可能已过期
- 🔄 每小时自动刷新，也可手动刷新；加载失败有中文提示与重试
- 📱 手机端上下布局，触摸拖动 / 捏合缩放

## 截图 Screenshot

![全球天气动态截图](assets/screenshot.png)

## 在线演示 Live Demo

👉 https://yunhaimengzhou.github.io/global-weather-dashboard/

## 本地运行 Run Locally

零构建、零依赖安装，任意静态服务器即可：

```bash
# 方式一：Python（系统自带）
cd global-weather-dashboard
python3 -m http.server 8000
# 浏览器打开 http://localhost:8000

# 方式二：Node
npx serve .
```

注意：v0.7 起代码为原生 ES 模块，浏览器对 `file://` 下的模块加载有 CORS 限制，直接双击 `index.html` 无法运行，请用上面的静态服务器预览（GitHub Pages 等静态托管直接部署不受影响）。

## 数据来源 Data Sources

全部来自 [Open-Meteo](https://open-meteo.com/) 的免费 API（无需密钥）：

| 用途 | 接口 |
| --- | --- |
| 天气预报 | `https://api.open-meteo.com/v1/forecast` |
| 空气质量 | `https://air-quality-api.open-meteo.com/v1/air-quality` |
| 城市搜索 | `https://geocoding-api.open-meteo.com/v1/search` |

天气数据版权归 Open-Meteo 及其数据源所有，遵循 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 许可，使用时请保留出处致谢。特别感谢 Open-Meteo 提供免费开放的气象数据服务。

中国地级行政区名单与中心坐标来自阿里云 DataV 行政区划数据（`geo.datav.aliyun.com` 的 areas_v3 数据集），中心坐标已由 GCJ-02 转换为 WGS-84 以匹配 Open-Meteo；香港、澳门及台湾主要城市坐标经 Open-Meteo 地理编码接口核取（底层为 [GeoNames](https://www.geonames.org/) 数据，CC BY 4.0）。

地球仪陆地轮廓来自 [Natural Earth](https://www.naturalearthdata.com/) 110m Land Polygons（`ne_110m_land`），该数据为公共领域（Public Domain），可自由使用；本项目对其做了 Douglas-Peucker 简化（容差 0.08°）并保留 2 位小数坐标，生成 `js/land.js`（约 54KB）。底图仅含全球陆地轮廓，不含任何国界或行政区界线。

Weather data by [Open-Meteo](https://open-meteo.com/), licensed under CC BY 4.0.

## 项目结构 Project Structure

```
global-weather-dashboard/
├── index.html        # 页面入口
├── manifest.webmanifest # PWA 清单
├── sw.js             # service worker（离线外壳缓存）
├── css/style.css     # 样式
├── js/land.js        # 全球陆地轮廓数据（Natural Earth，公共领域）
├── js/china-cities.js # 中国地级行政区目录（375 个）
├── js/cities.js      # 全球主要城市列表（40 个）
├── js/data.js        # 数据层：共享状态、本地缓存、竞态守卫、Open-Meteo 请求（含图层批量）
├── js/globe.js       # 地球仪渲染、标记标签、气象热力图层（IDW 插值）、拖动缩放
├── js/ui.js          # 详情/列表/收藏/对比/搜索/定位、图层与时间轴控件
├── js/app.js         # 入口组装：回调注入、刷新调度、PWA 注册、初始化
├── assets/           # 图标、截图等静态资源
├── tests/            # 回归测试（零依赖检查 + 可选真浏览器测试）
├── README.md
├── CONTRIBUTING.md
├── CHANGELOG.md
└── LICENSE
```

## 测试 Tests

```bash
node tests/run.mjs   # 零依赖：语法、城市数据、关键修复守卫、PWA 结构、安全自查
```

真浏览器行为测试（可选，需 puppeteer-core + Chrome，自带 mock 不耗配额，覆盖旧回归与图层/时间轴）见 [tests/README.md](tests/README.md)。

## 路线图 Roadmap

- [x] 内置中国地级行政区目录（375 个，按省份筛选，v0.2.0）
- [x] 地球仪大陆轮廓底图（Natural Earth，v0.3.0）
- [ ] 卫星底图（纹理体积与逐像素映射性能待评估，暂缓）
- [x] 收藏城市与本地缓存（v0.4.0）
- [x] 深色 / 浅色主题切换（默认跟随系统，v0.5.0）
- [x] 多城市对比（2–5 城）、自动定位、PWA 离线（v0.6.0）
- [x] 核心模块拆分（原生 ES 模块、保持零构建，v0.7.0）
- [x] 全球气象热力图层 + 动态时间轴（v0.7.0）
- [ ] 动态风场、降水动画、历史天气查询（v0.8.0）

## 许可证 License

[MIT](LICENSE) © yunhaimengzhou
