# 状态变化与动效

共享层是 `site/dist/motion.css` 与 `site/dist/motion.mjs`。CSS 应放在页面现有样式之后；JS 由明确的状态更新位置调用。延续站点酒红、浅色表面的风格，使用 90ms 按压反馈、120ms 小变化、160ms 内容变化、180ms 弹层进入与 120ms 离场。它们是当前实现的起点，最终手感与性能由本地录制确认。

## 出现与消失

原生 `dialog`（教程的 `.guide-dialog` 除外）和 `[popover]` 使用淡入、6px 位移及较短离场。不支持 `display` / `overlay` 离散过渡的浏览器保留原生即时打开与关闭。`@starting-style` 支持不足时不会将打开的内容留在透明状态。

```js
dialog.showModal();
dialog.close();
// Popover 同样继续使用 showPopover() / hidePopover()。
```

不接管原生方法、Escape、焦点恢复或弹窗业务。需要保留定位几何的弹层可设置 `data-motion="off"`；教程的聚光框始终由教程自身定位。

CSS 离场要求节点仍在 DOM。当前选择器的 `close()`、版本通知与访问通知的 `close` 监听器会立即 `remove()`，这会截断离场。接线时优先复用已挂载的弹层；确需移除的节点，可在关闭后的过渡结束时清理，并为 reduced-motion / 不支持过渡的情况立即清理。业务完成、取消请求、焦点恢复不应等待这段视觉清理。

已有 `[hidden] { display: none !important; }` 保持生效。`.motion-reveal` 能为从隐藏变为可见的一个区域提供进入淡化；它不会延迟 `[hidden]`，也不会伪造退出动画。不要为了离场改坏 hidden 的语义。

## 移动与大小

按压使用透明度反馈，命中区域不移动。分段选择沿用原有滑块，并统一时间与缓动。楼宇下拉、手机菜单沿用原有关键帧；手机原本禁用的楼宇下拉动画仍禁用。

共享层不对任意高度做自动过渡。手机筛选展开、重复规则展开会改变后续布局，需要调用方决定保留滚动锚点或为有限的稳定节点做位置衔接。时间轴十字线、跟随滚动的教程与指针位置必须即时对齐。

`html` 使用 `scrollbar-gutter: stable`，使传统滚动条出现或消失时尽量保持内容宽度。

## 内容、图标与数值

```js
import {transitionContent} from '/motion.mjs';

transitionContent(results, () => {
  results.replaceChildren(nextResults);
});

// 前往较晚日期，内容从右侧短距离进入；返回较早日期用 -1。
transitionContent(agenda, () => renderAgenda(), {direction: 1});
```

`transitionContent(element, change, {direction = 0})`：

- `change` 立即同步执行一次；返回值原样返回。它不返回动画完成 Promise，也不推迟网络请求、数据更新或可点击状态。
- 默认只将新内容从 60% 不透明度恢复到原本透明度。方向为 `1` / `forward` 时从右侧 8px 进入，`-1` / `backward` 从左侧进入；`0` 不移动。
- 同一元素连续调用会取消上一段，从当前透明度与位移接续；不会积攒动画队列。嵌套调用时内层接管同一元素。
- 元素断开、隐藏、页面在后台、设置 `data-motion="off"` 或启用 reduced-motion 时只执行更新。返回 Promise 的异步回调也只执行，不为尚未提交的内容启动动画；应在请求完成后再传入同步 DOM 更新。
- 原本有 transform / translate / rotate / scale 的元素只淡化，避免改写业务定位。不会修改行内样式、复制旧 DOM、生成长列表逐项动画或启动整页 View Transition。

应在状态键确实变化时调用。相同数据的后台轮询不应重复播放。一次变化选择一个合适的内容区域，不要同时包裹父容器与全部子项。`.motion-reveal` 与此 API 选用一种，避免在同一节点同时叠加 CSS 和 JS 透明度动画；更新按钮标签时优先针对其中的文字节点容器。此 API 没有旧画面的副本，因此是新内容的短暂淡化，不是两份内容交叉溶解。

方向位移仅用于独立内容面。不要给带 sticky 子节点、固定定位面板或实时测量几何的时间轴祖先传方向；默认淡入不会为这些节点建立 transform 包含块。重建 DOM 导致的焦点恢复、列表身份与横向滚动位置仍由调用方维护。

## 按下与悬停

按钮和 summary 在可操作时按下变为 80% 不透明度，使用 90ms 恢复；链接需显式添加 `data-motion-press` 才获得按压反馈。`disabled`、`aria-disabled="true"` 和 `data-motion="off"` 不应用该反馈。

颜色和边框变化复用共享 token。共享层不额外注入 hover 颜色，不增加触屏 hover 位移，不移除现有 focus-visible 样式。

## 加载、完成与出错

短状态文字可添加 `.motion-status`，左侧预留固定大小的指示位置：

```html
<button class="text-button motion-status" aria-busy="true">正在刷新</button>
<p class="motion-feedback" data-tone="error" role="alert"></p>
```

`aria-busy="true"` 显示旋转指示；结束时设为 false 或移除属性，完成可设置 `data-state="success"` 显示勾号。开始下一次请求时移除 success。调用方仍负责按钮 disabled、请求互斥、可访问文字和错误内容。若标签长度差异大，可对具体控件设置 `--motion-status-min-width`，不强制所有按钮同宽。

`.motion-feedback` 的 `data-tone` 支持 `error` / `success`。空内容默认不显示；添加 `data-reserve-space` 后保留一行最小高度，适用于错误出现时不应推动操作按钮的位置。替换非空错误文字时可调用 `transitionContent`。不使用摇晃、闪红、循环脉冲来表示错误。

```js
import {announce} from '/motion.mjs';

announce('已刷新');
const dismiss = announce('课程已保存');
// dismiss() 或 announce('') 可提前清除。
```

`announce(message)` 显示单个 4.5 秒短提示并更新 polite live region，使用纯文本，不转移焦点或滚动页面。新提示替换旧提示；旧的 dismiss 函数不能关闭更新后的消息。支持 Popover API 时使用非交互的 manual popover，否则使用固定位置反馈。live region 放入当前打开的非教程弹窗，使其处于可访问子树内。

提示适合刷新完成、保存成功等简短反馈。需要用户行动的错误、重试按钮、待补字段应留在对应位置，不以自动消失提示代替；已有同内容 live region 的场景只保留一处播报。

## 减少动态效果与验证

```js
import {scrollBehavior} from '/motion.mjs';
target.scrollIntoView({block: 'nearest', behavior: scrollBehavior()});
```

`scrollBehavior()` 在 reduced-motion 下返回 `instant`，其他情况返回 `smooth`；只用于用户明确发起的定位。自动刷新和指针追踪不使用平滑滚动。媒体查询变化会实时取消本模块正在播放的内容动画，让已提交的最终内容立即可读。CSS 同时停止弹层过渡和旋转指示，保留静态忙碌标志与按压颜色反馈。

接线后在 320 / 390 / 768 / 1440px、200% 字号和 reduced-motion 下检查连续切换、展开、打开后立刻关闭、错误转成功、加载后更换日期。录制性能轨迹确认动画没有每帧触发布局；测试最终 DOM、焦点、滚动位置及无残留动画。文档不宣称帧率或延迟测试已经通过。

共享层颜色来自现有表面与文字 token。页面主题由 `theme.js` 与 `theme.css` 统一管理：提供亮色、暗色、跟随系统三种偏好，在首屏绘制前设置 `data-theme`，并记忆用户选择。弹窗使用独立的表面、边框和阴影 token，在两种配色下保持可辨识的层次；动效层不另行决定主题。

参考：[原生 dialog 的动画](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/dialog)、[@starting-style](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@starting-style)、[离散过渡](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/transition-behavior)、[动画取消](https://developer.mozilla.org/en-US/docs/Web/API/Animation/cancel)。
