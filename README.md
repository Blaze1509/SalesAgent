# Relay

Relay is a standalone dashboard for sending one confirmed message at a time from a linked WhatsApp or WhatsApp Business account. It uses React, TypeScript, Vite and Tailwind CSS in the browser, and Express, Socket.IO, SQLite, Puppeteer and whatsapp-web.js locally.

**whatsapp-web.js is unofficial. WhatsApp can restrict accounts that use it.** Relay blocks sending if WhatsApp reports a restriction. Send only to recipients who have consented and record any opt-out you receive.

## Windows setup

Install an up-to-date Node.js 22 LTS release (22.13 or newer) and Google Chrome or Microsoft Edge. Prefer Chrome for video attachments. Run the following commands in PowerShell from this folder.

```powershell
$env:PUPPETEER_SKIP_DOWNLOAD = 'true'
npm.cmd ci
npm.cmd run dev
```

Open **http://127.0.0.1:5173**. The last command starts the dashboard and local API together. Stop them with **Ctrl+C**. The API also listens at **http://127.0.0.1:3001/api/health**.

Build and start the app with the following commands.

```powershell
npm.cmd run build
npm.cmd start
```

Open **http://127.0.0.1:3001**. Stop the development instance before starting the built app.

## Link and send

1. Select **Connect WhatsApp**. In WhatsApp or WhatsApp Business on your phone, open **Linked devices → Link a device**, then scan the QR code.
2. Once the connection shows **Connected**, choose a country code (India +91 by default), enter the recipient’s number, and compose the message. You can attach one file up to 16 MB. Relay supports JPG, PNG, WebP, GIF, MP4, PDF, DOCX, XLSX, PPTX, UTF-8 TXT, MP3, OGG, WAV and M4A. Audio and office files are sent as downloadable documents.
3. Check the consent box, select **Send message**, and review the recipient and preview in the confirmation dialog. Select **Confirm and send** to submit.
4. Follow the message in **Recent messages** or **Message history**. The history supports searching, filtering and deleting local entries. **Record opt-out** blocks future submissions to that number.

Relay checks if the recipient is registered. It also records direct replies of **STOP** or **UNSUBSCRIBE** when it can resolve the sender's number. Use **Record opt-out** for requests received elsewhere or in other wording.

## Delivery and local data

- **Awaiting WhatsApp** means Relay received a WhatsApp message ID and is waiting for an acknowledgement. **Sent**, **Delivered** and **Read** each require the corresponding WhatsApp acknowledgement. WhatsApp read-receipt settings can affect whether Relay sees a read acknowledgement.
- **Failed** means Relay detected a failure before submission or got a send-error acknowledgement. **Unconfirmed** means submission may have occurred. Check the chat before attempting another send. Acknowledgements missed while Relay is offline may leave older entries at their last recorded status.
- **Reconnect** reopens the linked session and shows a new QR if required. **Log out** attempts to unlink the device and clears the local session. Your local history is stored separately.
- On Windows, SQLite data and the browser profile live in `%LOCALAPPDATA%\Relay` by default. Set `RELAY_DATA_DIR` before starting if you need a different private storage path. Relay stores attachment metadata in history and holds the file in memory while submitting it.
- Relay processes one message at a time, tracks submission IDs, suppresses identical submissions within 30 seconds, and rate-limits send requests. All endpoints are loopback-only. The dashboard is intended for one local operator.

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| Blank or expired QR | Wait for WhatsApp to refresh it or select **Refresh connection**. Verify the computer can reach WhatsApp Web. |
| Browser unavailable | Install Chrome or Edge, or set `$env:RELAY_BROWSER_PATH = 'C:\Path\To\chrome.exe'` before starting Relay. |
| Authentication fails or WhatsApp unlinks the device | Select **Reconnect WhatsApp**. If required, unlink Relay from **Linked devices** on your phone and scan again. |
| Port already in use | Close the other instance or application using port 3001 or 5173, then restart Relay. |
| Restricted | Consult WhatsApp’s official support for the account. Relay persists the restriction and keeps sending disabled across restarts. |
| Message status stays pending | Check the chat on your phone. Relay updates status when WhatsApp sends an acknowledgement. |

## Verify locally

```powershell
npm.cmd run typecheck
npm.cmd run lint
npm.cmd run build
npm.cmd test
npm.cmd run test:browser
```

The suites use mocked WhatsApp clients and start their own test servers on port 3001, so stop any running Relay instance first and run the suites one at a time. The browser suite requires Chrome or Edge and uses the built dashboard with transient test data.

