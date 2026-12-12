/**
 * 界面主题描述层。
 *
 * 组件只读 backdrop / 样式类名等标志，不直接判断主题 id；
 * 以后再加皮肤时改这里即可，页面组件无需跟着改。
 */
export type ThemeId = 'basic' | 'lotus' | 'moon';

/** 背景实现方式：laser=基本主题的激光层，pond=荷塘油画，moon=月夜 */
export type ThemeBackdrop = 'laser' | 'pond' | 'moon';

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

export const THEME_ORDER: ThemeId[] = ['basic', 'lotus', 'moon'];

export const THEMES: Record<ThemeId, ThemeSpec> = {
  basic: {
    id: 'basic',
    label: '基本',
    backdrop: 'laser',
    shellClass: 'basic-skin',
    chatClass: 'is-basic',
    blurb: '基本：深色激光底，动效克制；低配 / 减少动态效果时自动停为静态。'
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
  return value === 'basic' || value === 'lotus' || value === 'moon';
}

/** 未知 / 缺失一律按新装默认「基本」处理 */
export function themeSpec(value: unknown): ThemeSpec {
  return THEMES[isThemeId(value) ? value : 'basic'];
}
