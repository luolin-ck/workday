import { themes, themeConfig, getTheme, themeVariables, defaultDensity, type AppearanceTheme, type InterfaceDensity, type ThemeId } from './theme';
import type { AppearanceStorage } from './appearance-storage';

export const APPEARANCE_KEY = 'workday.appearance';
export { themes, type AppearanceTheme } from './theme';
export type Appearance = { theme: AppearanceTheme; density: InterfaceDensity };
export type AppearancePatch = Partial<Appearance>;
export const defaultAppearance = (): Appearance => ({ theme: themeConfig.defaultTheme, density: defaultDensity });

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function parseAppearance(value: unknown): Appearance | null {
  if (!isRecord(value) || Object.keys(value).length !== 2) return null;
  if (!Object.hasOwn(value, 'theme') || !Object.hasOwn(value, 'density')) return null;
  const { density } = value;
  if (density !== 'compact' && density !== 'standard') return null;
  const theme = value.theme === 'system' ? 'system' : themes.find(item => item.id === value.theme)?.id;
  return theme ? { theme, density } : null;
}

function migrateLegacy(value: Record<string, unknown>): Appearance {
  // All old presets used a light surface. Only the former editor could override it.
  const result = defaultAppearance();
  if (value.density === 'standard' || value.density === 'compact') result.density = value.density;
  const surface = value.theme === 'custom' && isRecord(value.custom) ? value.custom.surface : null;
  if (typeof surface === 'string' && /^#[0-9a-f]{6}$/i.test(surface)) {
    const [r, g, b] = [1, 3, 5].map(index => {
      const channel = parseInt(surface.slice(index, index + 2), 16) / 255;
      return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    });
    if (.2126 * r + .7152 * g + .0722 * b < .179) result.theme = 'dark';
  }
  return result;
}

// Auxiliary windows read the same records without racing the main window's migration write.
export function parseAppearanceRecord(record: unknown): Appearance | null {
  if (!isRecord(record)) return null;
  const { schemaVersion, ...value } = record;
  if (schemaVersion === 1) return migrateLegacy(value);
  return schemaVersion === 2 ? parseAppearance(value) : null;
}

function readLegacy(storage: Pick<Storage, 'getItem'>): Appearance {
  const raw = storage.getItem(APPEARANCE_KEY);
  if (raw === null) return defaultAppearance();
  const value: unknown = JSON.parse(raw);
  if (!isRecord(value)) throw new Error('旧外观配置无效');
  return migrateLegacy(value);
}

export async function readAppearance(storage: AppearanceStorage, legacy: Pick<Storage, 'getItem' | 'removeItem'>): Promise<{ appearance: Appearance; error?: string }> {
  let record: unknown;
  try {
    record = await storage.read();
  } catch (error) {
    let appearance = defaultAppearance();
    try { appearance = readLegacy(legacy); } catch { /* Leave unreadable preferences untouched. */ }
    const message = error instanceof Error ? error.message : '外观设置读取失败';
    return { appearance, error: `${message}；原设置保留。` };
  }

  let appearance: Appearance;
  if (record === undefined) {
    try { appearance = readLegacy(legacy); }
    catch { return { appearance: defaultAppearance(), error: '旧外观配置无效，原设置保留。' }; }
  } else {
    const parsed = parseAppearanceRecord(record);
    if (!parsed) return { appearance: defaultAppearance(), error: '外观记录版本或内容无效，原设置保留。' };
    if (isRecord(record) && record.schemaVersion === 2) return { appearance: parsed };
    appearance = parsed;
  }

  try { await saveAppearance(storage, appearance); }
  catch (error) { return { appearance, error: error instanceof Error ? error.message : '外观迁移失败，原设置保留。' }; }
  if (record === undefined) {
    try { legacy.removeItem(APPEARANCE_KEY); } catch { /* The committed DB always takes precedence. */ }
  }
  return { appearance };
}

export async function saveAppearance(storage: AppearanceStorage, value: Appearance): Promise<void> {
  const validated = parseAppearance(value);
  if (!validated) throw new Error('主题或界面密度无效');
  try { await storage.write({ schemaVersion: 2, ...validated }); }
  catch { throw new Error('外观设置保存失败，请检查本机存储空间；原设置保留。'); }
}

const systemScheme = () => window.matchMedia('(prefers-color-scheme: dark)');

export function watchSystemScheme(onChange: () => void): () => void {
  const media = systemScheme();
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

export function resolveThemeId(choice: AppearanceTheme, systemDark?: boolean): ThemeId {
  if (choice !== 'system') return choice;
  return (systemDark ?? systemScheme().matches) ? 'dark' : 'mono';
}

export function applyAppearance(root: HTMLElement, value: Appearance, systemDark?: boolean) {
  const id = resolveThemeId(value.theme, systemDark);
  const theme = getTheme(id, value.density);
  root.dataset.theme = id;
  root.dataset.appearance = value.theme;
  root.style.colorScheme = theme.colorScheme;
  for (const [name, token] of Object.entries(themeVariables(theme))) root.style.setProperty(name, token);
}
