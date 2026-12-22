/**
 * 六个主导航项的线性图标（17px，currentColor 蒙版）。
 * 基础黑 / 基础白 / 荷塘 / 月夜四套导航按钮共用同一套图标，保持跨主题一致。
 */
export const NAV_ICON_MASKS = [
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 6.7A2.7 2.7 0 0 1 6.7 4h10.6A2.7 2.7 0 0 1 20 6.7v6.6a2.7 2.7 0 0 1-2.7 2.7H10l-4.3 4v-4H6.7A2.7 2.7 0 0 1 4 13.3Z'/%3E%3C/svg%3E\")",
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M12 6.6C10.4 5.1 8.2 4.5 5 4.5v14c3.2 0 5.4.6 7 2.1 1.6-1.5 3.8-2.1 7-2.1v-14c-3.2 0-5.4.6-7 2.1Z'/%3E%3Cpath d='M12 6.6v14'/%3E%3C/svg%3E\")",
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='3' y='5' width='18' height='14' rx='2.6'/%3E%3Cpath d='m10 9.5 5 2.5-5 2.5Z'/%3E%3C/svg%3E\")",
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 20V4M4 20h16'/%3E%3Cpath d='M8 16v-4M12 16V8M16 16v-6'/%3E%3C/svg%3E\")",
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='3.2'/%3E%3Cpath d='M12 3.4v2.2M12 18.4v2.2M3.4 12h2.2M18.4 12h2.2M6 6l1.6 1.6M16.4 16.4 18 18M18 6l-1.6 1.6M7.6 16.4 6 18'/%3E%3C/svg%3E\")",
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M9 3h6M10 3v6l-5 8.4A2 2 0 0 0 6.7 21h10.6a2 2 0 0 0 1.7-3.6L14 9V3'/%3E%3Cpath d='M7.4 15h9.2'/%3E%3C/svg%3E\")"
] as const;

export function navIconMask(iconIndex: number): string {
  return iconIndex >= 0 && iconIndex < NAV_ICON_MASKS.length ? NAV_ICON_MASKS[iconIndex] : '';
}