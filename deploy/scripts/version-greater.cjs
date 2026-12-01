'use strict';

function parse(value) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/.exec(String(value));
  if (!match) throw new Error(`versão inválida: ${value}`);
  return {
    core: match.slice(1, 4).map(Number),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

function compareIdentifier(left, right) {
  const leftNumber = /^\d+$/.test(left);
  const rightNumber = /^\d+$/.test(right);
  if (leftNumber && rightNumber) return Number(right) - Number(left);
  if (leftNumber) return -1;
  if (rightNumber) return 1;
  return right.localeCompare(left);
}

function compare(leftValue, rightValue) {
  const left = parse(leftValue);
  const right = parse(rightValue);
  for (let index = 0; index < 3; index += 1) {
    if (right.core[index] !== left.core[index]) return right.core[index] - left.core[index];
  }
  if (!left.prerelease.length && !right.prerelease.length) return 0;
  if (!left.prerelease.length) return -1;
  if (!right.prerelease.length) return 1;
  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    if (left.prerelease[index] === undefined) return -1;
    if (right.prerelease[index] === undefined) return 1;
    const result = compareIdentifier(left.prerelease[index], right.prerelease[index]);
    if (result) return result;
  }
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = compare(process.argv[2], process.argv[3]) > 0 ? 0 : 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}

module.exports = {compare, parse};
