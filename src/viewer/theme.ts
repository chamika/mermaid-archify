/** Viewer themes, in the order the toolbar button cycles through them. `print` is white, for paper, and exports without a backdrop. */
export type Theme = 'dark' | 'light' | 'print';

export const THEMES: readonly Theme[] = ['dark', 'light', 'print'];

export const isTheme = (value: unknown): value is Theme => THEMES.includes(value as Theme);

/** The theme after `theme` in the toolbar's cycle. */
export const nextTheme = (theme: Theme): Theme => THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];

export const THEME_LABEL: Record<Theme, string> = { dark: 'Dark', light: 'Light', print: 'Print' };
