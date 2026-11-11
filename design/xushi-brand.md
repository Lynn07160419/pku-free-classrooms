# 虚室：站点名称与标志

2026 年 11 月 9 日，按维护者要求将网站名称改为“虚室”。公共教室查询与个人课表共用同一标志、字标、浏览器图标和主屏幕图标；恢复码下载的文件名与内容同步采用新名称。

标志以打开的门、空室和桌上的书表示“有地方可以安静自习”。沿用网页的暗红色，透明背景，不再为标志添加实色方形底。名称使用网页真实文字，与图形分开，保持小屏清晰、可访问且可选择。

- 图形文件：[xushi-mark.png](https://github.com/Lynn07160419/pku-free-classrooms/blob/08b9abb700896abcc9ccb7df95973c5081c15d38/site/dist/assets/xushi-mark.png)，1254 × 1254，RGBA，保留原始透明通道。
- 共用样式：[brand.css](https://github.com/Lynn07160419/pku-free-classrooms/blob/08b9abb700896abcc9ccb7df95973c5081c15d38/site/dist/brand.css)。电脑端图形 42 px，手机端 36 px。
- 生成方式：内置 `image_gen`，`transparent_background: true`。原图复制进项目，未通过脚本改绘。
- 实际页头与浏览器标签文字为“虚室”；首页标题为“虚室 · 空闲教室与个人课表”，个人页标题为“我的课表 · 虚室”。

## 生成提示词

```text
Use case: logo-brand. Asset type: a finished, production-ready square website logo symbol for a Chinese campus study-room finder named 虚室 (an empty room / a room with space). The website finds unoccupied university classrooms and fits self-study between a student's classes. Create ONE refined, exceptionally simple and memorable flat symbol, centered and large on a truly transparent square canvas, usable at 36–48 px and as a favicon. Integrate an open doorway / quiet classroom and a compact study desk or open-book silhouette into a single coherent geometric mark; the generous negative space inside should be the central idea, suggesting an available room. Use only solid deep burgundy #8d2035, clean bold strokes and restrained architectural proportions. Preserve enough transparency around the symbol for about 8% safe padding. Elegant, calm, scholarly, contemporary Chinese editorial sensibility. No lettering, no wordmark (the website will place the real text 虚室 alongside it), no extra caption, no grid of alternatives, no mockup, no gradients, no shadows, no 3D, no texture, no thin decorative strokes, no enclosed app-icon tile or colored background. The mark must look intentional and readable as a tiny monochrome icon, not like a detailed room illustration.
```
