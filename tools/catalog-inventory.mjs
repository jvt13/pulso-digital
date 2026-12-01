import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Repository as EditorialRepository} from '../src/editorial/repository.mjs';

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function hash(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function buildCatalogInventory(root) {
  const resolved = path.resolve(root);
  const articlesFile = path.join(resolved, 'content/articles.json');
  const imagesFile = path.join(resolved, 'content/images.json');
  const articles = readJson(articlesFile);
  const images = readJson(imagesFile);
  const editorial = new EditorialRepository(resolved).list();
  const bySlug = new Map(editorial.map((record) => [record.input.article.slug, record]));
  const items = articles.map((article) => {
    const record = bySlug.get(article.slug) || null;
    const image = images[article.image] || null;
    const flags = [];
    if (!article.sources?.length) flags.push({severity: 'critical', code: 'SOURCES_MISSING'});
    else if (article.sources.length < 2) flags.push({severity: 'warning', code: 'SINGLE_SOURCE'});
    if ((article.sources || []).some((source) => !source.url || !source.checkedAt)) flags.push({severity: 'critical', code: 'SOURCE_REFERENCE_INCOMPLETE'});
    if (!image) flags.push({severity: 'critical', code: 'IMAGE_MISSING'});
    else if (!image.license || !image.credit || !image.sourceUrl) flags.push({severity: 'critical', code: 'IMAGE_RIGHTS_INCOMPLETE'});
    if (!image?.files || !['src', 'smallSrc', 'shareSrc'].every((key) => image[key])) flags.push({severity: 'warning', code: 'IMAGE_VARIANTS_INCOMPLETE'});
    if (!article.verification?.checkedAt) flags.push({severity: 'warning', code: 'VERIFICATION_DATE_MISSING'});
    if (!record) flags.push({severity: 'warning', code: 'EDITORIAL_RECORD_MISSING'});
    const claims = record?.input?.article?.claims || [];
    if (!claims.length) flags.push({severity: 'warning', code: 'CLAIM_TRACE_MISSING'});
    return {
      slug: article.slug,
      title: article.title,
      category: article.category,
      publishedAt: article.date,
      eventDate: article.eventDate || null,
      updatedAt: article.updatedAt || null,
      sourceCount: article.sources?.length || 0,
      sources: (article.sources || []).map((source) => ({
        name: source.name,
        url: source.url,
        checkedAt: source.checkedAt,
        publishedDate: source.publishedDate || null,
        kind: source.kind || null,
      })),
      claims: claims.map((claim) => ({
        classification: claim.classification || null,
        text: claim.text,
        evidenceIds: claim.evidenceIds || [],
      })),
      image: image ? {
        key: article.image,
        kind: image.kind || null,
        credit: image.credit || null,
        sourceUrl: image.sourceUrl || null,
        license: image.license || null,
        licenseUrl: image.licenseUrl || null,
        width: image.width || null,
        height: image.height || null,
        variants: Object.values(image.files || {}).map((file) => file.path),
      } : null,
      metadata: {
        title: article.title,
        summary: article.summary,
        tags: article.tags || [],
        canonical: `https://pulsobit.tech/noticias/${article.slug}.html`,
        image: image?.src || null,
      },
      verification: article.verification || null,
      flags,
      reviewStatus: flags.some((flag) => flag.severity === 'critical') ? 'blocked-review' : flags.length ? 'review-required' : 'documented',
    };
  });
  return {
    task: 'PD-007.6',
    generatedAt: new Date().toISOString(),
    source: {articles: hash(fs.readFileSync(articlesFile)), images: hash(fs.readFileSync(imagesFile))},
    totals: {
      articles: items.length,
      reviewRequired: items.filter((item) => item.reviewStatus === 'review-required').length,
      blockedReview: items.filter((item) => item.reviewStatus === 'blocked-review').length,
      sources: items.reduce((total, item) => total + item.sourceCount, 0),
      claims: items.reduce((total, item) => total + item.claims.length, 0),
      imagesDocumented: items.filter((item) => item.image?.license && item.image?.credit).length,
    },
    items,
  };
}

export function catalogMarkdown(inventory) {
  const lines = [
    '# Inventário do catálogo público',
    '',
    `Gerado em: ${inventory.generatedAt}`,
    '',
    `Matérias: ${inventory.totals.articles}; fontes: ${inventory.totals.sources}; claims: ${inventory.totals.claims}.`,
    '',
  ];
  for (const item of inventory.items) {
    lines.push(`## ${item.title}`, '', `- Slug: \`${item.slug}\``, `- Editoria: ${item.category}`, `- Publicação: ${item.publishedAt}`, `- Fontes: ${item.sourceCount}`, `- Classificação para revisão: ${item.reviewStatus}`);
    for (const flag of item.flags) lines.push(`- ${flag.severity}: ${flag.code}`);
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = path.resolve(process.argv[2] || path.join(root, 'reports/evidence/latest/pd0076'));
  fs.mkdirSync(output, {recursive: true});
  const inventory = buildCatalogInventory(root);
  fs.writeFileSync(path.join(output, 'catalog-inventory.json'), `${JSON.stringify(inventory, null, 2)}\n`, {mode: 0o600});
  fs.writeFileSync(path.join(output, 'catalog-inventory.md'), catalogMarkdown(inventory), {mode: 0o600});
  console.log(JSON.stringify({ok: true, output, totals: inventory.totals}, null, 2));
}
