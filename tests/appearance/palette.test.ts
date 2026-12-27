import { describe, expect, it } from 'vitest';
import { getTheme, themeConfig, themes, themeVariables } from '../../src/renderer/shared/theme';

function luminance(hex: string) {
  expect(hex).toMatch(/^#[0-9a-f]{6}$/i);
  const [r, g, b] = hex.slice(1).match(/../g)!.map(pair => parseInt(pair, 16) / 255)
    .map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
  return .2126 * r + .7152 * g + .0722 * b;
}

describe('paper and obsidian', () => {
  it('offers two complete palettes with paper as the default', () => {
    expect(themes).toEqual([
      { id: 'mono', name: '浅色', description: '纸墨：暖白纸面，墨色文字' },
      { id: 'dark', name: '深色', description: '曜石：分层深色，柔和高光' }
    ]);
    expect(themeConfig.defaultTheme).toBe('mono');
  });

  for (const id of ['mono', 'dark'] as const) {
    it('keeps ' + id + ' text and accent contrast at least 4.5:1', () => {
      const { palette } = getTheme(id);
      for (const [ink, fill] of [['text', 'surface'], ['soft-text', 'surface'], ['muted', 'surface'], ['accent-ink', 'mint'], ['accent-ink', 'accent-hover']] as const) {
        const [low, high] = [luminance(palette[ink]), luminance(palette[fill])].sort((a, b) => a - b);
        expect((high + .05) / (low + .05), ink + ' / ' + fill).toBeGreaterThanOrEqual(4.5);
      }
    });

    it('keeps opaque in-card materials, semantic accent and consistent shadows in ' + id, () => {
      const vars = themeVariables(getTheme(id));
      expect(vars['--accent']).toBe('var(--mint)');
      expect(vars['--art-accent']).toBe(id === 'mono' ? '#a8865a' : '#c9a46e');
      expect(vars['--nav-selected']).toContain(id === 'mono' ? '6%' : '8%');
      for (const key of ['card', 'surface', 'input', 'hover', 'selected']) expect(vars[`--material-${key}`]).toBe('100%');
      expect(vars['--material-popup']).toBe('96%');
      expect(vars['--shadow-navigation']).toBe('none');
      expect(vars['--shadow-panel']).toBe(id === 'mono' ? '0 1px 2px #1f1f1c0a' : 'inset 0 1px 0 #ffffff0e, 0 1px 2px #00000066');
      expect(vars['--shadow-modal']).toBe(vars['--shadow-notification']);
      expect(vars['--shadow-popup']).toBe(vars['--shadow-modal']);
    });

    it('uses the same type, radius and even spacing scales in ' + id, () => {
      for (const density of ['standard', 'compact'] as const) {
        const compact = density === 'compact';
        const { fontSize, radius, space } = getTheme(id, density).tokens;
        const typeKeys = ['micro', 'tiny', 'xs', 'sm', 'md', 'content', 'lg', 'xl', 'title', 'heading', 'display'] as const;
        expect(typeKeys.map(k => parseFloat(fontSize[k]))).toEqual(compact
          ? [11, 11, 11, 11, 12, 13, 14, 16, 17, 18, 20] : [11, 11, 11, 12, 13, 14, 15, 18, 20, 22, 24]);
        const radiusKeys = ['tick', 'xs', 'rail', 'sm', 'small', 'compact', 'md', 'control', 'status', 'bubble', 'card', 'panel', 'lg', 'xl'] as const;
        expect(radiusKeys.map(k => parseFloat(radius[k]))).toEqual(compact
          ? [1, 2, 3, 4, 4, 5, 5, 7, 7, 9, 9, 11, 11, 999] : [1, 2, 3, 4, 4, 6, 6, 8, 8, 10, 10, 12, 12, 999]);
        expect(radius.round).toBe('50%');
        for (let n = 1; n <= 30; n++) {
          const expected = compact ? Math.max(2, Math.floor(Math.round(n * .75) / 2) * 2) : n < 5 ? n : n - n % 2;
          expect(space[String(n) as keyof typeof space], density + ' space-' + n).toBe(expected + 'px');
        }
      }
    });
  }
});
