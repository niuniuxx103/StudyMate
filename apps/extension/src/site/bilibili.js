/**
 * B 站页面适配：选择器集中在此，页面改版只改这一个文件。
 * 该文件由 manifest 的 content_scripts 先于 content/index.js 注入，挂在 window 上。
 * zone / upName / playerMode 为 best-effort，需真实课程页验证（P1 验收记录已标注）。
 */
window.CC_BILIBILI = {
  video: 'video',
  danmaku: [
    '.bpx-player-dm-wrap',
    '.bilibili-player-video-danmaku',
    '.danmaku-container',
    '#danmaku'
  ],
  player: '.bpx-player-container, #bilibili-player, .bilibili-player',
  zone: [
    '.video-info-meta-left a[href*="/v/"]',
    '.video-area-pod a',
    '.tag-area a[href*="/v/"]',
    '#viewbox_report a[href*="/v/"]',
    '.video-tag-container a[href*="/v/"]'
  ],
  upName: [
    '.up-name',
    '#v_upinfo .username',
    '.up-info--name',
    '.up-info .name',
    '.up-avatar-wrap + .up-info .name'
  ]
};
