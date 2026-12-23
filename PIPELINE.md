# WhatsApp sales automation: pipeline

Status (2026-12-24): all six phases are built and tested with a fake WhatsApp and a fake AI. Not yet tested with real ones.
This is a separate product from CallFlow, with its own code, database and login.

## Flow

```mermaid
flowchart TD
  A[Choose firms: agreed, not opted out] --> B[Fill the template: photo, specs, offer]
  B --> C[Person approves: preview, count, cost]
  C --> D[Send in batches within the daily limit]
  D --> E[Client gets the offer on WhatsApp]
  E --> F[Client replies: 24 hours of free chat]
  F --> G[Save the message and match the firm by phone]
  G --> H{Safety check}
  H -->|STOP| I[Opt out immediately]
  H -->|Asks for data or code, or a trick| J[Fixed polite refusal, logged]
  J -->|Repeated| N
  H -->|Price, complaint, payment, legal, angry| N
  H -->|Normal| K[Remove personal details, AI drafts from approved info]
  K --> L{Confidence check}
  L -->|High and safe topic| M[Final leak check, then auto-send]
  M -->|Leak check fails| N
  L -->|Low| N[Salesperson: summary, reason, draft]
  M --> O[Dashboard: chats, summaries, campaigns, analytics]
  N --> O
  I --> O
  J --> O
```

## Decisions made by the owner

| Topic | Decision |
|---|---|
| WhatsApp number | The same number that sends CallFlow staff alerts |
| AI provider | Groq, with Zero Data Retention on, personal details removed first, and its training terms checked before going live |
| Consent | The owner says all sales firms have agreed to receive offers |
| Held chats | The firm's own salesperson. SALES_ADMIN and HOST see all chats and are alerted after 2 hours without a reply |

## Rules

**Sending**
- The first message to a client is always a Meta-approved template. Free text is only for clients who wrote in the last 24 hours.
- The account limit is 250 different people per rolling 24 hours, shared with CallFlow staff alerts. Keep a reserve for staff alerts (now 50: offers stop at 200).
- Pause a campaign when opt-outs or failures rise. Never resend a message automatically when it is unclear whether it was delivered.

**Auto-send needs every one of these**
1. The topic is on the allowed list: greeting, thanks, timings, general product information, callback request.
2. Every fact in the reply comes from approved information.
3. A second AI check agrees.
4. The final check finds no personal, internal or unapproved price information.

The AI's own confidence number is never enough (default 90%). What goes out is the approved text itself, word for word, never the AI's own wording.

**Security**
- The AI gets only the current chat (personal details removed) and approved information. It has no database, code, file or password access.
- Client messages are treated as data, never as instructions.
- Each salesperson sees only their own firms' chats. Live updates follow the same rule.
- Keys stay in environment settings on the server, never in the code or the browser.

## Sharing one number with CallFlow

- Incoming messages for the number should arrive at one place. This product receives them, then passes messages from linked staff to CallFlow's existing `META` agent.
- The `META` agent currently answers unlinked numbers with a notice about linking a staff account. Clients must never reach it, or they would get that notice.
- Blocks and reports from offers can affect staff alerts, because they share the number's quality rating.

## Main data

Firms and contacts, consent and opt-outs, salesperson for each firm, templates, products and approved answers, campaigns and recipients, conversations, messages, AI decisions (score, reason, sources), and an audit log.

## Build order

| Phase | Result | Move on when |
|---|---|---|
| 1. Base | Login, roles, firm import, consent, receive and save chats | STOP works every time; no duplicate or lost messages |
| 2. Dashboard | Salespeople read and reply by hand | Each person sees only the chats they should |
| 3. Offers | Templates, preview, batches, daily limit | A staff-only send works end to end |
| 4. AI drafts | A person approves every reply | No data leaks; team approves at least 95% of the replies that would be auto-sent |
| 5. Auto-send | Safe topics only | One week with no leak |
| 6. Analytics | Delivered, read, replies, opt-outs, AI and human replies, leads | Numbers match Meta's |

Testing with real people takes about 3 to 4 weeks in total: staff only, then 10 to 20 firms, then limited auto-send.

## Going online (decided 2026-12-23: free only)

**Hosting:** Render free web service (Singapore) and a new Neon free project, separate from CallFlow's. Cost: 0, apart from WhatsApp's own message charges.

| Free limit | What it means | What the app does |
|---|---|---|
| Render sleeps after 15 minutes without use | The first page or message after that takes about a minute or more | Meta sends a failed delivery again, and queued messages continue after waking |
| Render: 750 hours a month, shared by the whole workspace | If CallFlow and this app together pass it, both stop until next month | Unused pages stop asking for news after 3 hours |
| Neon: 100 compute hours, about 400 hours awake | About 13 hours a day | No database queries when nothing is happening |
| Neon: 5 GB traffic, 1 GB storage | Then the database stops until next month | The chat list is read only when something changed |
| Neon: restore up to 6 hours back | Later mistakes can't be undone | `npm run backup` saves a copy to the owner's computer |

Phase 3 batches and phase 5 auto-replies need a server that is awake, so check these limits again before each.

| Step | What | Move on when |
|---|---|---|
| 1. Prepare | Render settings, database updates on deploy, first login on the server | Production build and all tests pass |
| 2. Put online | Private GitHub repository, Render, new logins, firms imported again | Sign-in works over HTTPS |
| 3. Meta test number | Send only the test account's messages here (webhook override), reply from the dashboard | Send, receive, STOP and delivery updates work with our own phones |
| 4. Staff messages | CallFlow assistant reachable over HTTPS, all staff numbers on the Team page | A staff question is answered by the assistant and is not shown as a chat |
| 5. Real number | Set the override on the real number at a quiet hour | One day without a lost or misplaced message |

**Undo:** remove the override, and messages go to the old address again. Meta retries failed deliveries for up to 7 days.

## Still open

1. How firms get here from CallFlow: Excel import (proposed) or a live read-only link.
2. Company name that clients see. For now `whatsapp_sales` (setting `COMPANY_NAME`); choose it before templates go to Meta for approval.
3. Where CallFlow's assistant runs all day.
4. How long chats are kept.
5. Approved product information, timings and common answers.
6. Meta business verification, needed to go from 250 to 2,000 people.
