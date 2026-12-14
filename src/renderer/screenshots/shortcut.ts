import {defaultShortcuts, shortcutMatches, type ShortcutEvent} from '../../shared/shortcuts';

export function shotShortcut(event: ShortcutEvent, bindings = defaultShortcuts) {
  if (shortcutMatches(event, 'region', bindings)) return 'region';
  if (shortcutMatches(event, 'scroll', bindings)) return 'scroll';
}
