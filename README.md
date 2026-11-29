# EC AIHR

> The LINE-First HR SaaS by **eCloudtec Thailand** — designed to fit any Thai business: restaurants,
> retail, clinics, factories, offices, logistics, construction, and more.
> Clock-in, leave, payroll, shifts, and an AI assistant — all running inside the LINE app your team
> already uses every day.

**Status:** Working-tree supervisor webapp and shared OpenAI agent update (2026-10-08).
LINE web login resolves each active supervisor's organization and team. AI uses OpenAI Agents SDK,
read-only scoped SQL, and one durable chat session per user. No live deployment or migration has been run.

Setup and SQL/env steps: [Supervisor Webapp Setup](docs/SUPERVISOR-WEBAPP-SETUP-TH.md).
Customer capabilities and examples: [AI Customer Guide](docs/AI-ASSISTANT-CUSTOMER-GUIDE-TH.md).
LINE/LIFF login caching, Redis connection, session expiry and verification: [LINE Login Performance](docs/LINE-LOGIN-PERFORMANCE-TH.md).
Core HR demo screens work without provider credentials; AI chat requires an OpenAI key and reports
setup unavailable rather than inventing records when no key is configured.

---

## Stack

| Layer            | Choice                                          |
| ---------------- | ----------------------------------------------- |
| Framework        | Next.js 15 (App Router, Server Components, Server Actions, RSC streaming) |
| UI               | Tailwind CSS + shadcn/ui (Radix primitives)     |
| Charts           | Recharts                                        |
| Maps             | Leaflet + react-leaflet (geofence visualization) |
| i18n             | next-intl (EN / TH / ZH)                        |
| Database         | Supabase Postgres (RLS enabled; server data layer uses service role) |
| Auth             | LINE OAuth web/member sessions + optional legacy owner login + verified LIFF sessions |
| LINE             | Messaging API + Rich Menu + LIFF v2 + Webhook   |
| AI               | OpenAI Agents SDK / Responses, gpt-6.1-sol, scoped SQL and Supabase chat sessions |
| Deployment       | Vercel + Supabase                               |

---

## Quick start

```bash
# 1. Install
pnpm install   # or: npm install / yarn

# 2. Copy env, then add the values below to .env.local
cp .env.example .env.local

# 3. Signed owner login + isolated synthetic demo
DEMO_MODE=true
DASHBOARD_AUTH_USERNAME=demo@ecloudtec.com
DASHBOARD_AUTH_PASSWORD=EC-AIHR-Demo-2569!
DASHBOARD_SESSION_SECRET=<at-least-32-random-characters>
DASHBOARD_ORG_ID=11111111-1111-1111-1111-111111111111
DASHBOARD_WORKFORCE_JSON_DEMO=true
DEMO_WORKFORCE_ORG_ID=11111111-1111-1111-1111-111111111111

# 4. Run
pnpm dev
```

Open:

- **Landing page:** http://localhost:3000/
- **Owner login:** http://localhost:3000/login
- **Dashboard:** http://localhost:3000/dashboard
- **LIFF demo (mobile-shaped):** http://localhost:3000/liff
- **Workforce analytics:** http://localhost:3000/dashboard/analytics
- **AI assistant:** http://localhost:3000/dashboard/ai-assistant

The app boots in **demo mode** by default (`DEMO_MODE=true`). The analytics and web assistant can
use the deterministic 10-employee, two-month source in `src/data/demo-workforce-2026.json`. Change
the sample password and session secret before using an internet-accessible deployment.

For a real LINE account to open the demo as a specific seeded role, keep the
verified LINE user ID server-side and add a Vercel environment mapping such as:

```bash
DEMO_LIFF_EMPLOYEE_MAP={"U_your_32_hex_LINE_user_id":"EMP008"}
```

Open `/liff/onboard` through LINE and use **คัดลอก LINE ID สำหรับตั้งค่า Demo**
to obtain the verified subject for this mapping, then redeploy after changing
the Vercel environment variable.

Use `EMP008` (organization owner) or `EMP004` (HR) for organization analytics,
and `EMP002`/`EMP006` for team-only supervisor analytics. An unmapped LINE
account is sent to the existing registration flow instead of being silently
treated as another employee. The mapping is for the in-memory sales demo only;
production tenants should persist the verified LINE subject on the employee row.

---

## Demo accounts (LIFF)

| Code   | Name (EN)            | Role        | Department  | LINE bound |
| ------ | -------------------- | ----------- | ----------- | ---------- |
| EMP001 | Somchai Jaidee       | employee    | Production  | yes        |
| EMP002 | Somying Rakngan      | supervisor  | Production  | yes        |
| EMP004 | Nantana Sukjai       | hr          | HR          | no (try /liff/onboard) |
| EMP008 | Pariya Chalat        | executive   | Management  | yes        |
| EMP010 | Lalita Keng          | employee    | Production  | no (try /liff/onboard) |

---

## Production setup

### 1. Database (Supabase)

Run the schema and migrations in this exact order. The base seed is optional
and is only for the Northstar Electronics demo tenant:

```sql
\i supabase/schema.sql
\i supabase/seed.sql -- optional
\i supabase/migrations/v2_approvals_and_schedule.sql
\i supabase/migrations/v3_saas_multitenant.sql
\i supabase/migrations/v4_org_invites.sql
\i supabase/migrations/v5_preflight_payroll_duplicates.sql -- only when v5 reports duplicates
\i supabase/migrations/v5_analytics_geofence_payroll.sql
\i supabase/migrations/v6_workforce_assistant_reports.sql -- optional: durable live-tenant AI reports
\i supabase/migrations/v7_workforce_assistant_quota.sql -- recommended: shared OpenAI cost quota
\i supabase/migrations/v8_ai_credit_packages.sql -- three sellable plans + monthly AI credits
```

Or copy-paste each file's contents into the SQL editor.

Then in `.env.local`:

```bash
NEXT_PUBLIC_SUPABASE_URL=https://<project>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon key>
SUPABASE_SERVICE_ROLE_KEY=<service role key>
DEMO_MODE=false
AI_CREDITS_ENFORCED=true
DASHBOARD_AUTH_USERNAME=<organization owner username>
DASHBOARD_AUTH_PASSWORD=<strong password>
DASHBOARD_SESSION_SECRET=<at least 32 random characters>
DASHBOARD_ORG_ID=<organization UUID>
```

The schema enables Row Level Security on sensitive tables, but `src/lib/data.ts`
uses the server-only service-role client and therefore bypasses those policies.
The dashboard owner cookie is signed and the LIFF cookie is issued only after server-side LINE
ID-token verification. Before a multi-organization production launch, replace the single-owner
environment credential with a per-user identity provider and enforce the following tenant/role
rules in both application authorization and RLS:

- **employee** — `SELECT` own row, own attendance, own leave/OT, own payroll only
- **supervisor** — same-department `SELECT`, `UPDATE` on leave/OT status
- **hr** — full CRUD inside their `org_id`
- **executive** — read-only inside their `org_id`

### 2. LINE Official Accounts

Create one **Employee OA** and one **Management OA** in the LINE Developers Console.

For each, register a **Messaging API channel** and grab:

- `LINE_CHANNEL_ACCESS_TOKEN`
- `LINE_CHANNEL_SECRET`
- `LINE_CHANNEL_ID`

Also set the numeric ID of the **LINE Login channel that owns the LIFF apps**:

- `LINE_LOGIN_CHANNEL_ID`
- `LIFF_SESSION_SECRET` (server-only, at least 32 random characters)

Set the webhook URL to:

```
https://<your-domain>/api/line/webhook
```

The webhook auto-verifies signatures with `LINE_CHANNEL_SECRET`.

### 3. LIFF apps

Create LIFF apps under your LINE Login channel. Each app maps to one of the LIFF routes:

| Env var                                | Endpoint URL                                  | Size     |
| -------------------------------------- | --------------------------------------------- | -------- |
| `NEXT_PUBLIC_LIFF_ID_CHECKIN`          | `https://<domain>/liff/checkin`               | Full     |
| `NEXT_PUBLIC_LIFF_ID_ATTENDANCE`       | `https://<domain>/liff/my-attendance`         | Full     |
| `NEXT_PUBLIC_LIFF_ID_LEAVE`            | `https://<domain>/liff/request-leave`         | Full     |
| `NEXT_PUBLIC_LIFF_ID_OT`               | `https://<domain>/liff/request-ot`            | Full     |
| `NEXT_PUBLIC_LIFF_ID_PAYSLIP`          | `https://<domain>/liff/payslip`               | Full     |
| `NEXT_PUBLIC_LIFF_ID_AI_CHAT`          | `https://<domain>/liff/ai-chat`               | Full     |
| `NEXT_PUBLIC_LIFF_ID_TEAM`             | `https://<domain>/liff/team`                  | Full     |
| `NEXT_PUBLIC_LIFF_ID_ONBOARD`          | `https://<domain>/liff/onboard`               | Full     |
| `NEXT_PUBLIC_LIFF_ID_ANALYTICS`        | `https://<domain>/liff/analytics`             | Full     |

Each LIFF app needs the `profile` and `openid` scopes.

`NEXT_PUBLIC_LIFF_ID_ANALYTICS` is optional in code. If it is absent, analytics reuses
`NEXT_PUBLIC_LIFF_ID_ATTENDANCE`. Reuse is reliable only when the Attendance LIFF Endpoint URL is
the common parent `https://<domain>/liff`; then open attendance and analytics through
`https://liff.line.me/<ATTENDANCE_LIFF_ID>/my-attendance` and
`https://liff.line.me/<ATTENDANCE_LIFF_ID>/analytics`. If the existing endpoint remains
`/liff/my-attendance`, create the dedicated analytics LIFF app instead.

### 4. Rich Menus

Build two Rich Menus:

- **Employee menu**: Clock In · Leave · OT · Payslip · My Attendance · AI
- **Management menu**: Today · Approvals · Team · Reports · AI · Settings

Switch menus per user with the LINE `richmenu/<menuId>/user/<userId>` API after binding completes
in `/liff/onboard`.

### 5. Supervisor web login and AI

Configure LINE Login channel ID/secret, callback URL and DASHBOARD_SESSION_SECRET for the webapp.
The callback is `/api/auth/line/callback`. LINE sessions resolve tenant and current roster from
employees, rather than DASHBOARD_ORG_ID. Optional legacy owner credentials retain their existing path.

Apply `supabase/migrations/v9_supervisor_agent_sessions.sql` after the existing migrations. It
creates durable session/turn RPCs, a full authoritative scope RPC, and a SELECT executor running
as a restricted reader over safe scoped snapshots. Run it yourself in Supabase SQL Console; do
not reseed an existing production database.

```dotenv
OPENAI_API_KEY=<your OpenAI project key>
AI_MODEL=gpt-6.1-sol
AI_CHAT_IDLE_TTL_SECONDS=28800
AI_CHAT_MAX_AGE_SECONDS=604800
OPENAI_STORE_RESPONSES=false
```

Web, LIFF and LINE use the same actor-scoped memory, with one active session, 8-hour idle expiry,
7-day absolute expiry and atomic reset. OpenAI provider storage is separate from app memory.
Only read queries are available to the model, with up to 3 executions, 6 agent turns and grounded
structured output. Anthropic and the old mock prediction/schedule tools are no longer used.
See the setup guide for required LINE/DB/session env, credits, quota and platform constraints.

---

## Routes

### Public

| Route | Description |
| ----- | ----------- |
| `/`   | Multilingual landing page (Hero, Why, Features, How, Compliance, Testimonials, CTA, Footer) |
| `/login` | Signed organization-owner login for all dashboard routes |

### Dashboard (`/dashboard/*`)

| Route                         | Purpose                                                    |
| ----------------------------- | ---------------------------------------------------------- |
| `/dashboard`                  | Overview — KPIs, attendance trend, AI insight, activity    |
| `/dashboard/attendance`       | Calendar + geofence map + live clock-in feed                |
| `/dashboard/shifts`           | Interactive shift planner + AI Suggest Schedule             |
| `/dashboard/employees`        | Searchable roster + CSV import/export                       |
| `/dashboard/leave`            | Leave + OT approval queue                                   |
| `/dashboard/payroll`          | Payroll snapshots + Thai 2026 SSO/PIT estimate detail       |
| `/dashboard/reports`          | Legacy report presentation                                  |
| `/dashboard/analytics`        | Source-backed workforce dashboard + scoped Excel export     |
| `/dashboard/ai-assistant`     | Full-page OpenAI workforce chat with stop/new-chat controls  |
| `/dashboard/ai-reports/[slug]`| Validated charts and findings opened from assistant answers  |
| `/dashboard/settings`         | Factory profile, geofence editor, holidays, roles           |
| `/dashboard/setup`            | First-time admin onboarding (org create + LINE OA bind)     |

### LIFF (`/liff/*`)

| Route                  | Purpose                                                |
| ---------------------- | ------------------------------------------------------ |
| `/liff`                | Worker home (cards: Clock, Leave, OT, Payslip, AI)     |
| `/liff/checkin`        | GPS clock-in/out with configurable server-side geofence |
| `/liff/my-attendance`  | Personal weekly + monthly history                      |
| `/liff/request-leave`  | Leave request form + balance                           |
| `/liff/request-ot`     | OT request form + Thai labor-law calc                  |
| `/liff/payslip`        | Latest + past payroll snapshots, Thai tax/SSO detail, and authorized PDF download |
| `/liff/ai-chat`        | Chat with EC AIHR Assistant inside LINE                |
| `/liff/team`           | Supervisor view: team attendance today                 |
| `/liff/analytics`      | Supervisor/HR/executive team or organization analytics |
| `/liff/onboard`        | Bind LINE user ID to an `employees` row                |

### API

New: `GET /api/auth/line/login`, `GET /api/auth/line/callback`, `GET /api/ai/session`, and `POST /api/ai/session` (atomic reset). All chat actor/session scope comes from server-verified identity.

| Route                  | Method | Description                                          |
| ---------------------- | ------ | ---------------------------------------------------- |
| `/api/line/webhook`    | POST   | LINE Messaging API webhook (signature-verified)      |
| `/api/mastra/agent`    | POST   | `{ message, employeeId?, channel? }` → agent reply   |
| `/api/payslips/[payrollId]/pdf` | GET | Authorized on-demand employee payslip PDF |
| `/api/analytics/export`| GET    | Authorized Excel export by dataset and date window    |
| `/api/liff/session`    | POST   | Verify LINE ID token and issue signed HttpOnly session |
| `/api/workforce-assistant` | POST | Authorized streamed OpenAI/fallback workforce answer |

---

## EC AIHR Assistant

A shared OpenAI Agents SDK runtime uses the Responses API with `gpt-6.1-sol`, medium reasoning,
standard mode, auto reasoning summary, default service tier, medium text verbosity and disabled
tracing. Model-generated SQL is parsed and constrained before a service-role-only RPC rechecks
the actor and derives the current scope. The reader role never inherits service-role privileges.

Supported catalog: employees, attendance, leave, overtime, contact requests, LIFF schedule entries,
and organization-authorized payroll snapshots. No writes, external web search, unrestricted SQL,
character judgments, automated pay actions, or absenteeism predictions are exposed.

Example prompts:

```text
How many active employees are in my team, grouped by department?
Show recorded late check-ins between 2026-10-01 and 2026-10-07.
Summarize approved overtime hours for September 2026.
List pending leave requests in my authorized scope.
Compare recorded net payroll for 2026-08 and 2026-09. (Organization admins only.)
Then show only the Production department.
```

Verification:

```bash
npm run type-check
npm run check:dashboard-auth
npm run check:workforce-guardrails
npm run check:workforce-analytics
npm run check:ai-agent
npm run check:ai-sql-sessions
# Optional isolated PostgreSQL/ACL suite, requires a local PGlite package:
PGLITE_MODULE_PATH=<absolute PGlite package path> npm run check:ai-postgres
npm run build
```

The SDK test uses a synthetic Model and SQL transport, not an API key. PGlite tests real PostgreSQL
DDL/PLpgSQL/ACL/session behavior, but its WASM timer does not establish native PostgREST timeout
cancellation; v9 records the required function-timeout hoisting configuration.

---

## Design principles enforced in code

- **No emojis anywhere** — Lucide icons only, in navy with orange accents
- **Strict palette** — `#FFFFFF` background, `#0F172A` text, `#FB923C` accents
- **8px grid** — Tailwind spacing locked to multiples of 4
- **Subtle shadows only** — `shadow-soft` and `shadow-card` defined in Tailwind config
- **Inter** for Latin, **Noto Sans Thai** for Thai, **Noto Sans SC** for Chinese
- **Generous white space** — All cards padded `p-5`/`p-6`, generous section padding
- **Mobile-first LIFF** — Max-width `420px`, bottom nav always visible

---

## Internationalization

Three languages, switchable from the top-right dropdown on every page:

- `EN` — English
- `TH` — ไทย
- `ZH` — 中文

The selected locale is persisted in a cookie. All translations live in `src/messages/{en,th,zh}.json`.

---

## Project layout

```
src/
  app/
    layout.tsx                  # Root layout (fonts, i18n provider, toaster)
    page.tsx                    # Landing page
    dashboard/                  # Manager / HR web dashboard
      layout.tsx                # Sidebar + main shell
      page.tsx                  # Overview
      attendance/
      shifts/
      employees/
      leave/
      payroll/
      reports/
      ai-assistant/
      ai-reports/
      settings/
      setup/
    liff/                       # LINE LIFF mobile pages
      layout.tsx                # Bottom nav + max-width
      page.tsx                  # Worker home
      checkin/                  # GPS clock-in
      my-attendance/
      request-leave/
      request-ot/
      payslip/
      ai-chat/
      team/
      analytics/
      onboard/                  # LINE → employee binding
    api/
      line/webhook/             # LINE Messaging API webhook
      liff/session/             # LINE ID-token verification + signed cookie
      mastra/agent/             # Mastra agent endpoint
      workforce-assistant/      # OpenAI Responses + deterministic fallback
  components/
    landing/                    # Hero, features, how, compliance, etc.
    dashboard/                  # Sidebar, topbar, charts, AI chat
    liff/                       # Bottom nav, checkin client, leave/OT forms
    ui/                         # shadcn/ui primitives
  i18n/
    config.ts
    request.ts
    actions.ts
  messages/
    en.json
    th.json
    zh.json
  lib/
    demo-data.ts                # In-memory mock data for demo mode
    demo-workforce.ts           # Validated two-month JSON analytics adapter
    workforce-assistant/        # Context, date resolution, OpenAI, reports
    data.ts                     # Data access layer
    types.ts                    # Domain types
    utils.ts
    supabase/                   # Browser + server clients
    mastra/                     # Agent + tools
    line/                       # Webhook signature, reply, push helpers
    liff-client.ts              # LIFF init wrapper with demo fallback
supabase/
  schema.sql                    # Full DB schema
  seed.sql                      # Seed / mock data
```

---

## Security checklist

- LINE webhook signature verified (HMAC-SHA256 + timing-safe compare)
- Dashboard owner session signed in an HttpOnly cookie; production fails closed if auth env is incomplete
- LIFF ID token verified server-side against its LINE Login channel before issuing an HttpOnly cookie
- Supabase RLS enabled on `employees`, `attendance_logs`, `leave_requests`,
  `overtime_requests`, `payrolls`, `notifications`
- Geofence + IP whitelist enforced server-side
- Photo verification toggle in factory settings
- VPN/proxy detection toggle
- PDPA-compliant data residency (Singapore region)
- Right-to-export and right-to-delete UI hooks (Settings → Roles)

---

## License

Proprietary. © 2026 eCloudtec Thailand.
