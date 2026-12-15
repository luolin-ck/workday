// Both src/main and the packaged dist/main resolve the app's own package.json.
export const appVersion: string = require('../../package.json').version;

// Only releases listed here automatically introduce a guide. Other versions keep manual access.
const guides = new Map<string, 'models'>([
  ['0.2.11', 'models'],
]);

export function guideForVersion(version: string) {
  return guides.get(version);
}

export const releaseGuide = guideForVersion(appVersion);
