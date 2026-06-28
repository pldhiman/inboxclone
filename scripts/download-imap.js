const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const tls = require('node:tls');

const ROOT = path.resolve(__dirname, '..');
loadEnv(path.join(ROOT, '.env'));

const ACCOUNT_ID = sanitizeAccountId(process.env.ACCOUNT_ID || '');
const EXPORT_ROOT = path.resolve(ROOT, process.env.EXPORT_DIR || 'exports');
const EXPORT_DIR = ACCOUNT_ID ? path.join(EXPORT_ROOT, ACCOUNT_ID) : EXPORT_ROOT;
const MAX_EMAILS = Number.parseInt(process.env.MAX_EMAILS || '10', 10);
const GMAIL_QUERY = process.env.GMAIL_QUERY || 'in:anywhere';
const IMAP_HOST = process.env.IMAP_HOST || 'imap.gmail.com';
const IMAP_PORT = Number.parseInt(process.env.IMAP_PORT || '993', 10);
const IMAP_USER = process.env.IMAP_USER || process.env.GMAIL_EMAIL || '';
const IMAP_PASSWORD = process.env.IMAP_PASSWORD || process.env.GMAIL_APP_PASSWORD || '';
const IMAP_TIMEOUT_MS = Number.parseInt(process.env.IMAP_TIMEOUT_MS || '30000', 10);
const IMAP_ALL_MAILBOX = process.env.IMAP_ALL_MAILBOX || '[Gmail]/All Mail';
const CATEGORY_MAILBOXES = {
  inbox: process.env.IMAP_INBOX_MAILBOX || 'INBOX',
  sent: process.env.IMAP_SENT_MAILBOX || '[Gmail]/Sent Mail',
  drafts: process.env.IMAP_DRAFTS_MAILBOX || '[Gmail]/Drafts',
  spam: process.env.IMAP_SPAM_MAILBOX || '[Gmail]/Spam',
  trash: process.env.IMAP_TRASH_MAILBOX || '[Gmail]/Trash'
};
const DOWNLOAD_CATEGORIES = parseCategories(process.env.DOWNLOAD_CATEGORIES || '');

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

async function main() {
  if (!IMAP_USER || !IMAP_PASSWORD) {
    throw new Error('Set IMAP_USER and IMAP_PASSWORD in .env or the shell. For Gmail, use an app password.');
  }

  await fs.mkdir(EXPORT_DIR, { recursive: true });
  const client = new ImapClient({ host: IMAP_HOST, port: IMAP_PORT, timeoutMs: IMAP_TIMEOUT_MS });

  try {
    console.log(`Connecting to ${IMAP_HOST}:${IMAP_PORT} as ${IMAP_USER}.`);
    await client.connect();
    console.log('Connected to IMAP server.');
    await client.login(IMAP_USER, IMAP_PASSWORD);
    console.log('IMAP login successful.');

    const runs = DOWNLOAD_CATEGORIES.length
      ? DOWNLOAD_CATEGORIES.map((category) => ({ category, mailbox: CATEGORY_MAILBOXES[category], query: `in:${category}` }))
      : [{ category: 'all', mailbox: 'INBOX', query: GMAIL_QUERY, rawSearch: GMAIL_QUERY }];

    for (const run of runs) {
      await runMailboxExport(client, run);
    }
  } finally {
    await client.logout().catch(() => {});
  }
}

async function runMailboxExport(client, run) {
  console.log(`Starting IMAP ${run.category} export.`);
  await writeProgress({ ...run, processed: 0, exported: 0, skipped: 0, status: 'running' });

  if (run.rawSearch) {
    console.log(`Selecting ${IMAP_ALL_MAILBOX} for raw Gmail search.`);
    await client.selectMailbox(IMAP_ALL_MAILBOX).catch(() => client.selectMailbox('INBOX'));
  } else {
    console.log(`Selecting ${run.mailbox}.`);
    await client.selectMailbox(run.mailbox);
  }

  const uids = run.rawSearch
    ? await client.uidSearchXGmRaw(run.rawSearch)
    : await client.uidSearchAll();
  console.log(`Found ${uids.length} messages in ${run.category}.`);
  const selectedUids = uids.slice(-MAX_EMAILS).reverse();

  let processed = 0;
  let exported = 0;
  let skipped = 0;

  for (const uid of selectedUids) {
    processed += 1;

    try {
      if (await exportExists(uid, run.category)) {
        console.log(`Skipping ${run.category} UID ${uid}; already downloaded. Processed ${processed}/${selectedUids.length}.`);
        continue;
      }

      const raw = await client.uidFetchRfc822(uid);
      await exportRawEmail(raw, uid, run);
      exported += 1;
      console.log(`Exported ${run.category} UID ${uid}. Processed ${processed}/${selectedUids.length}.`);
    } catch (error) {
      skipped += 1;
      console.warn(`Skipped ${run.category} UID ${uid}: ${errorMessage(error)}`);
      await logSkippedEmail({ ...run, uid, processed, reason: errorMessage(error) });
    }

    await writeProgress({ ...run, processed, exported, skipped, status: 'running' });
  }

  await writeProgress({ ...run, processed, exported, skipped, status: 'complete' });
  console.log(`Done with IMAP ${run.category}. Processed ${processed}, exported ${exported}, skipped ${skipped}.`);
}

async function exportRawEmail(raw, uid, run) {
  const parsed = parseEmail(raw);
  const dirname = `${dirPrefix(uid, run.category)}-${slugify(parsed.subject || 'gmail-message')}`;
  const outDir = path.join(EXPORT_DIR, dirname);
  const attachmentsDir = path.join(outDir, 'attachments');
  await fs.mkdir(attachmentsDir, { recursive: true });

  const attachments = [];
  for (const [index, attachment] of parsed.attachments.entries()) {
    const filename = sanitizeFilename(attachment.filename || `attachment-${index + 1}`);
    const filePath = uniquePath(attachmentsDir, filename);
    await fs.writeFile(filePath, attachment.content);
    attachments.push(path.join('attachments', path.basename(filePath)));
  }

  const html = parsed.html || textToHtml(parsed.text || '');
  await fs.writeFile(path.join(outDir, 'email.html'), html, 'utf8');
  await fs.writeFile(path.join(outDir, 'email.eml'), raw, 'utf8');
  await fs.writeFile(
    path.join(outDir, 'metadata.json'),
    JSON.stringify({
      accountId: ACCOUNT_ID || 'default',
      driver: 'imap',
      imapUid: uid,
      category: run.category,
      categories: run.category === 'all' ? ['all'] : ['all', run.category],
      gmailQuery: run.query,
      subject: parsed.subject,
      title: parsed.subject,
      date: parsed.date,
      emailDate: parsed.emailDate,
      sourceUrl: '',
      messageCount: 1,
      attachments,
      assets: [],
      exportedAt: new Date().toISOString(),
      messages: [{
        fromOrTo: parsed.from || parsed.to || '',
        preview: parsed.preview
      }]
    }, null, 2),
    'utf8'
  );
}

class ImapClient {
  constructor({ host, port, timeoutMs }) {
    this.host = host;
    this.port = port;
    this.timeoutMs = timeoutMs;
    this.tagId = 0;
    this.buffer = Buffer.alloc(0);
  }

  connect() {
    return new Promise((resolve, reject) => {
      let settled = false;
      let wait;
      const timer = setTimeout(() => {
        finish(reject, new Error(`Timed out waiting for IMAP greeting from ${this.host}:${this.port}`));
      }, this.timeoutMs);

      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (wait) clearInterval(wait);
        this.socket.removeListener('error', onError);
        callback(value);
      };

      const onError = (error) => finish(reject, error);

      this.socket = tls.connect({ host: this.host, port: this.port, servername: this.host }, () => {});
      this.socket.setTimeout(this.timeoutMs);
      this.socket.once('error', onError);
      this.socket.once('timeout', () => finish(reject, new Error(`IMAP connection timed out after ${this.timeoutMs}ms`)));
      this.socket.on('data', (chunk) => {
        this.buffer = Buffer.concat([this.buffer, chunk]);
      });

      wait = setInterval(() => {
        const text = this.buffer.toString('utf8');
        const lineEnd = text.indexOf('\r\n');
        if (lineEnd !== -1) {
          this.buffer = Buffer.from(text.slice(lineEnd + 2), 'utf8');
          finish(resolve);
        }
      }, 20);
    });
  }

  login(user, password) {
    return this.command(`LOGIN ${quote(user)} ${quote(password)}`);
  }

  logout() {
    return this.command('LOGOUT');
  }

  selectMailbox(mailbox) {
    return this.command(`SELECT ${quote(mailbox)}`);
  }

  async uidSearchAll() {
    const response = await this.command('UID SEARCH ALL');
    return parseSearchUids(response);
  }

  async uidSearchXGmRaw(query) {
    const response = await this.command(`UID SEARCH X-GM-RAW ${quote(query)}`);
    return parseSearchUids(response);
  }

  async uidFetchRfc822(uid) {
    const tag = this.nextTag();
    this.socket.write(`${tag} UID FETCH ${uid} (RFC822)\r\n`);
    const chunks = [];

    while (true) {
      await this.waitForData();
      const literal = this.readLiteral();
      if (literal) {
        chunks.push(literal);
        continue;
      }

      const text = this.buffer.toString('utf8');
      const endIndex = text.indexOf(`${tag} OK`);
      const noIndex = text.indexOf(`${tag} NO`);
      const badIndex = text.indexOf(`${tag} BAD`);

      if (endIndex !== -1) {
        this.consumeThroughLine(endIndex);
        return Buffer.concat(chunks).toString('utf8');
      }

      if (noIndex !== -1 || badIndex !== -1) {
        throw new Error(`IMAP FETCH failed for UID ${uid}`);
      }

      await this.waitForFreshData();
    }
  }

  async command(command) {
    const tag = this.nextTag();
    this.socket.write(`${tag} ${command}\r\n`);

    while (true) {
      await this.waitForData();
      const text = this.buffer.toString('utf8');
      const ok = text.indexOf(`${tag} OK`);
      const no = text.indexOf(`${tag} NO`);
      const bad = text.indexOf(`${tag} BAD`);

      if (ok !== -1) {
        const response = text.slice(0, text.indexOf('\r\n', ok) + 2);
        this.buffer = Buffer.from(text.slice(response.length), 'utf8');
        return response;
      }

      if (no !== -1 || bad !== -1) {
        throw new Error(`IMAP command failed: ${command}`);
      }

      await this.waitForFreshData();
    }
  }

  nextTag() {
    this.tagId += 1;
    return `A${String(this.tagId).padStart(4, '0')}`;
  }

  waitForData() {
    if (this.buffer.length) return Promise.resolve();
    return this.waitForFreshData();
  }

  waitForFreshData() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`IMAP read timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);
      const onData = () => {
        cleanup();
        resolve();
      };
      const onError = (error) => {
        cleanup();
        reject(error);
      };
      const cleanup = () => {
        clearTimeout(timer);
        this.socket.removeListener('data', onData);
        this.socket.removeListener('error', onError);
      };

      this.socket.once('data', onData);
      this.socket.once('error', onError);
    });
  }

  readLiteral() {
    const marker = this.buffer.indexOf(Buffer.from('}\r\n'));
    if (marker === -1) return null;

    const prefix = this.buffer.slice(0, marker + 3).toString('utf8');
    const match = prefix.match(/\{(\d+)\}\r\n$/);
    if (!match) return null;

    const size = Number.parseInt(match[1], 10);
    const start = marker + 3;
    if (this.buffer.length < start + size) return null;

    const literal = this.buffer.slice(start, start + size);
    this.buffer = this.buffer.slice(start + size);
    return literal;
  }

  consumeThroughLine(index) {
    const text = this.buffer.toString('utf8');
    const lineEnd = text.indexOf('\r\n', index);
    const end = lineEnd === -1 ? text.length : lineEnd + 2;
    this.buffer = Buffer.from(text.slice(end), 'utf8');
  }
}

function parseEmail(raw) {
  const normalized = raw.replace(/\r\n/g, '\n');
  const splitIndex = normalized.indexOf('\n\n');
  const headerText = splitIndex === -1 ? normalized : normalized.slice(0, splitIndex);
  const body = splitIndex === -1 ? '' : normalized.slice(splitIndex + 2);
  const headers = parseHeaders(headerText);
  const contentType = headers['content-type'] || 'text/plain';
  const parts = parseMimeParts(body, contentType);
  const htmlPart = parts.find((part) => part.contentType.includes('text/html'));
  const textPart = parts.find((part) => part.contentType.includes('text/plain'));
  const attachments = parts.filter((part) => part.filename);
  const text = decodePart(textPart);
  const html = decodePart(htmlPart);

  return {
    subject: decodeHeader(headers.subject || ''),
    from: decodeHeader(headers.from || ''),
    to: decodeHeader(headers.to || ''),
    date: headers.date || '',
    emailDate: parseEmailDate(headers.date),
    text,
    html,
    attachments: attachments.map((part) => ({
      filename: decodeHeader(part.filename),
      content: decodePartBuffer(part)
    })),
    preview: cleanText(stripHtml(text || html || '')).slice(0, 500)
  };
}

function parseEmailDate(value) {
  const timestamp = Date.parse(value || '');
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : '';
}

function parseMimeParts(body, contentType) {
  const boundary = parameter(contentType, 'boundary');
  if (!boundary) {
    return [{ headers: {}, contentType: cleanText(contentType).toLowerCase(), body }];
  }

  const chunks = body.split(`--${boundary}`).slice(1).filter((chunk) => !chunk.startsWith('--'));
  const parts = [];

  for (const chunk of chunks) {
    const part = chunk.replace(/^\n|\n$/g, '');
    const splitIndex = part.indexOf('\n\n');
    if (splitIndex === -1) continue;
    const headers = parseHeaders(part.slice(0, splitIndex));
    const partBody = part.slice(splitIndex + 2);
    const partType = headers['content-type'] || 'text/plain';
    const filename = parameter(headers['content-disposition'] || '', 'filename') || parameter(partType, 'name');

    if (partType.toLowerCase().startsWith('multipart/')) {
      parts.push(...parseMimeParts(partBody, partType));
    } else {
      parts.push({
        headers,
        contentType: partType.toLowerCase(),
        filename,
        body: partBody
      });
    }
  }

  return parts;
}

function decodePartBuffer(part) {
  if (!part) return Buffer.alloc(0);
  const encoding = (part.headers?.['content-transfer-encoding'] || '').toLowerCase();
  const body = part.body.replace(/\n$/, '');

  if (encoding === 'base64') {
    return Buffer.from(body.replace(/\s+/g, ''), 'base64');
  }

  if (encoding === 'quoted-printable') {
    return Buffer.from(decodeQuotedPrintable(body), 'binary');
  }

  return Buffer.from(body, 'binary');
}

function parseHeaders(text) {
  const headers = {};
  const unfolded = text.replace(/\n[ \t]+/g, ' ');
  for (const line of unfolded.split('\n')) {
    const index = line.indexOf(':');
    if (index === -1) continue;
    headers[line.slice(0, index).trim().toLowerCase()] = line.slice(index + 1).trim();
  }
  return headers;
}

function decodePart(part) {
  if (!part) return '';
  const encoding = (part.headers?.['content-transfer-encoding'] || '').toLowerCase();
  const body = part.body.replace(/\n$/, '');

  if (encoding === 'base64') {
    return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
  }

  if (encoding === 'quoted-printable') {
    return decodeQuotedPrintable(body);
  }

  return body;
}

function decodeHeader(value) {
  return String(value).replace(/=\?([^?]+)\?([BQ])\?([^?]+)\?=/gi, (_match, charset, encoding, text) => {
    const buffer = encoding.toUpperCase() === 'B'
      ? Buffer.from(text, 'base64')
      : Buffer.from(text.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (_m, hex) => String.fromCharCode(Number.parseInt(hex, 16))), 'binary');
    return buffer.toString(charset.toLowerCase() === 'iso-8859-1' ? 'latin1' : 'utf8');
  });
}

function decodeQuotedPrintable(value) {
  return value
    .replace(/=\n/g, '')
    .replace(/=([0-9A-F]{2})/gi, (_match, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
}

function parameter(value, name) {
  const match = String(value).match(new RegExp(`${name}="?([^";]+)"?`, 'i'));
  return match ? match[1] : '';
}

function textToHtml(value) {
  return `<!doctype html><html><head><meta charset="utf-8"></head><body><pre>${escapeHtml(value)}</pre></body></html>`;
}

function stripHtml(value) {
  return String(value).replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ');
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[char]));
}

function parseSearchUids(response) {
  const line = response.split(/\r?\n/).find((item) => item.startsWith('* SEARCH')) || '';
  return line.replace('* SEARCH', '').trim().split(/\s+/).filter(Boolean).map(Number).filter(Number.isFinite);
}

async function exportExists(uid, category) {
  const prefix = `${dirPrefix(uid, category)}-`;
  const entries = await fs.readdir(EXPORT_DIR, { withFileTypes: true }).catch(() => []);
  return entries.some((entry) => entry.isDirectory() && entry.name.startsWith(prefix));
}

function dirPrefix(uid, category) {
  return category === 'all' ? `imap-${uid}` : `${category}-imap-${uid}`;
}

async function logSkippedEmail(entry) {
  const logPath = path.join(EXPORT_DIR, 'skipped-emails.jsonl');
  await fs.appendFile(logPath, `${JSON.stringify({ ...entry, skippedAt: new Date().toISOString() })}\n`);
}

async function writeProgress({ category, query, processed, exported, skipped, status }) {
  await fs.writeFile(
    path.join(EXPORT_DIR, 'export-progress.json'),
    JSON.stringify({
      accountId: ACCOUNT_ID || 'default',
      driver: 'imap',
      category,
      query,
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

function quote(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function cleanText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function slugify(value) {
  const slug = cleanText(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return slug || 'gmail-message';
}

function sanitizeFilename(value) {
  return cleanText(value).replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_').slice(0, 180) || 'attachment';
}

function sanitizeAccountId(value) {
  return cleanText(value)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function uniquePath(dir, filename) {
  const parsed = path.parse(filename);
  let candidate = path.join(dir, filename);
  let suffix = 1;

  while (fsSync.existsSync(candidate)) {
    candidate = path.join(dir, `${parsed.name}-${suffix}${parsed.ext}`);
    suffix += 1;
  }

  return candidate;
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
    ? Object.keys(CATEGORY_MAILBOXES)
    : value.split(',');

  return [...new Set(requested
    .map((item) => aliases[item.trim().toLowerCase()])
    .filter(Boolean))];
}

function errorMessage(error) {
  return error && error.message ? error.message : String(error);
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
