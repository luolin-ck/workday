async function selectDropdown(picker, value) {
  await picker.click();
  const listId = await picker.getAttribute('aria-controls');
  if (!listId) throw new Error('Missing open dropdown listbox');
  await picker.page().locator(`[id=${JSON.stringify(listId)}] [role="option"][value=${JSON.stringify(value)}]`).click();
}

const storedDropdownValue = picker => picker.evaluate(input => {
  const hidden = input.closest('.dropdown')?.nextElementSibling;
  if (!(hidden instanceof HTMLInputElement) || hidden.type !== 'hidden') throw new Error('Missing dropdown value input');
  return hidden.value;
});

// Publish a single-turn fixture, so picker tests exercise a non-default workflow
// without relying on a particular built-in planner or reviewer response format.
async function publishPickerWorkflow(call) {
  const standard = require('../../dist/main/cowork/harness-validator.js').builtinHarnesses().find(item => item.builtin && item.name === '标准执行');
  const graph = standard.versions.find(version => version.version === 1).graph;
  const draft = await call('harness.saveDraft', { name: '测试流程', description: 'Fixture', graph });
  await call('harness.validate', { id: draft.id });
  await call('harness.tryRun', { id: draft.id });
  return call('harness.publish', { id: draft.id, expectedVersion: draft.version });
}

module.exports = { publishPickerWorkflow, selectDropdown, storedDropdownValue, selectModel: selectDropdown, storedModelValue: storedDropdownValue };
