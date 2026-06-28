# InboxClone

Gmail email downloader, Gmail backup tool, IMAP email exporter, and local Gmail archive viewer for Windows and Mac.

InboxClone is a local Gmail backup and viewer. It downloads your Gmail messages to your computer and lets you open, search, filter, and read them in a Gmail-like screen.

It is designed for normal users, not only developers. You run one command, keep the browser open, and InboxClone saves your emails locally.

> InboxClone is not an official Google product. For legal or complete account archives, Google Takeout is still recommended.

## Setup Index

Follow these steps in order:

1. [Install Node.js](#step-1-install-nodejs)
2. [Download InboxClone](#step-2-download-inboxclone)
3. [Install InboxClone](#step-3-install-inboxclone)
4. [Enable IMAP in Gmail](#step-4-enable-imap-in-gmail)
5. [Create a Google App Password](#step-5-create-a-google-app-password)
6. [Create Your Settings File](#step-6-create-your-settings-file)
7. [Test With 10 Emails](#step-7-test-with-10-emails)
8. [Download All Emails](#step-8-download-all-emails)

More sections:

- [Download Gmail Categories](#download-gmail-categories)
- [Where Emails Are Saved](#where-emails-are-saved)
- [Using the Viewer](#using-the-viewer)
- [Multiple Gmail Accounts](#multiple-gmail-accounts)
- [Optional Browser Download Mode](#optional-browser-download-mode)
- [Common Problems](#common-problems)
- [Useful Commands](#useful-commands)
- [Privacy](#privacy)

## What You Can Do

- Download Gmail emails to your computer.
- View emails in a Gmail-like interface.
- Search exported emails.
- Open email conversations.
- See folders/categories like All Mail, Inbox, Sent, Drafts, Spam, and Trash.
- See download progress, percentage, and approximate remaining time.
- Switch between multiple Gmail accounts.
- Download the local archive as a `.zip`.
- Save original IMAP email files as `.eml`.
- Save attachments when available.
- Use fast IMAP download by default.
- Optionally use the slower Playwright browser downloader if IMAP is not available.

## Screenshots

![InboxClone inbox](screenshots/inbox.jpeg)


## Before You Start

You need:

- A Gmail account.
- IMAP enabled in Gmail.
- A Google App Password.
- Node.js installed on your computer.

Do not use your normal Gmail password. Gmail IMAP needs an App Password.

## Step 1: Install Node.js

### Windows

1. Open `https://nodejs.org`
2. Download the **LTS** version.
3. Run the installer.
4. Keep clicking **Next** and finish installation.
5. Open **Command Prompt** or **PowerShell**.
6. Check Node is installed:

```bash
node -v
npm -v
```

### Mac

1. Open `https://nodejs.org`
2. Download the **LTS** version for macOS.
3. Run the installer.
4. Open **Terminal**.
5. Check Node is installed:

```bash
node -v
npm -v
```

If both commands show version numbers, Node.js is ready.

## Step 2: Download InboxClone

You can download InboxClone in either way.

### Option A: Download ZIP

1. Open `https://github.com/pldhiman/inboxclone`
2. Click the green **Code** button.
3. Click **Download ZIP**.
4. Extract the ZIP file.
5. Open the extracted folder.

### Option B: Use Git

If you have Git installed, run:

```bash
git clone https://github.com/pldhiman/inboxclone.git
cd inboxclone
```

### Windows

Open **Command Prompt** or **PowerShell**, then go to the folder where you downloaded InboxClone:

```bash
cd path\to\InboxClone
```

Example:

```bash
cd Downloads\InboxClone
```

### Mac

Open **Terminal**, then go to the folder where you downloaded InboxClone:

```bash
cd /path/to/InboxClone
```

Example:

```bash
cd ~/Downloads/InboxClone
```

## Step 3: Install InboxClone

Run this once:

```bash
npm install
```

## Step 4: Enable IMAP in Gmail

InboxClone uses IMAP to download Gmail faster. You must enable IMAP once in Gmail settings.

Short path:

```text
Forwarding and POP/IMAP → IMAP access → Enable IMAP → Save Changes
```

### Open Gmail IMAP Settings

1. Open Gmail:

```text
https://mail.google.com
```

2. Make sure you are logged into the Gmail account you want to download.
3. Click the **Settings gear icon** in the top-right corner.
4. Click **See all settings**.
5. Click the **Forwarding and POP/IMAP** tab.
6. Scroll down to the section named **IMAP access**.

### Turn IMAP On

In **IMAP access**, choose:

```text
Enable IMAP
```

Then scroll to the bottom and click:

```text
Save Changes
```

Direct link:

```text
https://mail.google.com/mail/u/0/#settings/fwdandpop
```

After saving, Gmail may return you to the inbox. That is normal.

If you use more than one Gmail account, make sure you are changing settings for the same account you want to download.

Quick check:

- Gear icon clicked
- **See all settings** opened
- **Forwarding and POP/IMAP** tab opened
- **Enable IMAP** selected
- **Save Changes** clicked

## Step 5: Create a Google App Password

Do not use your normal Gmail password. Google requires an **App Password** for IMAP.

### Enable 2-Step Verification

1. Open:

```text
https://myaccount.google.com/security
```

2. Find **2-Step Verification**.
3. Turn it on if it is not already enabled.

### Create the App Password

1. Open:

```text
https://myaccount.google.com/apppasswords
```

2. Sign in if Google asks.
3. Enter an app name like:

```text
InboxClone
```

4. Click **Create**.
5. Google will show a 16-character password.

Example:

```text
abcd efgh ijkl mnop
```

Copy it and remove the spaces when you put it in `.env`:

```text
abcdefghijklmnop
```

Your `.env` should look like this:

```env
IMAP_USER=your-email@gmail.com
IMAP_PASSWORD=abcdefghijklmnop
```

### If App Passwords Is Missing

Check these common reasons:

- 2-Step Verification is not enabled.
- You are using a Google Workspace account where your admin disabled app passwords.
- Your account uses passkeys/security keys only and Google is not showing app passwords.
- You are logged into the wrong Google account.

If it is a work/school account, ask your Google Workspace admin to allow IMAP and app passwords, or use the optional Playwright browser mode.

## Step 6: Create Your Settings File

Copy the example settings file.

### Windows

```bash
copy .env.example .env
```

### Mac

```bash
cp .env.example .env
```

Open `.env` in any text editor.

Set these values:

```env
DOWNLOAD_DRIVER=imap
IMAP_USER=your-email@gmail.com
IMAP_PASSWORD=your-16-character-app-password
```

Example:

```env
DOWNLOAD_DRIVER=imap
IMAP_USER=alex@gmail.com
IMAP_PASSWORD=abcdefghijklmnop
```

Save the file.

## Step 7: Test With 10 Emails

Before downloading everything, test with 10 emails:

```bash
npm test
```

InboxClone will:

- Start the local viewer.
- Download 10 emails.
- Show the viewer at:

```text
http://localhost:5173
```

Open that link in your browser if it does not open automatically.

## Step 8: Download All Emails

When the test works, run:

```bash
npm start
```

This starts the viewer and downloads all emails.

Keep the terminal window open while it is downloading. Press `Ctrl+C` only when you want to stop it.

If the download stops, run the same command again. InboxClone is resumable and skips emails that are already saved.

## Download Gmail Categories

To download Inbox, Sent, Drafts, Spam, and Trash:

```bash
npm run download:gmail:categories
```

To download only some categories:

```bash
DOWNLOAD_CATEGORIES=inbox,sent,trash npm run download:gmail
```

On Windows PowerShell, use:

```powershell
$env:DOWNLOAD_CATEGORIES="inbox,sent,trash"; npm run download:gmail
```

## Where Emails Are Saved

Emails are saved in:

```text
exports/
```

Each email has its own folder:

```text
exports/
  imap-12345-email-subject/
    email.html
    email.eml
    metadata.json
    attachments/
```

Files:

- `email.html`: readable email view.
- `email.eml`: original raw email file.
- `metadata.json`: subject, sender, date, labels, and other details.
- `attachments/`: saved attachments when available.

## Using the Viewer

Start only the viewer:

```bash
npm run dev
```

Open:

```text
http://localhost:5173
```

In the viewer you can:

- See all exported emails.
- Search emails.
- Open an email.
- Filter by Inbox, Sent, Drafts, Spam, and Trash.
- Switch accounts.
- See export progress.
- See percentage completed.
- See approximate time remaining.
- Move between pages.
- Resize the list and reader panels by dragging the divider.
- Open raw HTML.
- Download metadata.
- Download the full archive as a `.zip`.

## Multiple Gmail Accounts

Use `ACCOUNT_ID` to keep accounts separate.

Example for a personal account:

```env
ACCOUNT_ID=personal
IMAP_USER=personal@gmail.com
IMAP_PASSWORD=your-app-password
```

Example for a work account:

```env
ACCOUNT_ID=work
IMAP_USER=you@company.com
IMAP_PASSWORD=your-app-password
```

Exports will be saved like this:

```text
exports/personal/
exports/work/
```

The viewer will show an account switcher.

## Optional Browser Download Mode

IMAP is faster and recommended.

If IMAP does not work for your account, you can use the browser downloader:

```env
DOWNLOAD_DRIVER=playwright
```

Then install the browser engine once:

```bash
npx playwright install chromium
```

Run:

```bash
npm start
```

The browser mode opens Chromium. Sign in to Gmail manually, then leave the browser open while InboxClone exports emails.

## Common Problems

### IMAP login failed

Check:

- IMAP is enabled in Gmail.
- You used a Google App Password.
- You did not use your normal Gmail password.
- You removed spaces from the app password.
- `IMAP_USER` is your full email address.

### Nothing opens at localhost

Open this manually:

```text
http://localhost:5173
```

### Port already in use

Another viewer may already be running. Stop it with `Ctrl+C`, then run again.

You can also change the port in `.env`:

```env
PORT=5174
```

### Download is slow

Use IMAP:

```env
DOWNLOAD_DRIVER=imap
```

Browser mode is slower because it opens Gmail pages like a human.

### Dates look wrong

IMAP exports use the actual email `Date:` header. Existing browser exports may only have the best visible date InboxClone could detect.

## Useful Commands

Install:

```bash
npm install
```

Test 10 emails:

```bash
npm test
```

Download all and view:

```bash
npm start
```

View only:

```bash
npm run dev
```

Download categories:

```bash
npm run download:gmail:categories
```

Use Playwright browser mode:

```bash
DOWNLOAD_DRIVER=playwright npm start
```

Windows PowerShell:

```powershell
$env:DOWNLOAD_DRIVER="playwright"; npm start
```

## Privacy

InboxClone stores emails on your own computer inside the `exports/` folder. Your `.env` file contains private credentials and should not be uploaded to GitHub.

The project includes `.gitignore` rules to avoid uploading:

- `.env`
- `exports/`
- Gmail browser profiles
- `node_modules/`
