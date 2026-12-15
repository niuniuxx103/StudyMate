/**
 * 运行环境判断。
 *
 * 桌面端没有 runtime 字段（默认 desktop）；apps/web 的 window.cc 适配层显式声明 web。
 * 渲染层据此隐藏只有 Electron 主进程才能完成的入口（抓帧、字幕拉取、截屏自检），
 * 而不是让按钮点了没反应。
 */
export function isWebRuntime() {
  return typeof window !== 'undefined' && window.cc?.runtime === 'web';
}
