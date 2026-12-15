import { expect, it } from 'vitest';
import { cast, readHexagram } from '../../src/renderer/calendar/iching';

it('uses three fair coins, giving 6, 7, 8 and 9 in a 1:3:3:1 ratio', () => {
  const throws = Array.from({ length: 8 }, (_, bits) => cast(bits));
  expect(throws.map(t => t.value).sort()).toEqual([6, 7, 7, 7, 8, 8, 8, 9]);
  expect(new Set(throws.map(t => t.faces.join(''))).size).toBe(8);
  for (const {faces, value} of throws) expect(value).toBe(6 + faces.filter(face => face === '背').length);
});

it('uses the first throw as the bottom line and distinguishes all 64 hexagrams', () => {
  // Rows are lower trigrams, columns are upper trigrams, both ordered 乾兑离震巽坎艮坤.
  const table = [
    '乾 夬 大有 大壮 小畜 需 大畜 泰', '履 兑 睽 归妹 中孚 节 损 临',
    '同人 革 离 丰 家人 既济 贲 明夷', '无妄 随 噬嗑 震 益 屯 颐 复',
    '姤 大过 鼎 恒 巽 井 蛊 升', '讼 困 未济 解 涣 坎 蒙 师',
    '遁 咸 旅 小过 渐 蹇 艮 谦', '否 萃 晋 豫 观 比 剥 坤',
  ];
  const numbers = new Set<number>();
  table.forEach((row, lower) => row.split(' ').forEach((name, upper) => {
    const lines = [lower, upper].flatMap(index => [4, 2, 1].map(bit => index & bit ? 8 : 7));
    const { original, changed, moving } = readHexagram(lines);
    expect(original.name).toBe(name);
    expect(original.tip).toBeTruthy();
    expect(changed).toBeUndefined();
    expect(moving).toEqual([]);
    numbers.add(original.number);
  }));
  expect(numbers.size).toBe(64);
});

it('changes only old yin and old yang and identifies their positions', () => {
  expect(readHexagram([9, 7, 7, 7, 7, 7])).toMatchObject({original:{number:1},changed:{number:44},moving:[1]});
  expect(readHexagram([9, 6, 9, 6, 9, 6])).toMatchObject({original:{number:63},changed:{number:64},moving:[1,2,3,4,5,6]});
  expect(readHexagram([7, 7, 7, 8, 8, 8]).original.number).toBe(11);
  expect(readHexagram([8, 8, 8, 7, 7, 7]).original.number).toBe(12);
});

it('does not interpret incomplete or invalid casts', () => {
  expect(() => readHexagram([7, 8, 7])).toThrow('六个有效爻');
  expect(() => readHexagram([7, 7, 7, 7, 7, 10])).toThrow('六个有效爻');
});
