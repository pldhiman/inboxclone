const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { createReadStream } = require('node:fs');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
loadEnv(path.join(ROOT, '.env'));
const EXPORT_DIR = path.resolve(ROOT, process.env.EXPORT_DIR || 'exports');
const PORT = Number.parseInt(process.env.PORT || '5173', 10);
const PAGE_SIZE_MAX = 200;
const MAIL_CATEGORIES = [
  { id: 'all', label: 'All mail' },
  { id: 'inbox', label: 'Inbox' },
  { id: 'sent', label: 'Sent' },
  { id: 'drafts', label: 'Drafts' },
  { id: 'spam', label: 'Spam' },
  { id: 'trash', label: 'Trash' }
];

let accountIndex = [];
let emailIndexByAccount = new Map();
let indexLoadedAt = 0;

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

async function main() {
  const { createServer: createViteServer } = await import('vite');
  const vite = await createViteServer({
    root: ROOT,
    server: { middlewareMode: true },
    appType: 'spa'
  });

  const server = http.createServer(async (req, res) => {
    try {
      if (req.url.startsWith('/api/')) {
        await handleApi(req, res);
        return;
      }

      if (req.url.startsWith('/archive/')) {
        await handleArchiveFile(req, res);
        return;
      }

      if (req.url.startsWith('/archive-account/')) {
        await handleArchiveAccountFile(req, res);
        return;
      }

      vite.middlewares(req, res);
    } catch (error) {
      console.error(error);
      sendJson(res, 500, { error: error.message || String(error) });
    }
  });

  server.listen(PORT, () => {
    console.log(`Gmail archive viewer: http://localhost:${PORT}`);
  });
}

async function handleApi(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === '/api/accounts') {
    const accounts = await getAccounts();
    sendJson(res, 200, { accounts: accounts.map(toAccountItem) });
    return;
  }

  if (url.pathname === '/api/download') {
    const account = await accountFromRequest(url);
    await streamAccountDownload(res, account);
    return;
  }

  if (url.pathname === '/api/emails') {
    const account = await accountFromRequest(url);
    const query = normalize(url.searchParams.get('q') || '');
    const category = normalizeCategory(url.searchParams.get('category') || 'all');
    const page = Math.max(1, Number.parseInt(url.searchParams.get('page') || '1', 10));
    const pageSize = Math.min(
      PAGE_SIZE_MAX,
      Math.max(1, Number.parseInt(url.searchParams.get('pageSize') || '50', 10))
    );

    const emails = await getEmailIndex(account.id);
    const byCategory = category === 'all'
      ? emails
      : emails.filter((email) => email.categories.includes(category));
    const filtered = query
      ? byCategory.filter((email) => email.searchText.includes(query))
      : byCategory;
    const start = (page - 1) * pageSize;

    sendJson(res, 200, {
      total: filtered.length,
      exportedTotal: emails.length,
      stats: accountStats(account, emails),
      categories: categoryCounts(emails),
      page,
      pageSize,
      emails: filtered.slice(start, start + pageSize).map(toListItem)
    });
    return;
  }

  const match = url.pathname.match(/^\/api\/emails\/([^/]+)$/);
  if (match) {
    const account = await accountFromRequest(url);
    const dir = decodeURIComponent(match[1]);
    const email = (await getEmailIndex(account.id)).find((item) => item.dir === dir);
    if (!email) {
      sendJson(res, 404, { error: 'Email not found' });
      return;
    }

    sendJson(res, 200, toDetailItem(email, account));
    return;
  }

  if (url.pathname === '/api/refresh') {
    accountIndex = [];
    emailIndexByAccount = new Map();
    indexLoadedAt = 0;
    const accounts = await getAccounts();
    const indexed = await Promise.all(accounts.map((account) => getEmailIndex(account.id)));
    sendJson(res, 200, { ok: true, indexed: indexed.reduce((sum, emails) => sum + emails.length, 0) });
    return;
  }

  sendJson(res, 404, { error: 'API route not found' });
}

async function getAccounts() {
  if (accountIndex.length && Date.now() - indexLoadedAt < 10_000) {
    return accountIndex;
  }

  await fs.mkdir(EXPORT_DIR, { recursive: true });
  const entries = await fs.readdir(EXPORT_DIR, { withFileTypes: true });
  const rootFolders = entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'));
  const hasRootEmails = await hasEmailFolders(EXPORT_DIR, rootFolders);
  const accounts = [];

  if (hasRootEmails) {
    accounts.push({
      id: 'default',
      label: 'Default account',
      path: EXPORT_DIR,
      progress: await readProgress(EXPORT_DIR)
    });
  }

  for (const entry of rootFolders) {
    const accountPath = path.join(EXPORT_DIR, entry.name);
    const children = await fs.readdir(accountPath, { withFileTypes: true }).catch(() => []);
    if (await hasEmailFolders(accountPath, children)) {
      accounts.push({
        id: entry.name,
        label: labelForAccount(entry.name),
        path: accountPath,
        progress: await readProgress(accountPath)
      });
    }
  }

  accountIndex = accounts.length
    ? accounts
    : [{ id: 'default', label: 'Default account', path: EXPORT_DIR, progress: await readProgress(EXPORT_DIR) }];
  indexLoadedAt = Date.now();
  return accountIndex;
}

async function hasEmailFolders(root, entries) {
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (await filesExist([
      path.join(root, entry.name, 'metadata.json'),
      path.join(root, entry.name, 'email.html')
    ])) {
      return true;
    }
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

async function getEmailIndex(accountId = 'default') {
  const accounts = await getAccounts();
  const account = accounts.find((item) => item.id === accountId) || accounts[0];
  const cached = emailIndexByAccount.get(account.id);
  if (cached && Date.now() - cached.loadedAt < 10_000) {
    return cached.emails;
  }

  await fs.mkdir(account.path, { recursive: true });
  const entries = await fs.readdir(account.path, { withFileTypes: true });
  const folders = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  const emails = [];

  for (const dir of folders) {
    const metadataPath = path.join(account.path, dir, 'metadata.json');
    const htmlPath = path.join(account.path, dir, 'email.html');

    try {
      const [metadataRaw, htmlStat] = await Promise.all([
        fs.readFile(metadataPath, 'utf8'),
        fs.stat(htmlPath)
      ]);
      const metadata = JSON.parse(metadataRaw);
      const preview = firstPreview(metadata);
      const subject = metadata.subject || dir.replace(/^\d+-/, '') || '(No subject)';
      const participants = participantsFor(metadata);
      const attachments = Array.isArray(metadata.attachments) ? metadata.attachments : [];
      const assets = Array.isArray(metadata.assets) ? metadata.assets : [];
      const emailDate = await bestEmailDate(metadata, htmlStat, path.join(account.path, dir, 'email.eml'));

      emails.push({
        dir,
        number: leadingNumber(dir),
        subject,
        preview,
        participants,
        sourceUrl: metadata.sourceUrl || '',
        title: metadata.title || '',
        messageCount: metadata.messageCount || 0,
        attachmentCount: attachments.length,
        assetCount: assets.filter((asset) => asset && asset.ok).length,
        emailDate,
        exportedAt: metadata.exportedAt || htmlStat.mtime.toISOString(),
        categories: categoriesFor(metadata),
        metadata,
        searchText: normalize(`${subject} ${participants.join(' ')} ${preview} ${metadata.title || ''} ${(metadata.labels || []).join(' ')}`)
      });
    } catch {
      // Long downloads can leave a folder briefly incomplete; skip it until the next refresh.
    }
  }

  const sorted = emails.sort((a, b) => {
    const dateDiff = Date.parse(b.emailDate || '') - Date.parse(a.emailDate || '');
    if (Number.isFinite(dateDiff) && dateDiff !== 0) return dateDiff;
    return b.number - a.number || b.dir.localeCompare(a.dir);
  });
  emailIndexByAccount.set(account.id, { emails: sorted, loadedAt: Date.now() });
  return sorted;
}

async function handleArchiveFile(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const parts = url.pathname.split('/').filter(Boolean);
  const dir = decodeURIComponent(parts[1] || '');
  const rest = parts.slice(2).map(decodeURIComponent);

  if (!dir || !rest.length || rest.some((part) => part === '..')) {
    sendJson(res, 400, { error: 'Invalid archive path' });
    return;
  }

  const filePath = path.resolve(EXPORT_DIR, dir, ...rest);
  if (!filePath.startsWith(path.resolve(EXPORT_DIR, dir))) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }

  try {
    await fs.access(filePath);
    res.setHeader('Content-Type', contentType(filePath));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    createReadStream(filePath).pipe(res);
  } catch {
    sendJson(res, 404, { error: 'File not found' });
  }
}

async function handleArchiveAccountFile(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const parts = url.pathname.split('/').filter(Boolean);
  const accountId = decodeURIComponent(parts[1] || '');
  const dir = decodeURIComponent(parts[2] || '');
  const rest = parts.slice(3).map(decodeURIComponent);
  const account = await accountById(accountId);

  if (!account || !dir || !rest.length || rest.some((part) => part === '..')) {
    sendJson(res, 400, { error: 'Invalid archive path' });
    return;
  }

  const emailRoot = path.resolve(account.path, dir);
  const filePath = path.resolve(emailRoot, ...rest);
  if (!filePath.startsWith(emailRoot)) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }

  try {
    await fs.access(filePath);
    res.setHeader('Content-Type', contentType(filePath));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    createReadStream(filePath).pipe(res);
  } catch {
    sendJson(res, 404, { error: 'File not found' });
  }
}

function toListItem(email) {
  return {
    id: email.dir,
    subject: email.subject,
    preview: email.preview,
    participants: email.participants,
    messageCount: email.messageCount,
    attachmentCount: email.attachmentCount,
    assetCount: email.assetCount,
    emailDate: email.emailDate,
    exportedAt: email.exportedAt,
    categories: email.categories
  };
}

function toDetailItem(email, account) {
  const baseUrl = account.id === 'default'
    ? `/archive/${encodeURIComponent(email.dir)}`
    : `/archive-account/${encodeURIComponent(account.id)}/${encodeURIComponent(email.dir)}`;

  return {
    ...toListItem(email),
    title: email.title,
    sourceUrl: email.sourceUrl,
    htmlUrl: `${baseUrl}/email.html`,
    archiveUrl: baseUrl,
    assets: email.metadata.assets || [],
    attachments: email.metadata.attachments || [],
    messages: email.metadata.messages || []
  };
}

function toAccountItem(account) {
  return {
    id: account.id,
    label: account.label
  };
}

async function accountFromRequest(url) {
  const requested = url.searchParams.get('account') || 'default';
  return (await accountById(requested)) || (await getAccounts())[0];
}

async function accountById(id) {
  const accounts = await getAccounts();
  return accounts.find((account) => account.id === id);
}

function accountStats(account, emails) {
  const targetTotal =
    Number.parseInt(process.env.TOTAL_MAILS || '', 10) ||
    Number.parseInt(account.progress?.targetTotal || '', 10) ||
    exportedTargetFor(emails);
  const exportedTotal = emails.length;
  const progress = targetTotal > 0 ? Math.min(100, Math.round((exportedTotal / targetTotal) * 100)) : 0;

  return {
    accountId: account.id,
    accountLabel: account.label,
    exportedTotal,
    targetTotal,
    progress,
    eta: etaFor(account, emails, targetTotal),
    status: account.progress?.status || ''
  };
}

function exportedTargetFor(emails) {
  const highestIndex = emails.reduce((highest, email) => Math.max(highest, email.number || 0), 0);
  return Math.max(highestIndex, emails.length);
}

function etaFor(account, emails, targetTotal) {
  const progress = account.progress;
  if (progress?.processed > 0 && progress?.updatedAt && progress.status === 'running') {
    const updatedAt = Date.parse(progress.updatedAt);
    const remaining = Math.max(0, targetTotal - emails.length);
    const elapsedSinceStart = emails
      .map((email) => Date.parse(email.exportedAt))
      .filter((value) => Number.isFinite(value) && value <= updatedAt)
      .sort((a, b) => a - b);

    if (elapsedSinceStart.length >= 2) {
      const elapsed = updatedAt - elapsedSinceStart[0];
      const msPerEmail = elapsed / Math.max(1, progress.processed);
      return humanDuration(msPerEmail * remaining);
    }
  }

  if (emails.length < 2 || emails.length >= targetTotal) {
    return '';
  }

  const timestamps = emails
    .map((email) => Date.parse(email.exportedAt))
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);

  if (timestamps.length < 2) return '';

  const elapsed = timestamps[timestamps.length - 1] - timestamps[0];
  if (elapsed <= 0) return '';

  const msPerEmail = elapsed / Math.max(1, timestamps.length - 1);
  const remaining = Math.max(0, targetTotal - emails.length);
  return humanDuration(msPerEmail * remaining);
}

async function readProgress(root) {
  try {
    return JSON.parse(await fs.readFile(path.join(root, 'export-progress.json'), 'utf8'));
  } catch {
    return null;
  }
}

function humanDuration(ms) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return 'less than 1 min';
  if (minutes < 60) return `${minutes} min`;

  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} hr`;

  const days = Math.round(hours / 24);
  return `${days} days`;
}

async function streamAccountDownload(res, account) {
  const filename = `${sanitizeFilename(account.id)}-gmail-export.zip`;
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

  const zip = spawn('zip', ['-r', '-q', '-', '.'], {
    cwd: account.path,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  zip.stdout.pipe(res);
  zip.stderr.on('data', (chunk) => console.warn(String(chunk)));
  zip.on('error', (error) => {
    if (!res.headersSent) {
      sendJson(res, 500, { error: error.message || String(error) });
    } else {
      res.destroy(error);
    }
  });
}

function firstPreview(metadata) {
  const messages = Array.isArray(metadata.messages) ? metadata.messages : [];
  return messages.map((message) => message.preview).find(Boolean) || '';
}

async function bestEmailDate(metadata, htmlStat, emlPath) {
  const candidates = [
    metadata.emailDate,
    metadata.date,
    metadata.internalDate,
    metadata.sentAt,
    metadata.receivedAt
  ];

  for (const candidate of candidates) {
    const timestamp = Date.parse(candidate || '');
    if (Number.isFinite(timestamp)) {
      return new Date(timestamp).toISOString();
    }
  }

  const emlDate = await emailDateFromEml(emlPath);
  if (emlDate) return emlDate;

  const fallbackCandidates = [
    metadata.exportedAt,
    htmlStat.mtime.toISOString()
  ];

  for (const candidate of fallbackCandidates) {
    const timestamp = Date.parse(candidate || '');
    if (Number.isFinite(timestamp)) {
      return new Date(timestamp).toISOString();
    }
  }

  return htmlStat.mtime.toISOString();
}

async function emailDateFromEml(emlPath) {
  try {
    const raw = await fs.readFile(emlPath, 'utf8');
    const headerText = raw.replace(/\r\n/g, '\n').split('\n\n')[0] || '';
    const unfolded = headerText.replace(/\n[ \t]+/g, ' ');
    const line = unfolded.split('\n').find((item) => item.toLowerCase().startsWith('date:'));
    const timestamp = Date.parse(line ? line.slice(5).trim() : '');
    return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : '';
  } catch {
    return '';
  }
}

function categoryCounts(emails) {
  const counts = Object.fromEntries(MAIL_CATEGORIES.map((category) => [category.id, 0]));
  counts.all = emails.length;

  for (const email of emails) {
    for (const category of email.categories) {
      if (category !== 'all' && counts[category] !== undefined) {
        counts[category] += 1;
      }
    }
  }

  return MAIL_CATEGORIES.map((category) => ({
    ...category,
    count: counts[category.id] || 0
  }));
}

function categoriesFor(metadata) {
  const raw = [
    metadata.category,
    ...(Array.isArray(metadata.categories) ? metadata.categories : []),
    ...(Array.isArray(metadata.labels) ? metadata.labels : []),
    metadata.gmailQuery
  ].filter(Boolean);

  const categories = new Set(['all']);
  for (const value of raw) {
    const text = normalize(value);
    for (const category of MAIL_CATEGORIES) {
      if (category.id !== 'all' && (
        text === category.id ||
        text.includes(`in:${category.id}`) ||
        text.includes(`label:${category.id}`)
      )) {
        categories.add(category.id);
      }
    }
  }

  return [...categories];
}

function participantsFor(metadata) {
  const messages = Array.isArray(metadata.messages) ? metadata.messages : [];
  return [...new Set(messages.map((message) => message.fromOrTo).filter(Boolean))].slice(0, 4);
}

function leadingNumber(dir) {
  const match = dir.match(/(\d+)/);
  return match ? Number.parseInt(match[1], 10) : Number.MAX_SAFE_INTEGER;
}

function normalize(value) {
  return String(value).toLowerCase().replace(/\s+/g, ' ').trim();
}

function normalizeCategory(value) {
  const normalized = normalize(value).replace(/[^a-z]/g, '');
  return MAIL_CATEGORIES.some((category) => category.id === normalized) ? normalized : 'all';
}

function labelForAccount(value) {
  return value
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function sanitizeFilename(value) {
  return String(value).replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_').slice(0, 180) || 'gmail-export';
}

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function contentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.html') return 'text/html; charset=utf-8';
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.pdf') return 'application/pdf';
  return 'application/octet-stream';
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
