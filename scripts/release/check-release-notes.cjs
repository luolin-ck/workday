const fs = require('node:fs/promises');
const path = require('node:path');

function validateReleaseNotes(notes) {
  // Match the updater's z.string().max(1000), including list markers and newlines.
  if (notes.length > 1000) throw new Error(`更新说明共 ${notes.length} 个字符，最多 1000 个`);
  let highlights = 0;
  let details = false;
  for (const [index, raw] of notes.split('\n').entries()) {
    const line = raw.trim();
    if (!line) {
      if (highlights) details = true;
      continue;
    }
    const at = `第 ${index + 1} 行`;
    const text = line.replace(/^(?:•\s*|[-*](?:\s+|$))/, '');
    if (!text) throw new Error(`${at}缺少列表内容`);
    if (text.startsWith('注意：')) {
      if (!text.slice(3).trim()) throw new Error(`${at}的「注意：」后必须说明升级影响`);
      if (!highlights) throw new Error(`${at}前需要至少 1 条更新摘要`);
      continue;
    }
    if (/注意\s*[:：]/.test(text)) throw new Error(`${at}的升级提醒请单独一行，以「注意：」开头`);
    if (details) continue;
    if (++highlights > 3) throw new Error(`${at}超过 3 条摘要，详情请另起一段，前面留一空行`);
    if ([...text].length > 21) throw new Error(`${at}的摘要超过 21 个字，请精简或将细节移到详情`);
  }
  if (!highlights) throw new Error('请写 1 至 3 条更新摘要');
}

async function readReleaseNotes(root, version) {
  const file = `docs/releases/${version}.md`;
  try {
    const notes = await fs.readFile(path.join(root, file), 'utf8');
    validateReleaseNotes(notes);
    return notes;
  } catch (error) {
    throw new Error(`${file} ${error.code === 'ENOENT' ? '缺少本版本的更新说明' : error.message}`);
  }
}

module.exports = {validateReleaseNotes, readReleaseNotes};
if (require.main === module) {
  const {version} = require('../../package.json');
  readReleaseNotes(path.resolve(__dirname, '../..'), version)
    .then(() => console.log(`docs/releases/${version}.md 更新说明校验通过`))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
