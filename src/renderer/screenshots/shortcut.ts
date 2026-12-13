type Shortcut=Pick<KeyboardEvent,'key'|'metaKey'|'ctrlKey'|'shiftKey'|'altKey'|'isComposing'|'repeat'|'defaultPrevented'>;
export function shotShortcut(e:Shortcut){
 if(e.isComposing||e.repeat||e.defaultPrevented||!e.shiftKey||e.altKey||e.ctrlKey===e.metaKey)return;
 const key=e.key.toLowerCase();
 if(key==='a')return 'region';
 if(key==='l')return 'scroll';
}
