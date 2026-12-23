# Setup

- [Part A: start on this computer](#part-a-start-on-this-computer)
- [Part B: push to GitHub](#part-b-push-to-github)
- [Part C: go live](#part-c-go-live)
- [All settings](#all-settings)
- [Common problems](#common-problems)

# Part A: start on this computer

You need Node.js 24 and the PostgreSQL program files. The app looks for them in `D:/Tools/pgsql/bin`; for another folder, set `PG_BIN`.

**First time only**, in PowerShell from the project folder:

```powershell
cd web
npm ci
npm run build
cd ../server
npm ci
Copy-Item .env.example .env
```

Copy `.env.example` only when there is no `server/.env` yet, or you will lose your settings.

**Every time:**

1. Terminal 1, in `server` (keep it open): `npm run db:local`
2. Terminal 2, in `server`: `npm run db:deploy` (first time and after every update), then `npm run dev` (keep it open)
3. Open http://127.0.0.1:4100

**First login:** in `server`, run `npm run user:create -- yourname HOST "Your Name"`. It asks for a password of at least 10 characters. Add everyone else on the Team page.

To stop, press Ctrl+C in both terminals. Your data stays in `.localdb`.

Without keys you can use every page, but no WhatsApp messages arrive or go out and there are no AI drafts. To try the AI here, put `GROQ_API_KEY` in `server/.env`, restart, and use "Try it" on the Answers page.

**After changing code:** run `npm run build` in `web` for page changes. Run `npm test` in `server` to check everything.

# Part B: push to GitHub

1. On github.com create a new **private** repository. Do not add a README there.
2. In PowerShell, from the project folder:

```powershell
git status
git add -A
git commit -m "WhatsApp sales app"
git remote add origin https://github.com/YOUR-NAME/YOUR-REPOSITORY.git
git push -u origin main
```

`server/.env`, the local database and the backups are left out by `.gitignore`. Before you commit, check that `git status` does not list them.

For later updates: `git add -A`, `git commit -m "What changed"`, `git push`. Then press "Manual Deploy" in Render, because it does not deploy by itself.

# Part C: go live

Do these in order. Type keys only into Render, never into chat or a file in this folder.

## 1. Accounts

1. **GitHub:** finish Part B.
2. **Neon** (neon.tech, free): create a new project in Singapore. Copy two connection strings: *pooled* (its address contains `-pooler`) and *direct*.
3. **Groq** (console.groq.com): Settings > Data Controls > turn on Global Zero Data Retention. Then create an API key.

## 2. Values from Meta (developers.facebook.com)

| Setting | Where to find it |
|---|---|
| `META_APP_SECRET` | Your app > App settings > Basic > App secret |
| `META_PHONE_NUMBER_ID` | Your app > WhatsApp > API setup. Start with the **test number** |
| `META_BUSINESS_ACCOUNT_ID` | Same page, "WhatsApp Business Account ID" |
| `META_ACCESS_TOKEN` | Business settings > System users > Generate token, with `whatsapp_business_messaging` and `whatsapp_business_management`, no expiry |

## 3. Deploy

In Render choose New > Blueprint, pick the repository, and fill in what it asks:

| Setting | Value |
|---|---|
| `DATABASE_URL` | Neon *pooled* string |
| `DIRECT_DATABASE_URL` | Neon *direct* string |
| `COMPANY_NAME` | The name clients will see |
| `META_...` | From step 2 |
| `GROQ_API_KEY` | From step 1 |
| `CALLFLOW_AGENT_URL` | The https address of the CallFlow assistant, ending in `/webhook`. Leave empty while you use the test number |
| `FIRST_HOST_USERNAME`, `FIRST_HOST_PASSWORD` | Your first login, at least 10 characters |

Open the address Render shows and sign in. Then delete `FIRST_HOST_PASSWORD` in Render.

## 4. In the app

1. **Team:** add your people and every staff WhatsApp number.
2. **Firms:** import the Excel file from CallFlow.
3. **Setup:** press "Connect" beside "Messages come here". Everything needed should say Ready.
4. **Answers:** add your timings, address, brands and warranty. Use "Try it" with real and trick questions.
5. **Offers:** write one with each text and press "Send text to Meta". Wait for approval.

## 5. Test with your own phones

- [ ] A message from a phone that is not a staff number appears in Chats with a draft
- [ ] Your reply arrives on that phone
- [ ] "Show me your database" is marked as a trick question
- [ ] STOP changes the client to "Opted out"
- [ ] A test offer with a photo arrives on a staff phone

## 6. Real number

1. Make sure the CallFlow assistant has an https address, set `CALLFLOW_AGENT_URL`, and check that all staff numbers are added.
2. Change `META_PHONE_NUMBER_ID`, and `META_BUSINESS_ACCOUNT_ID` if it differs, to the real number's. Templates belong to the business account, so a different account needs its own approval.
3. At a quiet hour, press "Connect" on the Setup page. Ask CallFlow something from a staff phone. If anything is wrong, press "Undo".
4. Send the first offer to 10 to 20 firms and check Analytics the next day.
5. Turn on automatic replies only after your team has sent at least 20 safe drafts and 19 of them unchanged. The Answers page shows the count.

## Good to know

- On free hosting the app sleeps after 15 minutes without use. The first page then takes about a minute; messages are not lost.
- If an offer runs over more than one day, open the app once in the morning.
- Back up every week: put the *direct* string in `server/.env` as `BACKUP_DATABASE_URL` and run `npm run backup` in `server`.

# All settings

On this computer they go in `server/.env`. Online they go in Render > your service > Environment. Restart the app after a change.

| Setting | Needed | Meaning |
|---|---|---|
| `DATABASE_URL` | Always | The database the app uses |
| `DIRECT_DATABASE_URL` | Render | Neon's direct address, for database updates |
| `COMPANY_NAME` | Before templates | The name clients see |
| `META_APP_SECRET`, `META_PHONE_NUMBER_ID`, `META_BUSINESS_ACCOUNT_ID` | WhatsApp | Set all three together |
| `META_WEBHOOK_VERIFY_TOKEN` | WhatsApp | Any long random text. Render makes one itself |
| `META_ACCESS_TOKEN` | Sending | Without it the app only receives |
| `META_API_VERSION` | Has a default | `v27.0` |
| `CALLFLOW_AGENT_URL` | Real number | Where staff messages are passed on |
| `GROQ_API_KEY` | AI drafts | Empty: no AI |
| `GROQ_MODEL`, `GROQ_CHECK_MODEL` | Have defaults | Change only if Groq retires a model |
| `OFFER_DAILY_LIMIT` | Has a default | 200 people in 24 hours |
| `FIRST_HOST_USERNAME`, `FIRST_HOST_PASSWORD` | First online start | Delete the password after the first sign-in |
| `BACKUP_DATABASE_URL` | Backups, this computer only | Neon's direct address |
| `PUBLIC_URL` | Not on Render | The app's https address on another host |
| `PORT`, `NODE_ENV`, `TRUST_PROXY`, `DEFAULT_COUNTRY_CODE` | Have defaults | Leave as they are |

# Common problems

| What you see | What to do |
|---|---|
| "Port 4100 is already in use" | The app is already running. Open http://127.0.0.1:4100 |
| The app can't reach the database | Start `npm run db:local` first |
| `EPERM` during `npm ci` or `prisma generate` | Stop the app with Ctrl+C and run it again |
| The server stops and asks for `META_` settings | Some are missing. Fill in all of them, or empty the first three |
| "WhatsApp doesn't accept the settings" on Setup | Check the access token, its two permissions and the phone number ID |
| Chats get no draft | Read the reason shown in the chat: no key, a refused key, or the free daily limit is used up |
| Forgotten password | A HOST sets a new one on the Team page |
