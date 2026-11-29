-- EC AIHR (eCloudtec Thailand) — Database Schema
-- Run in Supabase SQL Editor in this exact order.

-- 1. Organizations (Factories)
CREATE TABLE IF NOT EXISTS organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  timezone TEXT DEFAULT 'Asia/Bangkok',
  thai_tax_id TEXT,
  geofence_lat NUMERIC(10,8),
  geofence_lng NUMERIC(11,8),
  geofence_radius NUMERIC DEFAULT 100,
  geofence_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 2. Employees
CREATE TABLE IF NOT EXISTS employees (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
  line_user_id TEXT UNIQUE,
  employee_code TEXT UNIQUE,
  name_th TEXT,
  name_en TEXT,
  name_zh TEXT,
  role TEXT CHECK (role IN ('employee','supervisor','hr','executive')) DEFAULT 'employee',
  department TEXT,
  position TEXT,
  shift_group TEXT,
  base_salary NUMERIC,
  bank_account TEXT,
  sso_number TEXT,
  tax_profile JSONB NOT NULL DEFAULT '{
    "personal_allowance": 60000,
    "spouse_allowance": 0,
    "child_allowance": 0,
    "parent_allowance": 0,
    "insurance_deduction": 0,
    "provident_fund_deduction": 0,
    "other_deductions": 0
  }'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 3. Shifts
CREATE TABLE IF NOT EXISTS shifts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  break_minutes INTEGER DEFAULT 60
);

-- 4. Employee Shifts (daily assignment)
CREATE TABLE IF NOT EXISTS employee_shifts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID REFERENCES employees(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  shift_id UUID REFERENCES shifts(id),
  overtime_hours_calculated NUMERIC DEFAULT 0
);

-- 5. Attendance Logs
CREATE TABLE IF NOT EXISTS attendance_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID REFERENCES employees(id) ON DELETE CASCADE,
  timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  type TEXT CHECK (type IN ('in','out')) NOT NULL,
  latitude NUMERIC(10,8),
  longitude NUMERIC(11,8),
  ip_address TEXT,
  status TEXT CHECK (status IN ('ontime','late','absent','early')) DEFAULT 'ontime',
  photo_url TEXT,
  geofence_distance_m NUMERIC(10,2),
  geofence_result TEXT NOT NULL DEFAULT 'disabled'
    CHECK (geofence_result IN ('disabled','inside','outside','missing_location','unconfigured'))
);

-- 6. Leave Requests
CREATE TABLE IF NOT EXISTS leave_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID REFERENCES employees(id) ON DELETE CASCADE,
  leave_type TEXT CHECK (leave_type IN ('annual','sick','maternity','personal')) NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  days NUMERIC NOT NULL,
  status TEXT CHECK (status IN ('pending','approved','rejected')) DEFAULT 'pending',
  approver_id UUID REFERENCES employees(id),
  reason TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 7. Overtime Requests
CREATE TABLE IF NOT EXISTS overtime_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID REFERENCES employees(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  hours NUMERIC NOT NULL,
  reason TEXT,
  status TEXT CHECK (status IN ('pending','approved','rejected')) DEFAULT 'pending',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 8. Payrolls
CREATE TABLE IF NOT EXISTS payrolls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID REFERENCES employees(id) ON DELETE CASCADE,
  month_year TEXT NOT NULL,
  base_pay NUMERIC,
  ot_pay NUMERIC,
  ssf_deduction NUMERIC,
  tax_deduction NUMERIC,
  allowance_pay NUMERIC NOT NULL DEFAULT 0,
  bonus_pay NUMERIC NOT NULL DEFAULT 0,
  other_income NUMERIC NOT NULL DEFAULT 0,
  other_deductions NUMERIC NOT NULL DEFAULT 0,
  gross_pay NUMERIC NOT NULL DEFAULT 0,
  employer_sso_contribution NUMERIC NOT NULL DEFAULT 0,
  taxable_income NUMERIC NOT NULL DEFAULT 0,
  annualized_taxable_income NUMERIC NOT NULL DEFAULT 0,
  annual_tax NUMERIC NOT NULL DEFAULT 0,
  tax_method TEXT NOT NULL DEFAULT 'thai_pit_annualized',
  calculation_version TEXT NOT NULL DEFAULT 'TH-2026.1',
  calculation_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  calculated_at TIMESTAMPTZ,
  calculation_status TEXT NOT NULL DEFAULT 'estimate'
    CHECK (calculation_status IN ('estimate','reviewed','file_ready','paid','void')),
  reviewed_by_id UUID REFERENCES employees(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  override_reason TEXT,
  net_pay NUMERIC,
  payslip_pdf_url TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 9. Performance Reviews
CREATE TABLE IF NOT EXISTS performance_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID REFERENCES employees(id) ON DELETE CASCADE,
  review_date DATE NOT NULL,
  kpi_score NUMERIC,
  notes TEXT
);

-- 10. Notifications
CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID REFERENCES employees(id) ON DELETE CASCADE,
  line_message_id TEXT,
  type TEXT,
  message TEXT,
  read BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 11. AI Agent Interactions (audit log)
CREATE TABLE IF NOT EXISTS ai_agent_interactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
  employee_id UUID REFERENCES employees(id) ON DELETE SET NULL,
  channel TEXT CHECK (channel IN ('line','dashboard','liff')) DEFAULT 'line',
  user_message TEXT,
  agent_response TEXT,
  tools_used JSONB,
  openai_response_id TEXT,
  model TEXT,
  report_slug TEXT UNIQUE,
  report_payload JSONB,
  response_source TEXT CHECK (response_source IN ('openai','deterministic')),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_attendance_employee_ts ON attendance_logs(employee_id, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_employees_org ON employees(org_id);
CREATE INDEX IF NOT EXISTS idx_leave_status ON leave_requests(status);
CREATE INDEX IF NOT EXISTS idx_employee_line ON employees(line_user_id);
CREATE INDEX IF NOT EXISTS idx_ai_agent_interactions_org_created
  ON ai_agent_interactions(org_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_agent_interactions_response
  ON ai_agent_interactions(openai_response_id)
  WHERE openai_response_id IS NOT NULL;

-- Row Level Security
ALTER TABLE employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE leave_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE overtime_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE payrolls ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_agent_interactions ENABLE ROW LEVEL SECURITY;

-- Note: define RLS policies in Supabase Dashboard.
-- Policy patterns:
--   employee: can SELECT own row, own attendance, own leave/OT, own payroll
--   supervisor: can SELECT same-department rows + UPDATE leave/OT status
--   hr: full SELECT/INSERT/UPDATE/DELETE within org
--   executive: read-only across org

-- 12-13. Durable agent conversations. Apply v9 after the baseline for scoped
-- query roles/RPCs and the one-active-session/index guarantees. No HR seeds.
CREATE TABLE IF NOT EXISTS public.ai_chat_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  actor_employee_id UUID REFERENCES public.employees(id) ON DELETE CASCADE,
  actor_kind TEXT NOT NULL CHECK (actor_kind IN ('employee','owner')),
  actor_key TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('organization','team','self')),
  scope_fingerprint TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed','expired')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_activity_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  idle_expires_at TIMESTAMPTZ NOT NULL,
  closed_at TIMESTAMPTZ,
  close_reason TEXT,
  lease_token UUID,
  lease_expires_at TIMESTAMPTZ,
  lease_turn_id UUID
);
CREATE TABLE IF NOT EXISTS public.ai_chat_turns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES public.ai_chat_sessions(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL CHECK (length(request_id) BETWEEN 1 AND 128),
  channel TEXT NOT NULL CHECK (channel IN ('web','liff','line')),
  user_message TEXT NOT NULL CHECK (length(user_message) BETWEEN 1 AND 8000),
  assistant_answer TEXT CHECK (length(assistant_answer) <= 24000),
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed','failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  UNIQUE (session_id,request_id)
);
ALTER TABLE public.ai_chat_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_chat_turns ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_chat_sessions,public.ai_chat_turns FROM PUBLIC,anon,authenticated;
