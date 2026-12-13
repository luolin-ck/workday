// Both src/main and the packaged dist/main resolve the app's own package.json.
export const appVersion: string = require('../../package.json').version;
