const assert = require('node:assert/strict');

const labels = { mono: '浅色', dark: '深色', system: '跟随系统' };

async function waitForAppearance(page, theme, density) {
  await page.waitForFunction(({ theme, density }) => {
    const root = document.documentElement;
    const resolved = theme === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'mono') : theme;
    const scheme = resolved === 'dark' ? 'dark' : 'light';
    return root.dataset.appearance === theme && root.dataset.theme === resolved &&
      root.dataset.mantineColorScheme === scheme && root.style.colorScheme === scheme &&
      (!density || root.style.getPropertyValue('--space-16') === (density === 'compact' ? '12px' : '16px'));
  }, { theme, density });
}

// Use the visible Settings control when the test must keep the current page state.
async function chooseTheme(page, theme) {
  assert.ok(Object.hasOwn(labels, theme), 'Unknown appearance fixture theme: ' + theme);
  const group = page.getByRole('group', { name: '主题', exact: true });
  const option = { name: labels[theme], exact: true };
  await group.getByRole('button', option).click();
  await group.getByRole('button', { ...option, pressed: true, disabled: false }).waitFor();
  await waitForAppearance(page, theme);
}

// Each caller launches Electron with its own WORKDAY_DATA_DIR. A renderer reload
// must read the committed IndexedDB record before a theme-specific check runs.
async function writeFixtureAppearance(page, theme, density = 'compact') {
  assert.ok(['compact', 'standard'].includes(density));
  assert.ok(Object.hasOwn(labels, theme), 'Unknown appearance fixture theme: ' + theme);
  // The root receives its default theme before readAppearance finishes. Wait for
  // initialization to commit so its delayed default write cannot replace ours.
  await page.waitForFunction(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('workday-appearance', 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('appearance')) request.result.createObjectStore('appearance');
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Appearance fixture database is blocked'));
    request.onsuccess = () => {
      const database = request.result;
      try {
        const transaction = database.transaction('appearance', 'readonly');
        const current = transaction.objectStore('appearance').get('current');
        transaction.oncomplete = () => { database.close(); resolve(current.result != null); };
        transaction.onabort = () => { database.close(); reject(transaction.error || new Error('Appearance fixture read aborted')); };
      } catch (error) { database.close(); reject(error); }
    };
  }), undefined, { polling: 100 });
  await page.evaluate(({ theme, density }) => new Promise((resolve, reject) => {
    const request = indexedDB.open('workday-appearance', 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('appearance')) request.result.createObjectStore('appearance');
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Appearance fixture database is blocked'));
    request.onsuccess = () => {
      const database = request.result;
      try {
        const transaction = database.transaction('appearance', 'readwrite');
        transaction.oncomplete = () => { database.close(); resolve(); };
        transaction.onabort = () => { database.close(); reject(transaction.error || new Error('Appearance fixture write aborted')); };
        transaction.objectStore('appearance').put({ schemaVersion: 2, theme, density }, 'current');
      } catch (error) { database.close(); reject(error); }
    };
  }), { theme, density });
}

async function setFixtureTheme(page, theme, density = 'compact') {
  await writeFixtureAppearance(page, theme, density);
  await page.reload();
  await page.getByRole('navigation', { name: '全局导航' }).waitFor();
  await waitForAppearance(page, theme, density);
}

async function assertBackground(locator, expectedStyle, pseudo) {
  const colors = await locator.evaluate(async (element, { expectedStyle, pseudo }) => {
    getComputedStyle(element, pseudo).backgroundColor;
    await Promise.all(element.getAnimations().filter(animation => animation instanceof CSSTransition)
      .map(animation => animation.finished));
    const probe = document.createElement('span');
    probe.style.backgroundColor = expectedStyle;
    element.append(probe);
    const expected = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return { actual: getComputedStyle(element, pseudo).backgroundColor, expected };
  }, { expectedStyle, pseudo });
  assert.equal(colors.actual, colors.expected, expectedStyle);
}

module.exports = { setFixtureTheme, writeFixtureAppearance, waitForAppearance, chooseTheme, assertBackground };
