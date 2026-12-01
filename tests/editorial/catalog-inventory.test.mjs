import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {buildCatalogInventory, catalogMarkdown} from '../../tools/catalog-inventory.mjs';

test('catálogo: inventário preserva oito matérias e sinaliza revisão sem alterar conteúdo', () => {
  const articlesFile = path.resolve('content/articles.json');
  const imagesFile = path.resolve('content/images.json');
  const before = [articlesFile, imagesFile].map((file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
  const inventory = buildCatalogInventory(path.resolve('.'));
  const after = [articlesFile, imagesFile].map((file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
  assert.deepEqual(after, before);
  assert.equal(inventory.totals.articles, 8);
  assert.equal(inventory.items.length, 8);
  assert(inventory.totals.sources >= 8);
  assert(inventory.items.every((item) => item.sources.every((source) => source.url && source.checkedAt)));
  assert(inventory.items.every((item) => item.image?.license && item.image?.credit));
  assert.match(catalogMarkdown(inventory), /Inventário do catálogo público/);
  assert(inventory.items.some((item) => item.flags.some((flag) => flag.code === 'SINGLE_SOURCE')));
});
