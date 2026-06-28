import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Archive,
  FileText,
  ArrowLeft,
  ArrowRight,
  Download,
  ExternalLink,
  File,
  HelpCircle,
  Inbox,
  Loader2,
  Mail,
  Menu,
  Paperclip,
  RefreshCw,
  Search,
  Send,
  Settings,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  UserRound
} from 'lucide-react';
import './styles.css';

const PAGE_SIZE = 50;
const CATEGORY_ICONS = {
  all: Inbox,
  inbox: Inbox,
  sent: Send,
  drafts: FileText,
  spam: ShieldAlert,
  trash: Trash2
};

function App() {
  const [accounts, setAccounts] = useState([]);
  const [selectedAccount, setSelectedAccount] = useState('default');
  const [emails, setEmails] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [selectedEmail, setSelectedEmail] = useState(null);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [exportedTotal, setExportedTotal] = useState(0);
  const [stats, setStats] = useState(null);
  const [categories, setCategories] = useState([]);
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [paneWidths, setPaneWidths] = useState({ sidebar: 248, list: 560 });
  const [dragState, setDragState] = useState(null);

  useEffect(() => {
    fetch('/api/accounts')
      .then((response) => response.json())
      .then((data) => {
        const nextAccounts = data.accounts || [];
        setAccounts(nextAccounts);
        if (nextAccounts[0] && !nextAccounts.some((account) => account.id === selectedAccount)) {
          setSelectedAccount(nextAccounts[0].id);
        }
      })
      .catch((error) => console.error(error));
  }, []);

  useEffect(() => {
    const id = window.setTimeout(() => {
      setDebouncedQuery(query);
      setPage(1);
    }, 180);
    return () => window.clearTimeout(id);
  }, [query]);

  useEffect(() => {
    const controller = new AbortController();
    setLoadingList(true);

    const params = new URLSearchParams({
      account: selectedAccount,
      category: selectedCategory,
      q: debouncedQuery,
      page: String(page),
      pageSize: String(PAGE_SIZE)
    });

    fetch(`/api/emails?${params.toString()}`, { signal: controller.signal })
      .then((response) => response.json())
      .then((data) => {
        setEmails(data.emails || []);
        setTotal(data.total || 0);
        setExportedTotal(data.exportedTotal || 0);
        setStats(data.stats || null);
        setCategories(data.categories || []);
        if (!data.emails?.some((email) => email.id === selectedId)) {
          setSelectedId(data.emails?.[0]?.id || null);
        }
      })
      .catch((error) => {
        if (error.name !== 'AbortError') console.error(error);
      })
      .finally(() => setLoadingList(false));

    return () => controller.abort();
  }, [debouncedQuery, page, selectedAccount, selectedCategory, refreshKey]);

  useEffect(() => {
    setPage(1);
    setSelectedId(null);
    setSelectedEmail(null);
  }, [selectedAccount, selectedCategory]);

  useEffect(() => {
    if (!selectedId) return;
    const controller = new AbortController();
    setLoadingDetail(true);

    fetch(`/api/emails/${encodeURIComponent(selectedId)}?account=${encodeURIComponent(selectedAccount)}`, {
      signal: controller.signal
    })
      .then((response) => response.json())
      .then((data) => setSelectedEmail(data))
      .catch((error) => {
        if (error.name !== 'AbortError') console.error(error);
      })
      .finally(() => setLoadingDetail(false));

    return () => controller.abort();
  }, [selectedId, selectedAccount]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentAccount = accounts.find((account) => account.id === selectedAccount);
  const progress = stats?.progress || 0;
  const pageStart = total === 0 ? 0 : ((page - 1) * PAGE_SIZE) + 1;
  const pageEnd = Math.min(total, page * PAGE_SIZE);
  const downloadUrl = `/api/download?account=${encodeURIComponent(selectedAccount)}`;

  useEffect(() => {
    if (!dragState) return;

    function handlePointerMove(event) {
      const delta = event.clientX - dragState.startX;
      setPaneWidths(() => {
        if (dragState.rail === 'sidebar') {
          return {
            sidebar: clamp(dragState.startSidebar + delta, 72, 360),
            list: dragState.startList
          };
        }

        return {
          sidebar: dragState.startSidebar,
          list: clamp(dragState.startList + delta, 320, 820)
        };
      });
    }

    function handlePointerUp() {
      setDragState(null);
    }

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    document.body.classList.add('resizing-panes');

    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      document.body.classList.remove('resizing-panes');
    };
  }, [dragState]);

  const gridTemplateColumns = `${paneWidths.sidebar}px 8px ${paneWidths.list}px 8px minmax(420px, 1fr)`;

  return (
    <main
      className="app-shell"
      style={{ gridTemplateColumns }}
    >
      <header className="app-topbar">
        <div className="topbar-brand">
          <button className="topbar-icon" type="button" aria-label="Menu">
            <Menu size={22} />
          </button>
          <div className="app-logo">
            <Mail size={28} />
          </div>
          <span>InboxClone</span>
        </div>

        <div className="topbar-search">
          <Search size={22} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search mail"
            aria-label="Search mail"
          />
          <SlidersHorizontal size={22} />
        </div>

        <div className="topbar-actions">
          <span className="status-pill"><span /> Active</span>
          <button className="topbar-icon" type="button" aria-label="Help">
            <HelpCircle size={21} />
          </button>
          <button className="topbar-icon" type="button" aria-label="Settings">
            <Settings size={21} />
          </button>
          <button className="topbar-icon brand-spark" type="button" aria-label="InboxClone">
            <Sparkles size={21} />
          </button>
        </div>
      </header>

      <aside className="sidebar">
        <button className="compose-button" type="button">
          <FileText size={22} />
          Compose
        </button>

        <label className="account-switcher">
          <span><UserRound size={15} /> Account</span>
          <select
            value={selectedAccount}
            onChange={(event) => setSelectedAccount(event.target.value)}
            aria-label="Switch account"
          >
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>{account.label}</option>
            ))}
          </select>
        </label>

        <nav className="nav-list" aria-label="Mailbox folders">
          {(categories.length ? categories : [{ id: 'all', label: 'All mail', count: exportedTotal }]).map((category) => {
            const Icon = CATEGORY_ICONS[category.id] || Archive;
            return (
              <button
                className={`nav-item ${selectedCategory === category.id ? 'active' : ''}`}
                key={category.id}
                onClick={() => setSelectedCategory(category.id)}
                type="button"
              >
                <Icon size={18} />
                <span>{category.label}</span>
                <strong>{category.count.toLocaleString()}</strong>
              </button>
            );
          })}
        </nav>

        <div className="progress-card">
          <div className="progress-label">
            <span>{exportedTotal.toLocaleString()} indexed</span>
            <strong>{progress}%</strong>
          </div>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${progress}%` }} />
          </div>
          <div className="progress-detail">
            <span>{stats?.exportedTotal?.toLocaleString() || 0} of {stats?.targetTotal?.toLocaleString() || exportedTotal.toLocaleString()}</span>
            <span>{stats?.eta ? `${stats.eta} left` : 'ETA unavailable'}</span>
          </div>
        </div>

        <a className="download-button" href={downloadUrl}>
          <Download size={16} />
          Download archive
        </a>
      </aside>

      <div
        aria-label="Resize sidebar"
        className="split-rail"
        onPointerDown={(event) => startDrag(event, 'sidebar')}
        role="separator"
        title="Drag to resize sidebar"
      />

      <section className="mail-list-panel">
        <header className="toolbar">
          <label className="select-mail">
            <input type="checkbox" aria-label="Select all mail" />
          </label>
          <button className="icon-button" onClick={refreshIndex} title="Refresh" type="button">
            <RefreshCw size={18} />
          </button>
          <button className="icon-button" title="More" type="button">
            <SlidersHorizontal size={18} />
          </button>
          <div className="toolbar-spacer" />
          <span className="range-text">{pageStart.toLocaleString()}-{pageEnd.toLocaleString()} of {total.toLocaleString()}</span>
        </header>

        <div className="list-meta">
          <span>{currentAccount?.label || 'Account'} · {selectedCategoryLabel(categories, selectedCategory)}</span>
          <span>{total.toLocaleString()} conversations</span>
        </div>

        <div className="message-list">
          {loadingList ? (
            <EmptyState icon={<Loader2 className="spin" size={24} />} title="Indexing exports" />
          ) : emails.length ? (
            emails.map((email) => (
              <button
                className={`message-row ${selectedId === email.id ? 'selected' : ''}`}
                key={email.id}
                onClick={() => setSelectedId(email.id)}
                type="button"
              >
                <div className="message-sender">
                  {email.participants?.[0] || 'Unknown'}
                </div>
                <div className="message-copy">
                  <div className="message-subject">{email.subject || '(No subject)'}</div>
                  <div className="message-preview">{email.preview || 'No preview available'}</div>
                </div>
                <div className="message-meta">
                  {email.attachmentCount > 0 && <Paperclip size={15} />}
                  <span>{formatDate(email.emailDate || email.exportedAt)}</span>
                </div>
              </button>
            ))
          ) : (
            <EmptyState icon={<Search size={24} />} title="No exported mail found" />
          )}
        </div>

        <footer className="pager">
          <button disabled={page <= 1} onClick={() => setPage((value) => value - 1)} type="button">
            <ArrowLeft size={16} />
            Previous
          </button>
          <div className="page-jump">
            <span>Page</span>
            <input
              aria-label="Page number"
              min="1"
              max={totalPages}
              onChange={(event) => {
                const value = Number.parseInt(event.target.value, 10);
                if (Number.isFinite(value)) {
                  setPage(Math.min(totalPages, Math.max(1, value)));
                }
              }}
              type="number"
              value={page}
            />
            <span>of {totalPages.toLocaleString()}</span>
          </div>
          <button disabled={page >= totalPages} onClick={() => setPage((value) => value + 1)} type="button">
            Next
            <ArrowRight size={16} />
          </button>
        </footer>
      </section>

      <div
        aria-label="Resize message list"
        className="split-rail"
        onPointerDown={(event) => startDrag(event, 'list')}
        role="separator"
        title="Drag to resize message list"
      />

      <section className="reader-panel">
        {loadingDetail ? (
          <EmptyState icon={<Loader2 className="spin" size={24} />} title="Opening email" />
        ) : selectedEmail ? (
          <EmailReader email={selectedEmail} />
        ) : (
          <EmptyState icon={<Mail size={24} />} title="Select an email" />
        )}
      </section>
    </main>
  );

  function refreshIndex() {
    fetch('/api/refresh')
      .then(() => {
        setPage(1);
        setDebouncedQuery(query);
        setRefreshKey((value) => value + 1);
      })
      .catch((error) => console.error(error));
  }

  function startDrag(event, rail) {
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDragState({
      rail,
      startX: event.clientX,
      startSidebar: paneWidths.sidebar,
      startList: paneWidths.list
    });
  }
}

function EmailReader({ email }) {
  const messages = email.messages?.length ? email.messages : [{ fromOrTo: email.participants?.[0] || '', preview: email.preview }];
  const savedAssets = (email.assets || []).filter((asset) => asset?.ok && asset.file);

  return (
    <>
      <header className="reader-header">
        <div>
          <h2>{email.subject || '(No subject)'}</h2>
          <p>{email.participants?.join(', ') || email.title}</p>
        </div>
        <div className="reader-actions">
          {email.sourceUrl && (
            <a className="icon-button" href={email.sourceUrl} target="_blank" rel="noreferrer" title="Open in Gmail">
              <ExternalLink size={18} />
            </a>
          )}
          <a className="icon-button" href={email.htmlUrl} target="_blank" rel="noreferrer" title="Open raw HTML">
            <File size={18} />
          </a>
          <a className="icon-button" href={`${email.archiveUrl}/metadata.json`} target="_blank" rel="noreferrer" title="Download metadata">
            <Download size={18} />
          </a>
        </div>
      </header>

      {(email.attachmentCount > 0 || email.assetCount > 0) && (
        <div className="asset-strip">
          <span><Paperclip size={15} /> {email.attachmentCount} attachments</span>
          <span><Download size={15} /> {email.assetCount} saved assets</span>
        </div>
      )}

      {email.attachments?.length > 0 && (
        <div className="attachment-list">
          {email.attachments.map((attachment, index) => (
            <a
              href={`${email.archiveUrl}/${attachment.split('/').map(encodeURIComponent).join('/')}`}
              key={`${attachment}-${index}`}
              rel="noreferrer"
              target="_blank"
            >
              <Paperclip size={14} />
              {attachment.split('/').pop()}
            </a>
          ))}
        </div>
      )}

      <div className="formatted-email">
        <div className="conversation-summary">
          <span>{messages.length.toLocaleString()} message{messages.length === 1 ? '' : 's'}</span>
          <span>{formatDate(email.emailDate || email.exportedAt)}</span>
        </div>

        <div className="conversation-list">
          {messages.map((message, index) => (
            <article className="conversation-message" key={`${message.fromOrTo || 'message'}-${index}`}>
              <header>
                <strong>{message.fromOrTo || email.participants?.[0] || 'Unknown sender'}</strong>
                <span>Message {index + 1}</span>
              </header>
              <p>{cleanPreview(message.preview || email.preview || 'No preview available')}</p>
            </article>
          ))}
        </div>

        {savedAssets.length > 0 && (
          <section className="saved-assets" aria-label="Saved assets">
            <h3>Saved assets</h3>
            <div>
              {savedAssets.map((asset, index) => (
                <a
                  href={`${email.archiveUrl}/${asset.file.split('/').map(encodeURIComponent).join('/')}`}
                  key={`${asset.file}-${index}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {asset.file.split('/').pop()}
                </a>
              ))}
            </div>
          </section>
        )}
      </div>
    </>
  );
}

function EmptyState({ icon, title }) {
  return (
    <div className="empty-state">
      {icon}
      <span>{title}</span>
    </div>
  );
}

function formatDate(value) {
  if (!value) return '';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  }).format(new Date(value));
}

function cleanPreview(value) {
  return String(value || '')
    .replace(/\b(Add reaction|Reply|More)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function selectedCategoryLabel(categories, selectedCategory) {
  return categories.find((category) => category.id === selectedCategory)?.label || 'All mail';
}

createRoot(document.getElementById('root')).render(<App />);
