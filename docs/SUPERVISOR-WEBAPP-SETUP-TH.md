# ตั้งค่า Supervisor Web App และ AI Agent

สถานะ: implementation ใน working tree วันที่ 8 ตุลาคม 2026 ยังไม่ได้ deploy หรือ apply SQL ไป Supabase จริง คู่มือนี้แยกสิ่งที่เพิ่มในโค้ดจาก configuration ที่เจ้าของโปรเจคต้องตั้งเอง

## 1. สิ่งที่เปลี่ยน

- `/login` มี LINE Login สำหรับพนักงานที่ active และมีสิทธิ์ supervisor, HR, executive หรือเป็น owner ขององค์กร บัญชี LINE ต้องผูกกับ employee ที่ผ่านการสมัคร/อนุมัติแล้ว
- LINE Login ใช้ authorization code + state + nonce + PKCE แล้ว verify ID token กับ LINE เซิร์ฟเวอร์ก่อนออก signed HttpOnly dashboard cookie
- บริษัทมาจาก `employees.org_id` ของบัญชีที่ยืนยัน ไม่รับ company/team ID จาก browser เป็นสิทธิ์
- Dashboard โหลด actor, org, account/trial และ roster ปัจจุบันใหม่ หัวหน้างานเห็นทีมใน subordinate_ids และ approval pointers; team ว่างได้ข้อมูลว่าง
- หน้า overview, employees, attendance, leave/OT, shifts และ analytics กรองบริษัทและทีมก่อนคำนวณตัวเลข ตารางงานแสดง legacy shifts และ LIFF schedule entries
- Owner/HR/executive เห็นข้อมูลระดับองค์กร; supervisor ระดับทีมไม่เห็นเงินเดือนและ organization settings เจ้าของ/HR เปลี่ยน geofence ได้ ผู้บริหารดูข้อมูลแต่ไม่ได้สิทธิ์เปลี่ยน configuration จาก role เพียงอย่างเดียว
- AI ของเว็บ, LIFF และ LINE ใช้ OpenAI Agents SDK กับ `gpt-6.1-sol` แทน Anthropic
- SQL query tool อ่านอย่างเดียวผ่าน sources ที่จำกัดสิทธิ์ มีการตรวจ PostgreSQL AST และ RPC แยก execution role จาก service-role
- เก็บ chat session/turns ใน Supabase: หนึ่ง active session ต่อ actor, อายุสูงสุด 7 วัน, idle 8 ชั่วโมง, reset ปิด session เดิม, scope เปลี่ยนจะเปิด session ใหม่
- ผู้ใช้เปิดแท็บหลายอันไม่ได้สร้างหลาย active sessions; การประมวลผลข้อความซ้อนกันถูกปฏิเสธว่า busy โดยใช้ lease ใน DB

ข้อกำหนด app cookie กับ AI session ต่างกัน: dashboard cookie มีอายุไม่เกิน 8 ชั่วโมงและอายุที่เหลือของ LINE ID token; chat memory มีอายุสูงสุด 7 วัน/idle 8 ชั่วโมง เมื่อ login ใหม่ก่อน chat หมดอายุยังใช้ active chat เดิมได้

## 2. SQL ที่ต้องรันเอง

ไฟล์ใหม่: `supabase/migrations/v9_supervisor_agent_sessions.sql`

รันหลัง migration v2–v7 ของระบบเดิม หากเปิด AI credits ต้อง apply v8 ด้วย ลำดับสำหรับ database ที่มีระบบเดิมครบแล้วคือ v8 (เมื่อใช้เครดิต) → v9 ไม่ต้องรัน seed ใหม่

v9 เพิ่ม:

| Entity | หน้าที่ |
|---|---|
| `ai_chat_sessions` | active/closed/expired, actor, org, scope fingerprint, absolute/idle expiry, lease |
| `ai_chat_turns` | request id, channel, user/assistant message, completion status, metadata |
| partial unique index `idx_ai_chat_one_active_actor` | หนึ่ง active session ต่อ actor_key แม้ employee UUID เดิมย้ายบริษัท |
| `ai_chat_get_session` | อ่าน/เปิด active session และ reset แบบ atomic |
| `ai_chat_begin_turn` | reserve turn, ตรวจ duplicate/busy, โหลด history |
| `ai_chat_finish_turn` | complete/fail เมื่อ lease กับสิทธิ์ยังตรง ป้องกันคำตอบจาก session ที่ถูก reset |
| `ai_agent_scope` | คืน scope fingerprint จาก roster เต็มใน DB สำหรับสิทธิ์รายงาน โดยไม่พึ่ง client list ที่ถูก limit |
| `execute_ai_readonly_query` | derive สิทธิ์จาก DB แล้วสร้าง safe snapshots ก่อน execute SELECT |
| schema `ai_private` | helpers ที่ไม่ได้ให้ Data API callers เรียกตรง |
| role `ec_ai_sql_reader` | NOLOGIN/NOINHERIT, อ่าน safe temporary tables เท่านั้น |

Script อยู่ใน transaction และ revoke RPC จาก PUBLIC/anon/authenticated แล้ว grant เฉพาะ service_role โดยแอปตรวจ actor ก่อนเรียกเพิ่มเติม ต้องรันด้วยบัญชี console ที่มีสิทธิ์สร้าง role/schema/function ตามที่ script ใช้ ระบบใหม่จะตอบ 503 หาก chat RPC ยังไม่มี ไม่ fallback ไป memory บน production และปฏิเสธ production ที่ data layer กลายเป็น demo เพราะ config ไม่ครบ

`schema.sql` มี baseline ของ chat tables สำหรับ database ใหม่ แต่ **ยังต้องรัน v9** เพื่อสร้าง functions, role, grants และ indexes ที่ใช้จริง `seed.sql` ไม่สร้างแชทหรือประวัติการสนทนา

รอบพัฒนานี้ใช้ฐานข้อมูลทดสอบภายในแยกจาก Supabase เพื่อทดสอบ SQL/สิทธิ์ ไม่ได้ยืนยัน catalog, grants หรือจำนวนตารางบน production ของคุณ

## 3. Env ที่ต้องเพิ่ม/ตรวจ

เครื่อง dev มี `.env.development.local` และ `.env.local` ที่ตั้ง DEMO_MODE=true อยู่ การเติม `.env` อย่างเดียวอาจถูก override ถ้าจะทดสอบ Supabase จริง ให้ตั้ง DEMO_MODE=false และปิด JSON demo ในไฟล์ที่มี priority สูงกว่าหรือใน process environment ด้วย ลำดับของ Next dev คือ process env → .env.development.local → .env.local → .env.development → .env

ไม่ใส่ API key ลง `NEXT_PUBLIC_*` ไม่ส่ง key ในแชท และไม่ใช้ placeholder secrets บน production ตัวอย่างมีแต่ชื่อ/ค่าที่ไม่เป็นความลับ:

```dotenv
# Production app URL and existing data mode
NEXT_PUBLIC_APP_URL=https://hr.ecloudtec.com
DEMO_MODE=false

# LINE Login channel that owns the LIFF apps
LINE_LOGIN_CHANNEL_ID=<LINE Login channel ID>
LINE_LOGIN_CHANNEL_SECRET=<LINE Login channel secret>
LINE_WEB_LOGIN_REDIRECT_URI=https://hr.ecloudtec.com/api/auth/line/callback

# Independent random secrets, at least 32 characters each
DASHBOARD_SESSION_SECRET=<random server-only secret>
LIFF_SESSION_SECRET=<random server-only secret>
WORKFORCE_REPORT_SIGNING_SECRET=<random server-only secret>

# OpenAI
OPENAI_API_KEY=<OpenAI project API key>
AI_MODEL=gpt-6.1-sol
OPENAI_STORE_RESPONSES=false

# Chat session defaults chosen by the owner
AI_CHAT_IDLE_TTL_SECONDS=28800
AI_CHAT_MAX_AGE_SECONDS=604800

# Existing Supabase configuration
NEXT_PUBLIC_SUPABASE_URL=<project URL without /rest/v1/>
SUPABASE_SERVICE_ROLE_KEY=<server-only service-role key>

# Optional existing AI credits, only after v8
AI_CREDITS_ENFORCED=false
```

`LINE_LOGIN_CHANNEL_SECRET` เป็น secret ของ LINE **Login** channel คนละอย่างกับ `LINE_CHANNEL_SECRET` ของ Messaging API อย่าใช้แทนกัน

`DASHBOARD_AUTH_USERNAME`, `DASHBOARD_AUTH_PASSWORD`, `DASHBOARD_ORG_ID` ใช้เฉพาะบัญชี owner แบบเดิม ไม่จำเป็นสำหรับ supervisor LINE Login และไม่ได้เลือกบริษัทให้ LINE user หากยังใช้บัญชีเดิมต้องตั้งทั้งสามและ signing secret ให้ครบ

`WORKFORCE_REPORT_SIGNING_SECRET` แยกออกจาก login secret ได้; ถ้าไม่ได้ตั้ง ระบบใช้ dashboard/LIFF signing secret ที่ยาวพอ แต่ไม่ยอมใช้ค่าว่างหรือ fallback ที่รู้ได้บน production

`ANTHROPIC_API_KEY` ไม่มี caller ใน AI ใหม่ ไม่ต้องเพิ่มหรือเปลี่ยนเพื่อการทำงานนี้ หากเก็บ key เดิมไว้ก็ไม่ถูกใช้จาก runtime ใหม่

`OPENAI_STORE_RESPONSES=false` ปิดการเก็บ responses ฝั่ง provider แต่ memory ของแอปยังอยู่ใน Supabase Session adapter โหลดการถามตอบ 10 รอบล่าสุดจาก history ที่อยู่ใน actor/scope ปัจจุบัน ไม่เชื่อ previous_response_id ที่ browser ส่งมา ถ้าต้องการ provider-side retention ตามตัวอย่าง API ของคุณ ให้เปลี่ยนเป็น true โดยทราบว่าเป็นคนละอย่างกับการเก็บ chat ใน DB

`WORKFORCE_ASSISTANT_AUDIT_ENABLED` และ `WORKFORCE_ASSISTANT_MAX_OUTPUT_TOKENS` เป็น settings ของ implementation เดิม ไม่ควบคุม runtime ใหม่ Chat turns/report links เก็บใน v9 และ agent output budget กำหนดใน `src/lib/ai/config.ts` / `runtime.ts`

Shared quota เดิมของ Workforce Assistant ยังใช้ได้:

```dotenv
WORKFORCE_ASSISTANT_SHARED_RATE_LIMIT=true
WORKFORCE_ASSISTANT_SHARED_RATE_LIMIT_REQUIRED=true
```

สอง flag นี้ต้องมี v7 และ Supabase config พร้อม ไม่ใช้กับ isolated demo ที่ต้องไม่แตะ DB จริง ค่า credits, quota และผู้ใช้ที่มีสิทธิ์ ไม่ได้ขึ้นกับโมเดล token price โดยตรง

`DASHBOARD_ANALYTICS_DEMO` ไม่เป็นทางลัดเปิดข้อมูลจริงโดยไม่ login แล้ว `DASHBOARD_WORKFORCE_JSON_DEMO` ใช้กับ source เดโมเดิมเฉพาะ organization analytics; สำหรับระบบลูกค้าจริงแนะนำ false เพื่อให้หน้า monitor กับ query tool อ่าน database ของลูกค้า

## 4. ตั้งค่า LINE Console และ Vercel

1. ใน LINE Developers เปิด LINE Login channel เดียวกับ LIFF ที่ผูกบัญชีพนักงาน ตรวจว่า channel/provider ใช้ identity ที่ตรงกับ Messaging API ของ OA ตามการตั้งค่าเดิม
2. เพิ่ม callback URL แบบตรงตัว `https://hr.ecloudtec.com/api/auth/line/callback` ใน LINE Login settings หากใช้ Vercel alias ให้ตั้ง APP_URL/redirect URI เป็น host นั้นและเพิ่ม callback ของ host นั้นให้ตรงกัน
3. ตรวจ scope `openid profile` ของ login และ `openid` ของ LIFF ต้องมี LINE_LOGIN_CHANNEL_ID กับ LIFF_SESSION_SECRET สำหรับ LIFF เดิมด้วย
4. ตั้ง env บน Vercel scope Production; Preview มี config ของตัวเองและมักมี Deployment Protection ซึ่ง LINE เข้าไม่ถึง เลือก public host ที่ระบบใช้งานจริง
5. apply SQL ด้วยตัวเองก่อนเปิดใช้ features ที่พึ่ง RPC แล้ว deploy source ชุดนี้พร้อม package.json/package-lock.json
6. Redeploy หลังแก้ env โดยเฉพาะ NEXT_PUBLIC_* ที่ถูก inline ตอน build
7. ทดลอง LINE Login จริงด้วย owner และ supervisor คนละบัญชี ยืนยันบริษัท/ชื่อ/team ใน sidebar และรายชื่อคนที่เห็น ตรวจว่าผู้ไม่มีสิทธิ์หรือ inactive ถูกปฏิเสธ
8. ตรวจ AI หนึ่งคำถามกับข้อมูลจริงที่ทราบคำตอบ ถามต่อ refresh หน้า reset และลองสอง tabs ต้องยังมี session ที่ใช้งานได้เพียงหนึ่ง session

ในรอบนี้ไม่มีการเพิ่ม env จริง, apply Supabase migration หรือ deploy ผู้ใช้เป็นผู้ทำขั้นตอนเหล่านี้

## 5. ขอบเขต query และงบการประมวลผล

- source catalog: hr_employees, hr_attendance, hr_leave, hr_overtime, hr_contacts, hr_schedule และ hr_payroll เฉพาะผู้มีสิทธิ์ระดับองค์กร
- Single SELECT, JOIN ไม่เกิน 3 sources, WHERE/GROUP BY/HAVING/ORDER BY และ approved aggregates/text/date functions
- ไม่อนุญาต writes, SELECT INTO, schema-qualified tables, subqueries/CTE, system tables, arbitrary functions หรือ SQL จาก user ที่ bypass validation
- Query เดิมที่ error ถูกส่งเป็น structured error ให้โมเดลแก้ใหม่ สูงสุด 3 SQL executions รวมรอบซ่อม Agent สูงสุด 6 turns และ 120 วินาทีต่อ request
- ตัว app มี HTTP query deadline 3.5s และ RPC มี function-level statement_timeout 3s ซึ่งต้องใช้ PostgREST 12+ ที่ hoist setting ก่อนเริ่ม query; การทดสอบ WASM ไม่ยืนยัน native timeout cancellation ดู header v9 และ [PostgREST transaction settings](https://postgrest.org/en/v12/references/transactions.html)
- จำกัดผลไม่เกิน 200 rows และ 64 KiB; ถ้า truncated ต้องแจ้งว่ารายการไม่ครบ ใช้ COUNT/SUM/GROUP BY เมื่อต้องการยอดรวม
- No-key mode ไม่แสดงคำตอบเสมือนค้นข้อมูลสำเร็จ; API ตอบ 503 ก่อนหักเครดิต แจ้งว่า AI ยังไม่พร้อม ต้องเพิ่ม OPENAI_API_KEY เพื่อใช้ LLM จริง
- SDK tracing ถูกปิด เพื่อลดการส่ง employee/query data ไป tracing service โดยไม่ตั้งใจ

SQL result เป็นหลักฐานสำหรับคำตอบ ไม่ใช่การรับรองความหมายของ metric ทุกกรณี เช่น JOIN ที่ไม่ถูกต้องอาจนับซ้ำ คำถาม/period ที่ชัดและตรวจยอดกับ source ยังสำคัญ

## 6. การตรวจและข้อจำกัดก่อน production

อ่านผล validation ที่บันทึกตอนส่งงาน อย่าถือว่า type-check/build หรือ local SQL ผ่านแปลว่า LINE channel/OpenAI project/Supabase live configuration พร้อมแล้ว

จุดที่ยังต้องตรวจสดด้วยบัญชีของคุณ:

- LINE OAuth login/callback และ ID token ของ channel จริง
- OpenAI project เข้าถึง gpt-6.1-sol ได้และรับ reasoning/stream/tool schema ที่ใช้จริง
- v9 apply บน Supabase console สำเร็จตามสิทธิ์ role/function ของ project
- timeout, payroll permissions, team/organization scoping และ quota บน deployment จริง
- พฤติกรรม legacy LIFF server actions เดิมที่ยังเชื่อ client identity ไม่ได้ถูกแก้ทั้งหมดจากการเพิ่ม webapp/AI ครั้งนี้

รายงานเก่าและ chat session ที่ถูกปิดไม่ได้เป็น active memory ให้เริ่ม session ใหม่ผ่าน reset ระบบไม่เปิดให้ user เลือก session ID/actor ID เพื่อเข้าประวัติของคนอื่น ไม่มี permanent personal memory หรือ knowledge-base upload ในงานนี้

## 7. แหล่งอ้างอิงที่ใช้เลือก implementation

- OpenAI Agents SDK รองรับ Session interface ที่ back ด้วย storage ของแอปได้ เลือก Supabase เพื่อใช้ datastore เดิมและทำ active-session/lease transaction ฝั่งเรา: https://openai.github.io/openai-agents-js/guides/sessions/
- LangGraph มี Postgres checkpointer แต่ต้องเพิ่มการเชื่อมต่อและ checkpoint tables; ในงานนี้เลือก SDK Session adapter ที่เข้ากับ existing Supabase HTTP/RPC layer: https://docs.langchain.com/oss/javascript/langgraph/add-memory
- โมเดล gpt-6.1-sol ใช้ Responses API สำหรับ tool calling และรองรับ medium reasoning: https://developers.openai.com/api/docs/models/gpt-6.1-sol
- LINE web Login authorization-code/state/nonce: https://developers.line.biz/en/docs/line-login/integrate-line-login/


## 8. ผลตรวจ implementation ในเครื่อง

- TypeScript type-check และ production build ผ่าน
- Existing workforce analytics/guardrail assertions ผ่าน
- Auth tests: signed member claims, tenant UUID validation, tampered/expired/cross-purpose cookie, safe redirect และ proxy-origin CSRF checks ผ่าน
- OpenAI Agents SDK mock Model test: SQL error → repair → answer, recent memory, cancel, 3 SQL executions/6 turns และปฏิเสธตัวเลข/ชื่อ/metric ที่ไม่มีหลักฐานผ่าน ไม่เรียก provider จริง
- SQL/session tests: safe AST, scoped SELECTs, salary denial, one-active lease, replay, reset race, expiry, scope narrowing และ fail-closed production storage ผ่าน
- PostgreSQL/PGlite: apply v9 ซ้ำ, managed non-superuser role ownership, RPC/function ACL, tenant/team/payroll isolation, canonical date/JOIN/aggregate queries และ UTF-8 cap ผ่าน; timer cancellation ยังไม่ได้พิสูจน์บน native Supabase
- HTTP dev server: supervisor เห็น EMP001/003/007/010 เท่านั้น, หน้าการเงิน/ตั้งค่า/ติดตั้งถูกปฏิเสธ, Excel ไม่มี finance/outside-team rows, owner เปิดหน้าระดับองค์กรได้, session GET ใช้ id เดิม/reset เปลี่ยน id และปฏิเสธ cross-origin
- Browser: login ใน isolated demo, dashboard render, session reset หลังแก้ proxy origin, no-key setup error; ส่วน LINE Login จริงและ OpenAI live ยังไม่ได้ตรวจ เพราะไม่มี credential ของงานนี้

ไฟล์ภาพตัวอย่างอยู่ `.artifacts/verification/supervisor-webapp-overview.png` และเป็นข้อมูล demo ไม่ใช่ tenant จริง
