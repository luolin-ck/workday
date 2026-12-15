const assert = require('node:assert/strict');

async function checkCatalogLayout(list) {
  const layout = await list.evaluate(element => {
    const schedule = element.classList.contains('schedule-list');
    const theme = getComputedStyle(element);
    const rows = [...element.querySelectorAll(':scope > .plugin-list-item')].map(item => {
      const box = selector => item.querySelector(selector).getBoundingClientRect();
      const row = item.getBoundingClientRect();
      const main = getComputedStyle(item.querySelector('.plugin-item-main'));
      const title = box('.plugin-item-title');
      const description = box('.plugin-item-description');
      const status = item.querySelector('.plugin-item-summary .plugin-item-summary-status');
      const bounds = status.getBoundingClientRect();
      const actions = box(schedule ? '.plugin-item-actions' : '.plugin-item-more');
      return {
        height: row.height, top: row.top, left: row.left, divider: parseFloat(getComputedStyle(item).borderBottomWidth),
        radius: parseFloat(getComputedStyle(item).borderRadius),
        title: title.left, description: description.left, status: bounds.left, actions: actions.left,
        statusVisible: !!status.querySelector('svg') && !!status.textContent && status.textContent === status.getAttribute('aria-label') &&
          status.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
          bounds.left >= description.right && bounds.right <= actions.left &&
          Math.abs(description.y + description.height / 2 - bounds.y - bounds.height / 2) <= 1,
        flat: main.padding === '0px' && main.borderWidth === '0px' && main.backgroundColor === 'rgba(0, 0, 0, 0)',
        fits: item.scrollWidth <= item.clientWidth + 1 && box('.plugin-item-main').right <= actions.left + 1 &&
          actions.right <= row.right + 1
      };
    });
    return { schedule, rows, width: element.getBoundingClientRect().width,
      rowHeight: parseFloat(theme.getPropertyValue('--size-pluginListRow')),
      gap: parseFloat(theme.getPropertyValue('--space-6')) };
  });
  const { rows, schedule, rowHeight } = layout;
  assert.ok(rows.length > 1, 'Check adjacent rows');
  if (!schedule) assert.ok(layout.width <= 880);
  for (const [index, row] of rows.entries()) {
    assert.equal(row.height, rowHeight);
    assert.equal(row.divider, 0, 'Catalog rows are separated by space, without lines');
    assert.ok(row.radius > 0, 'Hover and keyboard focus backgrounds have rounded corners');
    assert.equal(row.top, rows[0].top + index * (rowHeight + layout.gap));
    for (const key of ['left', 'title', 'description', 'actions']) assert.equal(row[key], rows[0][key], key);
    if (schedule) assert.equal(row.status, rows[0].status);
    else assert.equal(row.title, row.description);
    assert.ok(row.flat && row.statusVisible && row.fits, JSON.stringify(row));
  }
  return layout;
}

module.exports = { checkCatalogLayout };
