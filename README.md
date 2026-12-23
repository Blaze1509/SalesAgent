# WhatsApp Sales

Sends offers to B2B firms on WhatsApp and manages the replies. Separate from CallFlow. The plan is in [PIPELINE.md](PIPELINE.md).

**Built:** sign-in and roles, firms with Excel import, consent and opt-outs, chats, offers with photos in batches, AI drafts, automatic answers to simple questions, analytics, and backups. To start it, push it to GitHub or put it online, follow [SETUP.md](SETUP.md).

## Firms from CallFlow

Export to Excel from CallFlow's sales dashboard and import the file on the Firms page. Rows match by GST number, or by name and number when there is no GST number. "Created By" becomes the salesperson when a team member here has the same username.

## Offers

HOST and SALES_ADMIN can use the Offers page.

1. Set `COMPANY_NAME` to the name clients should see. Do this before step 2, because Meta approves the text with the name in it.
2. Open an offer that uses a built-in text and choose "Send text to Meta". There are three texts: product offer, price update and festival greeting.
3. When Meta approves a template, the app shows it as ready. Other approved templates appear too, if they use only a photo or text header and ordinary buttons.
4. Write the offer, save it, send a test to a staff phone, then choose the clients.

## AI drafts and automatic replies

- The AI (Groq) knows only the Answers page and the current chat. It has no access to the database, files, code or keys, so it cannot reveal them.
- Phone numbers, emails, addresses, GST, PAN and known names are removed before text goes to Groq. A name the app does not know can stay in.
- Trick questions are caught by fixed rules before the AI is called, and get one fixed refusal.
- An automatic reply is always the exact text of an answer marked "Automatic". The AI only chooses which one. A second model must agree, and prices, orders, payments, complaints and legal matters always wait for a person.
- A draft with a figure, link or internal word that is not in the approved answers or the chat is thrown away.
- Automatic replies start switched off. A HOST turns them on, on the Answers page.
- Groq's free plan allows about 100 drafts a day. After that, chats simply wait for a person without a draft.

## Backups

`npm run backup` in `server` saves the database to `.localdb-backups` and keeps the last 30 files. With `BACKUP_DATABASE_URL` set to the online database's direct address, it saves that one. Restore into an empty database with `pg_restore --no-owner -d <address> <file>`.

## Rules in the code

- Offers go only to numbers that agreed and have not opted out. This is checked at the start and again just before each message.
- Offers go out between 10 am and 7 pm Indian time, to at most `OFFER_DAILY_LIMIT` different people in 24 hours. Meta's limit of 250 also covers CallFlow's staff alerts, so keep room for them.
- An offer pauses itself when WhatsApp reports a problem with the account, payment or template, or after five refusals in a row.
- An offer never counts as an answer to a client who is waiting.
- STOP (also "stop offers", "unsubscribe", "opt out" and the Hindi and Gujarati forms) opts a number out at once. Imports never undo it.
- Replies go out only within 24 hours of the client's last message. This is checked when the reply is written and again when it is sent.
- A reply that may already have gone out (for example after a timeout) is never sent again. It is marked so a person can check.
- A chat is waiting from the first unanswered message until someone replies or clicks "No reply needed". After 2 hours it is late, and everyone who can see the chat gets the alert in the app.
- Salespeople see only the firms they own and those chats. The server enforces this.
- Sign-in limits are kept in memory, so run one server process.

## After an update

Run `npm run db:deploy` in `server`, then restart the app. If `prisma generate` reports EPERM on Windows, stop the app first and run it again.
