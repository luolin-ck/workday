import {execFile} from 'node:child_process';
import {watch} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';

type DockState = {pinned: boolean; showRecents: boolean};
type DockPlacementOptions = {
 readPinned: () => Promise<DockState>;
 setPolicy: (policy: 'accessory' | 'regular') => void;
 watch: (onChange: (name: string) => void) => () => void;
};
const preferencesName = 'com.apple.dock.plist';
const run = promisify(execFile);

// Foundation reads binary and XML plists, including Dock bookmarks. This script sends no Apple events.
const readPreferences = `function run(argv) {
 ObjC.import('Foundation');
 var prefs = $.NSDictionary.dictionaryWithContentsOfFile(argv[0]);
 if (prefs.isNil()) throw Error('Dock preferences unavailable');
 var tiles = prefs.objectForKey('persistent-apps');
 if (tiles.isNil() || !tiles.isKindOfClass($.NSArray)) throw Error('Dock application list unavailable');
 var expected = $.NSURL.fileURLWithPath(argv[1]).standardizedURL.path.js;
 var pinned = false;
 for (var i = 0; i < tiles.count; i++) {
  var data = tiles.objectAtIndex(i).objectForKey('tile-data');
  if (data.isNil() || !data.isKindOfClass($.NSDictionary)) continue;
  var file = data.objectForKey('file-data');
  if (file.isNil() || !file.isKindOfClass($.NSDictionary)) continue;
  var value = file.objectForKey('_CFURLString');
  if (value.isNil()) continue;
  var url = $.NSURL.URLWithString(value);
  if (!url.isNil() && url.isFileURL && url.standardizedURL.path.js === expected) { pinned = true; break; }
 }
 var recents = prefs.objectForKey('show-recents');
 return JSON.stringify({pinned: pinned, showRecents: recents.isNil() || recents.boolValue});
}`;

export async function readDockPlacement(file: string, bundle: string): Promise<DockState> {
 const {stdout} = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', readPreferences, file, bundle], {timeout: 3000, maxBuffer: 4096});
 return JSON.parse(stdout);
}

export function watchDockPlacement(options: DockPlacementOptions) {
 let previous: boolean | undefined;
 let stopped = false;
 let reading = false;
 let pending = false;
 let debounce: NodeJS.Timeout | undefined;
 let restore: NodeJS.Timeout | undefined;
 function showIcon() {
  if (!restore) return;
  clearTimeout(restore);
  restore = undefined;
  try { options.setPolicy('regular'); } catch { /* Electron may already be shutting down. */ }
 }
 async function inspect() {
  if (reading) { pending = true; return; }
  reading = true;
  try {
   const {pinned, showRecents} = await options.readPinned();
   const removed = previous === true && !pinned;
   previous = pinned;
   if (!stopped && removed && showRecents && !restore) {
    // Use activation policy directly: Electron's dock.show() activates the Dock and then WorkDay.
    restore = setTimeout(showIcon, 1100);
    options.setPolicy('accessory');
   }
  } catch { /* A replaced or unreadable plist must not be mistaken for an unpin. */ }
  finally {
   reading = false;
   if (pending && !stopped) { pending = false; void inspect(); }
  }
 }
 const close = options.watch(name => {
  if (stopped || name !== preferencesName) return;
  clearTimeout(debounce);
  debounce = setTimeout(() => void inspect(), 180);
 });
 void inspect();
 return () => {
  if (stopped) return;
  stopped = true;
  close();
  clearTimeout(debounce);
  showIcon();
 };
}

export function observeDockPlacement(home: string, bundle: string, setPolicy: DockPlacementOptions['setPolicy']) {
 const preferences = path.join(home, 'Library', 'Preferences');
 try {
  return watchDockPlacement({setPolicy, readPinned: () => readDockPlacement(path.join(preferences, preferencesName), bundle), watch: onChange => {
   // Watch the parent because the Dock replaces its plist with a new inode when saving.
   const watcher = watch(preferences, {persistent: false}, (_event, file) => { if (file) onChange(file); });
   watcher.on('error', () => watcher.close());
   return () => watcher.close();
  }});
 } catch { return undefined; }
}
