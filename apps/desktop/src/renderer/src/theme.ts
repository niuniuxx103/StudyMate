/**
 * 界面主题描述层。
 *
 * 组件只读 backdrop / 样式类名等标志，不直接判断主题 id；
 * 以后再加皮肤时改这里即可，页面组件无需跟着改。
 */
export type ThemeId = 'basic' | 'white' | 'lotus' | 'moon';

/** 背景实现方式：laser=基础黑的激光层，drift=基础白的粒子漂移，pond=荷塘油画，moon=月夜 */
export type ThemeBackdrop = 'laser' | 'drift' | 'pond' | 'moon';

export interface ThemeSpec {
  id: ThemeId;
  label: string;
  backdrop: ThemeBackdrop;
  /** 挂在 .shell 上的皮肤类名 */
  shellClass: string;
  /** 挂在 .chat-shell 上的皮肤类名 */
  chatClass: string;
  /** 设置页说明 */
  blurb: string;
}

export const THEME_ORDER: ThemeId[] = ['basic', 'white', 'lotus', 'moon'];

export const THEMES: Record<ThemeId, ThemeSpec> = {
  basic: {
    id: 'basic',
    label: '基础黑',
    backdrop: 'laser',
    shellClass: 'basic-skin',
    chatClass: 'is-basic',
    blurb: '基础黑：石墨激光底，荣耀金强调；动效克制，低配 / 减少动态效果时自动停为静态。'
  },
  white: {
    id: 'white',
    label: '基础白',
    backdrop: 'drift',
    shellClass: 'white-skin',
    chatClass: 'is-white',
    blurb: '基础白：纸白粒子漂移底，墨蓝强调；粒子流与柔光跟随动态效果档位。'
  },
  lotus: {
    id: 'lotus',
    label: '荷塘',
    backdrop: 'pond',
    shellClass: 'pond-skin',
    chatClass: '',
    blurb: '荷塘：薄荷荷叶与水光，整页铺开；水面波纹跟随动态效果档位。'
  },
  moon: {
    id: 'moon',
    label: '月夜',
    backdrop: 'moon',
    shellClass: 'moon-skin',
    chatClass: 'is-moon',
    blurb: '月夜：夜色压暗油画，月亮呼吸发光；鼠标擦亮画面，长按让月光扩散显影。'
  }
};

export function isThemeId(value: unknown): value is ThemeId {
  return value === 'basic' || value === 'white' || value === 'lotus' || value === 'moon';
}

/** 未知 / 缺失一律按新装默认「基本」处理 */
export function themeSpec(value: unknown): ThemeSpec {
  return THEMES[isThemeId(value) ? value : 'basic'];
}
