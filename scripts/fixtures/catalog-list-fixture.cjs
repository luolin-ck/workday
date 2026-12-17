const assert = require('node:assert/strict');

async function checkCatalogLayout(list) {
  const layout = await list.evaluate(element => {
    const schedule = element.classList.contains('schedule-list');
    const skill = element.getAttribute('aria-label') === 'Skill 列表';
    const theme = getComputedStyle(element);
    const rows = [...element.querySelectorAll(':scope > .plugin-list-item')].map(item => {
      const box = selector => item.querySelector(selector).getBoundingClientRect();
      const row = item.getBoundingClientRect();
      const main = getComputedStyle(item.querySelector('.plugin-item-main'));
      const title = box('.plugin-item-title');
      const description = box('.plugin-item-description');
      const status = item.querySelector('.plugin-item-summary-status');
      const bounds = status.getBoundingClientRect();
      const actions = box(schedule ? '.plugin-item-actions' : '.plugin-item-more');
      return {
        height: row.height, top: row.top, left: row.left, divider: parseFloat(getComputedStyle(item).borderBottomWidth),
        radius: parseFloat(getComputedStyle(item).borderRadius),
        title: title.left, description: description.left, status: bounds.left, actions: actions.left,
        statusVisible: !!status.querySelector('svg') && !!status.getAttribute('aria-label') &&
          (skill ? !status.textContent : status.textContent === status.getAttribute('aria-label')) &&
          status.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
          bounds.left >= description.right && bounds.right <= actions.left &&
          Math.abs((skill ? row.y + row.height / 2 : description.y + description.height / 2) - bounds.y - bounds.height / 2) <= 1,
        flat: main.padding === '0px' && main.borderWidth === '0px' && main.backgroundColor === 'rgba(0, 0, 0, 0)',
        fits: item.scrollWidth <= item.clientWidth + 1 && box('.plugin-item-main').right <= actions.left + 1 &&
          actions.right <= row.right + 1
      };
    });
    return { schedule, skill, columns: skill && innerWidth > 970 ? 2 : 1, rows, width: element.getBoundingClientRect().width,
      rowHeight: parseFloat(theme.getPropertyValue('--size-pluginListRow')),
      gap: parseFloat(theme.getPropertyValue('--space-6')) };
  });
  const { rows, schedule, skill, columns, rowHeight } = layout;
  assert.ok(rows.length > 1, 'Check adjacent rows');
  if (!schedule && !skill) assert.ok(layout.width <= 880);
  if (columns === 2) assert.ok(rows[1].left > rows[0].actions);
  for (const [index, row] of rows.entries()) {
    assert.equal(row.height, rowHeight);
    assert.equal(row.divider, 0, 'Catalog rows are separated by space, without lines');
    assert.ok(row.radius > 0, 'Hover and keyboard focus backgrounds have rounded corners');
    assert.equal(row.top, rows[0].top + Math.floor(index / columns) * (rowHeight + layout.gap));
    const first = rows[index % columns];
    for (const key of ['left', 'title', 'description', 'actions']) assert.equal(row[key], first[key], key);
    if (schedule || skill) assert.equal(row.status, first.status);
    if (!schedule) assert.equal(row.title, row.description);
    assert.ok(row.flat && row.statusVisible && row.fits, JSON.stringify(row));
  }
  return layout;
}

module.exports = { checkCatalogLayout };
