# 登录页 / 访客首页重做：「开场 · Opening Leader」

日期：2026-12-22 · 参考：LibTV 登录弹层（深色双栏：左侧大幅影像 + 左下角字幕，右侧纯黑登录面板）

## 0. 为什么推翻上一版

上一版（`bba08aff`）的问题不是「不够多」，而是「太多、太吵、颜色打架」：

- WebGL 星云是蓝紫色，prod 默认却是橙色夜间主题（`--nori-primary 233 88 6`），整个画面和品牌色互相打架；
- 左栏堆了场记条、描边标题、胶片条幅（8 个彩色色块）、三步流程图标；右栏又叠了 kicker、玻璃卡、说明、信息行、重复的注册链接、脚注。视觉没有主角；
- LibTV 好看的原因恰好相反：**一个画面 + 一块干净的登录面板**，字大而少、几乎没有装饰，颜色只来自影像本身。

## 1. 设计概念：「开场」

`/` 对访客就是这一页。它应该像一部片子的**开场**：银幕亮起、胶片倒数 3-2-1、片名打出、然后「开拍」。

- **构图**：深色页面（`--fos-bg-1`）。顶部一行极简导航（品牌在左，主题切换 + 使用指南在右）。主体是一个两栏舞台：
  - **左：银幕**（圆角 28px，永远深色的「放映窗」，不受主题影响）。银幕里是重做的 WebGL 首屏特效：35mm 胶片引带（片头倒数），奶油白 + 品牌色。
  - **右：登录面板**（实底 `--fos-bg-2`，细描边，24px 圆角）。只有标题、一句说明、登录方式、表单、注册链接。
  - 底部一行极小的版权 / 品牌语。
- **左银幕字幕**（对应 LibTV 左下角的「热门作品」文案）：小字 `正在放映 / NOW SHOWING` + 一行宋体大标语 + 一句说明；右上角一个极小的胶片标记 `REEL 01 · 24 FPS`。仅此而已。
- **颜色只有三处**：品牌色（倒数扫过的扇形 + 主按钮）、奶油白（胶片图形/文字）、影像本身。无渐变、无光晕、无玻璃卡、无挂件。

## 2. 首屏特效：35mm 胶片引带（片头倒数）

改由 `AuthCreativeScene`（three.js 片元着色器）绘制，时间线 7.2s 循环：

| 时间 | 画面 |
|---|---|
| 0.0–3.0s | 倒数 `3` → `2` → `1`：圆环 + 十字线 + 品牌色扇形扫过（1 秒一圈）+ 大号宋体数字 |
| 3.0–3.12s | 切黑 |
| 3.12–6.6s | 片名卡：宋体「开拍」/ `ACTION` + 小字 `LANMIAOTV 出品`，轻微推进 |
| 6.6–7.2s | 黑场，回到倒数 |

胶片质感（全部在着色器内，无 CSS 渐变）：24fps 颗粒、亮度闪烁、片门抖动（gate weave）、灰尘斑点、偶发竖向划痕、暗角、指针视差。数字与片名由运行时 canvas 生成纹理（宋体栈同 `--fos-font-display`），不带图片资源。

**降级**：
- `prefers-reduced-motion` → 只渲染一帧静态画面（数字 `3`，扇形扫到一半），不循环；CSS 动效同时停用。
- 无 WebGL / 上下文丢失 → `data-scene-state="fallback"`，显示纯色 + CSS 圆环与数字 3，登录仍可用。
- 页面不可见 / 滚出视口 → 暂停渲染（沿用上一版的状态机）。
- 主题切换（蓝夜 / 橙夜 / 日间）→ 读取 `--fos-brand-solid` 更新扇形颜色；银幕本身始终深色（像影院银幕），日间主题下是「纸面 + 深色银幕」。

## 3. 登录面板

- 标题：`欢迎回来 / Welcome back`（30px，无衬线，紧字距）——不是宋体大标题。
- 说明：一句 `登录你的工作区，继续下一段好故事。`
- 登录方式：极简下划线 tab（`密码登录` / `手机验证码登录`），品牌色 2px 指示线；去掉上一版的滑块胶囊。
- 输入框 50px、圆角 10、`--workspace-inset` 底、细描边；焦点用品牌色描边 + soft 环。
- 主按钮：实底 `--fos-cta`（浅色主题=墨色、深色/橙夜=品牌色），箭头图标。
- 注册入口只保留 **1 个**（卡片底部 footer），删除表单里重复的链接和 `独立工作区…` 附注。
- 卡片不再是玻璃（`backdrop-filter` 去掉），实底 + 细描边，与 LibTV 右侧面板一致。

## 4. 响应式

- ≥ 980px：两栏（左 1.18fr / 右 0.82fr，最大宽 1400，左右留白 clamp 20–44px）。
- < 980px：单栏——银幕折叠成 16:9 左右的横幅（字幕缩小、说明隐藏），下方登录卡片；不出现横向溢出。
- ≤ 560px：进一步收紧间距，输入框 16px 字号防 iOS 缩放。

## 5. 契约

- `FosAuthShell` 仍输出 `main.nori-auth`、`<AuthCreativeScene />`、`<NoriBrandMark />`、`id="nori-auth-story-title" className="fos-display"`、`AuthHelpButton`（`使用指南`）、`NoriThemeToggle`；`#workspace-signin` 锚点保留。
- `nori-auth.css` 保留 `min-height: 100dvh`、`prefers-reduced-motion`，不使用 `position: fixed`，无装饰性渐变（守卫通过），保留 `--auth-bg: var(--fos-bg-1)` / `--auth-panel: var(--fos-bg-2)` / `--auth-accent: var(--workspace-focus)`。
- `AuthCreativeScene` 保留 `await import('three')`、`data-scene-state` 三态、`.nori-auth-scene-renderer canvas`、`.nori-auth-scene-fallback`。
- 登录逻辑（`signin/page.tsx`）不改：`signIn('credentials')`、错误码、跳转、`aria` 名称、`#username/#password/#signin-phone/#signin-sms`、`role="alert"` 等全部保留；仅移除重复注册链接和旧 tab 滑块。

## 6. 本地预览

`scripts/auth-home-preview.mjs` 新增 `?theme=orange|dark|light`：预览页在 `<html>` 上设置与线上一致的 `data-nori-theme` / `data-nori-theme-pref`（默认 `orange`，与 `layout.tsx` 的默认一致），
`tests/browser/auth-home.browser.mjs` 同步改为校验新布局与真实主题下的 token。
