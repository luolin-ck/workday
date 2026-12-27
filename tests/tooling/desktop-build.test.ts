import {createRequire} from 'node:module';
import {describe,expect,it} from 'vitest';
const requireFromTest=createRequire(import.meta.url);
const pkg=requireFromTest('../../package.json');
const {developerSigningOptions}=requireFromTest('../../scripts/release/package-mac.cjs');

describe('WorkDay Computer Use distribution',()=>{
 it('includes a pinned SDK and prepares the matching private worker and picker at build time',()=>{
  expect(pkg.dependencies['@trycua/cua-driver']).toBe('0.87.0');
  expect(pkg.scripts.build).toContain('scripts/build/build-cua-driver.cjs');
  expect(pkg.scripts.build).toContain('scripts/build/build-desktop-window.cjs');
 });
 it.each(['arm64','x64'])('does not omit the %s runtime from hardened library validation',arch=>{
  const app='/workday/release/WorkDay-test-stage.app',team='ABC123XYZ0';
  const options=developerSigningOptions(app,team,()=> '  1) '+'B'.repeat(40)+' "Developer ID Application: WorkDay ('+team+')"');
  const ignore=options.ignore[0];
  const resource=app+'/Contents/Resources/app';
  for(const entry of ['libcua_driver_sdk.dylib','cua_driver_node_runtime.node']){
   expect(ignore(resource+'/node_modules/@trycua/cua-driver-darwin-'+arch+'/'+entry)).toBe(false);
  }
  expect(ignore(resource+'/node_modules/other/something.node')).toBe(true);
  expect(ignore(resource+'/native/cua-driver')).toBe(false);
  expect(ignore(resource+'/native/desktop-window')).toBe(false);
 });
 it('rejects a mismatched or altered worker, even if it is already cached',()=>{
  const {verifyWorker}=requireFromTest('../../scripts/build/build-cua-driver.cjs');
  expect(()=>verifyWorker('arm64',Buffer.from('test'))).toThrow(/校验/);
  expect(()=>verifyWorker('win32',Buffer.from('test'))).toThrow(/架构/);
 });
});
