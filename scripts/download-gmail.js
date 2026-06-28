const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
loadEnv(path.join(ROOT, '.env'));
const ACCOUNT_ID = sanitizeAccountId(process.env.ACCOUNT_ID || '');
const EXPORT_ROOT = path.resolve(ROOT, process.env.EXPORT_DIR || 'exports');
const EXPORT_DIR = ACCOUNT_ID ? path.join(EXPORT_ROOT, ACCOUNT_ID) : EXPORT_ROOT;
const PROFILE_DIR = path.resolve(
  ROOT,
  process.env.PROFILE_DIR || (ACCOUNT_ID ? `.gmail-profile-${ACCOUNT_ID}` : '.gmail-profile')
);
const GMAIL_QUERY = process.env.GMAIL_QUERY || 'in:anywhere';
const CATEGORY_QUERIES = {
  inbox: 'in:inbox',
  sent: 'in:sent',
  drafts: 'in:drafts',
  spam: 'in:spam',
  trash: 'in:trash'
};
const DOWNLOAD_CATEGORIES = parseCategories(process.env.DOWNLOAD_CATEGORIES || '');
const MAX_EMAILS = Number.parseInt(process.env.MAX_EMAILS || '10', 10);
const EMAIL_OPEN_TIMEOUT_MS = Number.parseInt(process.env.EMAIL_OPEN_TIMEOUT_MS || '15000', 10);
const EMAIL_EXPORT_TIMEOUT_MS = Number.parseInt(process.env.EMAIL_EXPORT_TIMEOUT_MS || '30000', 10);
const ASSET_FETCH_TIMEOUT_MS = Number.parseInt(process.env.ASSET_FETCH_TIMEOUT_MS || '3000', 10);
const ATTACHMENT_TIMEOUT_MS = Number.parseInt(process.env.ATTACHMENT_TIMEOUT_MS || '5000', 10);
const RESULTS_RETRY_COUNT = Number.parseInt(process.env.RESULTS_RETRY_COUNT || '5', 10);
const RESULTS_RETRY_DELAY_MS = Number.parseInt(process.env.RESULTS_RETRY_DELAY_MS || '10000', 10);
const HEADLESS = process.env.HEADLESS === 'true';

const SELECTORS = {
  searchBox: 'input[aria-label="Search mail"], input[placeholder="Search mail"]',
  messageRows: 'div[role="main"] tr[role="row"]',
  main: 'div[role="main"]',
  subject: 'h2[data-thread-perm-id], h2',
  backButton: 'div[aria-label^="Back"], button[aria-label^="Back"]',
  olderButton: [
    'div[gh="tm"] div[role="button"][aria-label="Older"]',
    'div[gh="tm"] div[role="button"][data-tooltip="Older"]',
    'div[gh="tm"] [title="Older"]',
    'div[role="button"][aria-label="Older"]',
    'div[role="button"][data-tooltip="Older"]'
  ].join(', '),
  rangeText: 'div[gh="tm"] div[aria-label="Show more messages"], div[gh="tm"] .Dj',
  downloadButtons: [
    'div[role="link"][aria-label*="Download"]',
    'button[aria-label*="Download"]',
    'span[aria-label*="Download attachment"]',
    'div[data-tooltip*="Download"]'
  ].join(', ')
};

async function main() {
  await fs.mkdir(EXPORT_DIR, { recursive: true });

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: HEADLESS,
    acceptDownloads: true,
    viewport: { width: 1440, height: 1000 },
    downloadsPath: path.join(EXPORT_DIR, '.downloads')
  });

  const page = context.pages()[0] || await context.newPage();
  page.setDefaultTimeout(30_000);

  await page.goto('https://mail.google.com/mail/u/0/#inbox', {
    waitUntil: 'domcontentloaded'
  });

  await waitForGmail(page);

  const runs = DOWNLOAD_CATEGORIES.length
    ? DOWNLOAD_CATEGORIES.map((category) => ({ category, query: CATEGORY_QUERIES[category] }))
    : [{ category: 'all', query: GMAIL_QUERY }];

  for (const run of runs) {
    await runCategoryExport(page, run);
  }

  await context.close();
  console.log(`Done. Output: ${EXPORT_DIR}`);
}

async function runCategoryExport(page, { category, query }) {
  console.log(`Starting ${category} export with Gmail query "${query}".`);
  await runSearch(page, query);
  let resultUrl = page.url();

  let processed = 0;
  let exported = 0;
  let skipped = 0;
  let pageNumber = 1;
  let shouldStop = false;
  await writeProgress({ category, query, processed, exported, skipped, status: 'running' });

  while (processed < MAX_EMAILS && !shouldStop) {
    const rowsReady = await waitForRowsWithRetry(page, resultUrl);
    if (!rowsReady) {
      console.warn('Could not load Gmail result rows. Stop now and rerun later; completed emails will be skipped.');
      break;
    }

    const rowCount = await visibleRowCount(page);
    const pageStart = await currentRangeStart(page, pageNumber);

    if (rowCount === 0) {
      console.log('No message rows found. Export finished.');
      break;
    }

    for (let rowIndex = 0; rowIndex < rowCount && processed < MAX_EMAILS && !shouldStop; rowIndex += 1) {
      const rows = page.locator(SELECTORS.messageRows).filter({ hasText: /\S/ });
      const row = rows.nth(rowIndex);

      if (!(await row.isVisible().catch(() => false))) {
        continue;
      }

      processed += 1;
      const exportIndex = pageStart + rowIndex;

      if (await exportExists(exportIndex, category)) {
        console.log(`Skipping ${category} #${exportIndex}; already downloaded. Processed ${processed}/${MAX_EMAILS}.`);
        continue;
      }

      console.log(`Processing ${category} #${exportIndex} (${processed}/${MAX_EMAILS}) from result page ${pageNumber}`);

      try {
        await openConversation(row, page);
        await withTimeout(
          exportConversation(page, exportIndex, { category, query }),
          EMAIL_EXPORT_TIMEOUT_MS,
          `Email export exceeded ${EMAIL_EXPORT_TIMEOUT_MS}ms`
        );
        exported += 1;
      } catch (error) {
        skipped += 1;
        const reason = errorMessage(error);
        console.warn(`Skipped ${category} email #${exportIndex}: ${reason}`);
        await logSkippedEmail({ category, query, exportIndex, processed, pageNumber, rowIndex, reason, resultUrl });
      } finally {
        await goBackToResults(page, resultUrl).catch((error) => {
          console.warn(`Could not return to results after email ${processed}: ${errorMessage(error)}`);
        });
        const rowsReady = await waitForRowsWithRetry(page, resultUrl);
        if (!rowsReady) {
          console.warn('Could not reload results after this email. Stop now and rerun later.');
          shouldStop = true;
        }
        await writeProgress({ category, query, processed, exported, skipped, status: shouldStop ? 'stopped' : 'running' });
      }
    }

    if (processed >= MAX_EMAILS || shouldStop) {
      break;
    }

    const nextResultUrl = await goToOlderPage(page, resultUrl, pageNumber + 1);
    if (!nextResultUrl) {
      console.log('No older page button found. Export finished.');
      break;
    }
    pageNumber += 1;
    resultUrl = nextResultUrl;
  }

  await writeProgress({ category, query, processed, exported, skipped, status: 'complete' });
  console.log(`Done with ${category}. Processed ${processed}, exported ${exported}, skipped ${skipped}.`);
}

async function exportExists(index, category = 'all') {
  const prefix = `${dirPrefix(index, category)}-`;

  try {
    const entries = await fs.readdir(EXPORT_DIR, { withFileTypes: true });
    const matchingDirs = entries
      .filter((entry) => entry.isDirectory() && entry.name.startsWith(prefix))
      .map((entry) => entry.name);

    for (const dir of matchingDirs) {
      const htmlPath = path.join(EXPORT_DIR, dir, 'email.html');
      const metadataPath = path.join(EXPORT_DIR, dir, 'metadata.json');
      if (await filesExist([htmlPath, metadataPath])) {
        return true;
      }
    }
  } catch {
    return false;
  }

  return false;
}

async function filesExist(files) {
  try {
    await Promise.all(files.map((file) => fs.access(file)));
    return true;
  } catch {
    return false;
  }
}

async function waitForGmail(page) {
  console.log('Waiting for Gmail. Complete sign-in in the browser if prompted.');
  await page.waitForURL(/mail\.google\.com\/mail/, { timeout: 0 });
  await page.locator(SELECTORS.searchBox).waitFor({ state: 'visible', timeout: 0 });
}

async function runSearch(page, query) {
  const searchBox = page.locator(SELECTORS.searchBox).first();
  await searchBox.fill(query);
  await searchBox.press('Enter');
  await page.waitForLoadState('domcontentloaded');
  await waitForRows(page).catch(() => {});
  await page.waitForTimeout(1000);
}

async function waitForRows(page) {
  await page.locator(SELECTORS.messageRows).first().waitFor({ state: 'visible' });
  await page.waitForTimeout(1000);
}

async function waitForRowsWithRetry(page, resultUrl) {
  for (let attempt = 1; attempt <= RESULTS_RETRY_COUNT; attempt += 1) {
    try {
      await waitForRows(page);
      return true;
    } catch (error) {
      console.warn(
        `Result rows not ready, retry ${attempt}/${RESULTS_RETRY_COUNT}: ${errorMessage(error)}`
      );

      if (attempt < RESULTS_RETRY_COUNT) {
        await sleep(RESULTS_RETRY_DELAY_MS);
        await page.goto(resultUrl, { waitUntil: 'domcontentloaded' }).catch(() => {});
      }
    }
  }

  return false;
}

async function visibleRowCount(page) {
  return page.locator(SELECTORS.messageRows).filter({ hasText: /\S/ }).count();
}

async function currentRangeStart(page, pageNumber) {
  const rangeText = await currentRangeText(page);
  const normalized = cleanText(rangeText).replace(/,/g, '');
  const match = normalized.match(/(\d+)\s*[–-]\s*(\d+)\s+of\s+(\d+)/);

  if (!match) {
    console.warn(`Could not parse Gmail range text "${normalized}". Falling back to page-derived numbering.`);
    return ((pageNumber - 1) * 50) + 1;
  }

  return Number.parseInt(match[1], 10);
}

async function currentRangeText(page) {
  return page.locator(SELECTORS.rangeText).first().innerText().catch(() => '');
}

async function openConversation(row, page) {
  await row.scrollIntoViewIfNeeded({ timeout: EMAIL_OPEN_TIMEOUT_MS });
  await row.click({ timeout: EMAIL_OPEN_TIMEOUT_MS });
  await page.waitForLoadState('domcontentloaded', { timeout: EMAIL_OPEN_TIMEOUT_MS }).catch(() => {});
  await page.locator(SELECTORS.main).waitFor({ state: 'visible', timeout: EMAIL_OPEN_TIMEOUT_MS });
  await page.waitForTimeout(1200);
}

async function exportConversation(page, index, { category, query }) {
  const metadata = await readMetadata(page);
  const dirname = `${dirPrefix(index, category)}-${slugify(metadata.subject || 'gmail-thread')}`;
  const outDir = path.join(EXPORT_DIR, dirname);
  const assetsDir = path.join(outDir, 'assets');
  const attachmentsDir = path.join(outDir, 'attachments');

  await fs.mkdir(assetsDir, { recursive: true });
  await fs.mkdir(attachmentsDir, { recursive: true });

  const html = await page.locator(SELECTORS.main).evaluate((node) => node.outerHTML);
  await fs.writeFile(path.join(outDir, 'email.html'), html, 'utf8');

  const assets = await downloadInlineAssets(page, assetsDir);
  const attachments = await downloadAttachments(page, attachmentsDir);

  await fs.writeFile(
    path.join(outDir, 'metadata.json'),
    JSON.stringify({
      ...metadata,
      accountId: ACCOUNT_ID || 'default',
      category,
      categories: category === 'all' ? ['all'] : ['all', category],
      gmailQuery: query,
      assets,
      attachments,
      exportedAt: new Date().toISOString()
    }, null, 2),
    'utf8'
  );
}

async function readMetadata(page) {
  const subject = await page.locator(SELECTORS.subject).first().textContent().catch(() => '');
  const title = await page.title().catch(() => '');
  const url = page.url();
  const subjectFromTitle = title.split(' - ')[0] || title;
  const visibleText = await page.locator(SELECTORS.main).innerText().catch(() => '');
  const emailDate = parseVisibleEmailDate(visibleText);

  const messages = await page.locator('[role="listitem"], .adn').evaluateAll((nodes) =>
    nodes.map((node) => {
      const text = node.innerText || '';
      const emailMatch = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
      return {
        fromOrTo: emailMatch ? emailMatch[0] : '',
        preview: text.replace(/\s+/g, ' ').slice(0, 500)
      };
    }).filter((item) => item.preview)
  ).catch(() => []);

  return {
    subject: bestSubject(subject, subjectFromTitle),
    title: cleanText(title),
    emailDate,
    sourceUrl: url,
    messageCount: messages.length,
    messages
  };
}

function bestSubject(subject, fallback) {
  const cleaned = cleanText(subject);
  if (cleaned && cleaned.toLowerCase() !== 'search mail') {
    return cleaned;
  }

  return cleanText(fallback);
}

function parseVisibleEmailDate(value) {
  const text = cleanText(value);
  const patterns = [
    /(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s+\w+\s+\d{1,2},\s+\d{4},?\s+\d{1,2}:\d{2}\s*(?:AM|PM)?/i,
    /\w+\s+\d{1,2},\s+\d{4},?\s+\d{1,2}:\d{2}\s*(?:AM|PM)?/i,
    /\w+\s+\d{1,2},\s+\d{4}/i
  ];

  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (!match) continue;
    const timestamp = Date.parse(match[0]);
    if (Number.isFinite(timestamp)) return new Date(timestamp).toISOString();
  }

  return '';
}

async function downloadInlineAssets(page, assetsDir) {
  const imageResults = await page.locator(SELECTORS.main).evaluate(async (main, fetchTimeoutMs) => {
    const sources = [...new Set([...main.querySelectorAll('img')]
      .map((img) => img.currentSrc || img.src)
      .filter(Boolean)
      .filter((src) => !src.startsWith('data:')))];

    const output = [];

    for (const src of sources) {
      let timeout;
      try {
        const controller = new AbortController();
        timeout = window.setTimeout(() => controller.abort(), fetchTimeoutMs);
        const response = await fetch(src, {
          credentials: 'include',
          signal: controller.signal
        });
        if (!response.ok) {
          output.push({ src, ok: false, status: response.status });
          continue;
        }

        const contentType = response.headers.get('content-type') || 'application/octet-stream';
        const buffer = await response.arrayBuffer();
        const bytes = [...new Uint8Array(buffer)];
        let binary = '';
        for (const byte of bytes) binary += String.fromCharCode(byte);

        output.push({
          src,
          ok: true,
          contentType,
          base64: btoa(binary)
        });
      } catch (error) {
        output.push({ src, ok: false, error: String(error) });
      } finally {
        if (timeout) window.clearTimeout(timeout);
      }
    }

    return output;
  }, ASSET_FETCH_TIMEOUT_MS);

  const saved = [];

  for (const [assetIndex, asset] of imageResults.entries()) {
    if (!asset.ok || !asset.base64) {
      saved.push(asset);
      continue;
    }

    const ext = extensionForContentType(asset.contentType);
    const filename = `asset-${String(assetIndex + 1).padStart(3, '0')}${ext}`;
    await fs.writeFile(path.join(assetsDir, filename), Buffer.from(asset.base64, 'base64'));
    saved.push({
      src: asset.src,
      ok: true,
      contentType: asset.contentType,
      file: path.join('assets', filename)
    });
  }

  return saved;
}

async function downloadAttachments(page, attachmentsDir) {
  const buttons = page.locator(SELECTORS.downloadButtons);
  const count = await buttons.count();
  const saved = [];

  for (let i = 0; i < count; i += 1) {
    const button = buttons.nth(i);
    if (!(await button.isVisible().catch(() => false))) {
      continue;
    }

    try {
      await button.scrollIntoViewIfNeeded();
      const downloadPromise = page.waitForEvent('download', { timeout: ATTACHMENT_TIMEOUT_MS });
      await button.click({ trial: false });
      const download = await downloadPromise;

      const suggested = sanitizeFilename(download.suggestedFilename() || `attachment-${i + 1}`);
      const target = uniquePath(attachmentsDir, suggested);
      await download.saveAs(target);
      saved.push(path.join('attachments', path.basename(target)));
    } catch (error) {
      saved.push({ index: i, error: String(error) });
    }
  }

  return saved;
}

async function goBackToResults(page, resultUrl) {
  await page.goto(resultUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(1000);
}

async function waitForRangeChange(page, beforeRange) {
  if (!beforeRange) return;

  await page.waitForFunction(
    ({ selector, previous }) => {
      const node = document.querySelector(selector);
      const current = (node?.innerText || '').replace(/\s+/g, ' ').trim();
      return current && current !== previous;
    },
    { selector: SELECTORS.rangeText, previous: beforeRange },
    { timeout: 10000 }
  );
}

async function goToOlderPage(page, resultUrl, nextPageNumber) {
  const olderButtons = page.locator(SELECTORS.olderButton);
  const count = await olderButtons.count().catch(() => 0);
  const beforeRange = cleanText(await currentRangeText(page));
  const fallbackNextUrl = nextGmailPageUrl(resultUrl, nextPageNumber);

  for (let i = 0; i < count; i += 1) {
    const older = olderButtons.nth(i);
    if (!(await older.isVisible().catch(() => false))) {
      continue;
    }

    const disabled = await older.getAttribute('aria-disabled').catch(() => null);
    if (disabled === 'true') {
      continue;
    }

    try {
      await older.click({ timeout: 5000 });
      await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
      await waitForRangeChange(page, beforeRange).catch(() => {});
      await waitForRowsWithRetry(page, fallbackNextUrl || page.url());
      await page.waitForTimeout(1500);
      console.log(`Moved to Gmail result page ${nextPageNumber} with Older button.`);
      return page.url() !== resultUrl ? page.url() : fallbackNextUrl;
    } catch (error) {
      console.warn(`Older button click failed: ${errorMessage(error)}`);
    }
  }

  if (!fallbackNextUrl) {
    return '';
  }

  console.log(`Older button unavailable; trying Gmail page URL ${nextPageNumber}.`);
  await page.goto(fallbackNextUrl, { waitUntil: 'domcontentloaded' });
  const rowsReady = await waitForRowsWithRetry(page, fallbackNextUrl);
  if (!rowsReady) {
    return '';
  }

  await page.waitForTimeout(1500);
  return fallbackNextUrl;
}

function cleanText(value) {
  return (value || '').replace(/\s+/g, ' ').trim();
}

function slugify(value) {
  const slug = cleanText(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

  return slug || 'gmail-thread';
}

function dirPrefix(index, category) {
  const number = String(index).padStart(4, '0');
  return category === 'all' ? number : `${category}-${number}`;
}

function nextGmailPageUrl(currentUrl, pageNumber) {
  try {
    const url = new URL(currentUrl);
    const hash = url.hash || '';
    if (!hash) return '';

    const cleanHash = hash.replace(/\/p\d+$/, '');
    url.hash = `${cleanHash}/p${pageNumber}`;
    return url.toString();
  } catch {
    return '';
  }
}

function sanitizeFilename(value) {
  return value.replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_').slice(0, 180);
}

function sanitizeAccountId(value) {
  return cleanText(value)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function extensionForContentType(contentType) {
  if (contentType.includes('png')) return '.png';
  if (contentType.includes('jpeg') || contentType.includes('jpg')) return '.jpg';
  if (contentType.includes('gif')) return '.gif';
  if (contentType.includes('webp')) return '.webp';
  if (contentType.includes('svg')) return '.svg';
  return '.bin';
}

function uniquePath(dir, filename) {
  const parsed = path.parse(filename);
  let candidate = path.join(dir, filename);
  let suffix = 1;

  while (require('node:fs').existsSync(candidate)) {
    candidate = path.join(dir, `${parsed.name}-${suffix}${parsed.ext}`);
    suffix += 1;
  }

  return candidate;
}

async function withTimeout(promise, timeoutMs, message) {
  let timeout;
  const timeoutPromise = new Promise((_, reject) => {
    timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    clearTimeout(timeout);
  }
}

async function logSkippedEmail(entry) {
  const logPath = path.join(EXPORT_DIR, 'skipped-emails.jsonl');
  await fs.appendFile(logPath, `${JSON.stringify({ ...entry, skippedAt: new Date().toISOString() })}\n`);
}

async function writeProgress({ category, query, processed, exported, skipped, status }) {
  const progressPath = path.join(EXPORT_DIR, 'export-progress.json');
  await fs.writeFile(
    progressPath,
    JSON.stringify({
      accountId: ACCOUNT_ID || 'default',
      category,
      query,
      downloadCategories: DOWNLOAD_CATEGORIES,
      targetTotal: MAX_EMAILS,
      processed,
      exported,
      skipped,
      status,
      updatedAt: new Date().toISOString()
    }, null, 2),
    'utf8'
  );
}

function errorMessage(error) {
  return error && error.message ? error.message : String(error);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseCategories(value) {
  const aliases = {
    inbox: 'inbox',
    sent: 'sent',
    drafts: 'drafts',
    draft: 'drafts',
    spam: 'spam',
    trash: 'trash',
    bin: 'trash'
  };

  if (!value.trim()) return [];
  const requested = value.toLowerCase().trim() === 'all'
    ? Object.keys(CATEGORY_QUERIES)
    : value.split(',');

  return [...new Set(requested
    .map((item) => aliases[item.trim().toLowerCase()])
    .filter(Boolean))];
}

function loadEnv(filePath) {
  if (!fsSync.existsSync(filePath)) return;

  const lines = fsSync.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
    const index = trimmed.indexOf('=');
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim().replace(/^["']|["']$/g, '');
    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

main().catch((error) => {
  if (String(error).includes('Opening in existing browser session')) {
    console.error(
      `The browser profile is already open: ${PROFILE_DIR}\n` +
      'Close the existing Playwright Chromium window, or run with a different PROFILE_DIR.'
    );
  }
  console.error(error);
  process.exitCode = 1;
});
