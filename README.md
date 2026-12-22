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

也可以直接双击 `index.html` 打开（部分浏览器对 `file://` 的 fetch 有限制，推荐用上面的静态服务器）。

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
├── css/style.css     # 样式
├── js/land.js        # 全球陆地轮廓数据（Natural Earth，公共领域）
├── js/china-cities.js # 中国地级行政区目录（375 个）
├── js/cities.js      # 全球主要城市列表
├── js/app.js         # 地球仪渲染、数据请求、详情渲染
├── assets/           # 截图等静态资源
├── README.md
├── CONTRIBUTING.md
├── CHANGELOG.md
└── LICENSE
```

## 路线图 Roadmap

- [x] 内置中国地级行政区目录（375 个，按省份筛选，v0.2.0）
- [x] 地球仪大陆轮廓底图（Natural Earth，v0.3.0）
- [ ] 卫星底图（纹理体积与逐像素映射性能待评估，暂缓）
- [x] 收藏城市与本地缓存（v0.4.0）
- [x] 深色 / 浅色主题切换（默认跟随系统，v0.5.0）

## 许可证 License

[MIT](LICENSE) © yunhaimengzhou
