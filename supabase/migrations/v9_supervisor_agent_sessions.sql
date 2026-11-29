-- EC AIHR v9: scoped read-only agent SQL and durable cross-channel conversations.
-- Apply manually AFTER v7 (v8 is optional). This file never seeds HR data.
-- Supabase SQL Editor uses the postgres role. Review role privileges before applying.
-- The API uses PostgREST 12+ hoisted transaction settings: statement_timeout
-- must be in db-hoisted-tx-settings (the default). PostgreSQL function SET alone
-- does not start a timer for an already-running statement. Direct SQL callers
-- must SET LOCAL statement_timeout='3s' BEFORE calling the query RPC.
-- See https://postgrest.org/en/v12/references/transactions.html
BEGIN;

CREATE SCHEMA IF NOT EXISTS ai_private;
REVOKE ALL ON SCHEMA ai_private FROM PUBLIC, anon, authenticated, service_role;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ec_ai_sql_reader') THEN
    CREATE ROLE ec_ai_sql_reader NOLOGIN NOINHERIT NOBYPASSRLS;
  END IF;
END $$;
-- CREATEROLE cannot ALTER even the NOBYPASSRLS attribute on managed Postgres.
-- New roles are created without bypass; an existing bypass role is rejected.
ALTER ROLE ec_ai_sql_reader NOLOGIN NOINHERIT;
-- The migration runner must be a member of the new owner role before changing
-- function ownership on managed Postgres. Membership is never granted in reverse.
GRANT ec_ai_sql_reader TO postgres;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ec_ai_sql_reader;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='ec_ai_sql_reader' AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) THEN
    RAISE EXCEPTION 'ec_ai_sql_reader must not have administrative privileges';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m') AND has_table_privilege('ec_ai_sql_reader',c.oid,'SELECT')) THEN
    RAISE EXCEPTION 'ec_ai_sql_reader inherits unexpected base-table access; review PUBLIC grants before applying v9';
  END IF;
END $$;
GRANT USAGE ON SCHEMA ai_private TO ec_ai_sql_reader;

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
-- One active conversation for a person, even if their employee moves organization.
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_chat_one_active_actor
  ON public.ai_chat_sessions(actor_key) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_ai_chat_org_actor ON public.ai_chat_sessions(org_id,actor_key,created_at DESC);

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
CREATE INDEX IF NOT EXISTS idx_ai_chat_turn_history ON public.ai_chat_turns(session_id,created_at DESC) WHERE status='completed';
ALTER TABLE public.ai_chat_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_chat_turns ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_chat_sessions,public.ai_chat_turns FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.ai_chat_sessions,public.ai_chat_turns TO service_role;

-- Identity arguments come only from authenticated server code. The model never
-- supplies them. Actual organization/roster/payroll permission is re-derived here.
CREATE OR REPLACE FUNCTION ai_private.resolve_scope(
  p_org_id UUID,p_actor_employee_id UUID,p_actor_kind TEXT,p_scope TEXT,p_can_view_payroll BOOLEAN
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE o public.organizations%ROWTYPE; a public.employees%ROWTYPE; ids UUID[];
  admin BOOLEAN := FALSE; payroll BOOLEAN; actor_key TEXT;
BEGIN
  SELECT * INTO o FROM public.organizations WHERE id=p_org_id;
  IF NOT FOUND OR o.is_active IS DISTINCT FROM TRUE
    OR (o.tier='free' AND o.trial_ends_at < NOW()) THEN
    RAISE EXCEPTION 'scope_denied' USING ERRCODE='42501';
  END IF;
  IF p_actor_kind NOT IN ('employee','owner') OR p_scope NOT IN ('organization','team','self') THEN
    RAISE EXCEPTION 'scope_denied' USING ERRCODE='42501';
  END IF;
  IF p_actor_employee_id IS NOT NULL THEN
    SELECT * INTO a FROM public.employees WHERE id=p_actor_employee_id AND org_id=p_org_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'scope_denied' USING ERRCODE='42501'; END IF;
  END IF;
  IF p_actor_kind='owner' THEN
    IF p_actor_employee_id IS NOT NULL AND o.owner_employee_id IS DISTINCT FROM p_actor_employee_id THEN
      RAISE EXCEPTION 'scope_denied' USING ERRCODE='42501';
    END IF;
    admin := TRUE;
  ELSE
    IF a.id IS NULL OR a.account_status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'scope_denied' USING ERRCODE='42501';
    END IF;
    admin := a.role IN ('hr','executive') OR o.owner_employee_id=a.id;
  END IF;
  IF p_scope='organization' AND NOT COALESCE(admin,FALSE) THEN
    RAISE EXCEPTION 'scope_denied' USING ERRCODE='42501';
  END IF;
  IF p_scope='team' AND (a.id IS NULL OR (NOT COALESCE(admin,FALSE) AND a.is_supervisor IS DISTINCT FROM TRUE AND a.role<>'supervisor')) THEN
    RAISE EXCEPTION 'scope_denied' USING ERRCODE='42501';
  END IF;
  SELECT COALESCE(array_agg(e.id ORDER BY e.id),'{}'::UUID[]) INTO ids
  FROM public.employees e WHERE e.org_id=p_org_id AND (
    p_scope='organization' OR (p_scope='self' AND e.id=a.id) OR
    (p_scope='team' AND (
      e.id=ANY(COALESCE(a.subordinate_ids,'{}'::UUID[])) OR
      e.leave_supervisor_id=a.id OR e.ot_supervisor_id=a.id OR e.contact_supervisor_id=a.id
    ))
  );
  actor_key := CASE WHEN a.id IS NOT NULL THEN 'employee:'||a.id ELSE 'owner:'||p_org_id END;
  payroll := p_scope='organization' AND COALESCE(admin,FALSE) AND COALESCE(p_can_view_payroll,FALSE);
  RETURN jsonb_build_object('actorKey',actor_key,'employeeIds',to_jsonb(ids),'canViewPayroll',payroll,'timezone',o.timezone,
    'fingerprint',md5(p_org_id::TEXT||':'||p_scope||':'||COALESCE(a.role,'owner')||':'||payroll::TEXT||':'||ids::TEXT));
END $$;

-- Non-mutating scope lookup for report access. Fingerprints must cover the full
-- DB roster, not an API list that might be truncated by PostgREST Max Rows.
CREATE OR REPLACE FUNCTION public.ai_agent_scope(
  p_org_id UUID,p_actor_employee_id UUID,p_actor_kind TEXT,p_scope TEXT,p_can_view_payroll BOOLEAN
) RETURNS JSONB LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  SELECT ai_private.resolve_scope(p_org_id,p_actor_employee_id,p_actor_kind,p_scope,p_can_view_payroll);
$$;

CREATE OR REPLACE FUNCTION ai_private.session_json(s public.ai_chat_sessions)
RETURNS JSONB LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT jsonb_build_object('id',s.id,'createdAt',s.created_at,'lastActivityAt',s.last_activity_at,
    'expiresAt',s.expires_at,'idleExpiresAt',s.idle_expires_at);
$$;

CREATE OR REPLACE FUNCTION ai_private.history(p_session_id UUID)
RETURNS JSONB LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  SELECT COALESCE(jsonb_agg(item ORDER BY created_at,id,ordinal),'[]'::JSONB)
  FROM (SELECT t.created_at,t.id,v.ordinal,v.item FROM (
    SELECT id,created_at,user_message,assistant_answer,metadata FROM public.ai_chat_turns
    WHERE session_id=p_session_id AND status='completed' ORDER BY created_at DESC,id DESC LIMIT 10
  ) t CROSS JOIN LATERAL (VALUES
    (1,jsonb_build_object('role','user','content',t.user_message)),
    (2,jsonb_build_object('role','assistant','content',t.assistant_answer,'reportUrl',t.metadata->'reportUrl','source',t.metadata->'source','toolsUsed',t.metadata->'toolsUsed'))
  ) v(ordinal,item)) history;
$$;

CREATE OR REPLACE FUNCTION ai_private.ensure_session(
  p_org_id UUID,p_actor_employee_id UUID,p_actor_kind TEXT,p_scope TEXT,p_can_view_payroll BOOLEAN,
  p_idle_seconds INTEGER,p_max_age_seconds INTEGER,p_reset BOOLEAN DEFAULT FALSE
) RETURNS public.ai_chat_sessions LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE ctx JSONB; s public.ai_chat_sessions%ROWTYPE; now_at TIMESTAMPTZ:=clock_timestamp();
  idle_s INTEGER:=LEAST(604800,GREATEST(60,COALESCE(p_idle_seconds,28800)));
  age_s INTEGER:=LEAST(2592000,GREATEST(3600,COALESCE(p_max_age_seconds,604800)));
BEGIN
  ctx:=ai_private.resolve_scope(p_org_id,p_actor_employee_id,p_actor_kind,p_scope,p_can_view_payroll);
  PERFORM pg_advisory_xact_lock(hashtextextended(ctx->>'actorKey',0));
  SELECT * INTO s FROM public.ai_chat_sessions WHERE actor_key=ctx->>'actorKey' AND status='active' FOR UPDATE;
  IF FOUND AND (p_reset OR s.org_id<>p_org_id OR s.scope_fingerprint<>ctx->>'fingerprint'
    OR s.expires_at<=now_at OR s.idle_expires_at<=now_at) THEN
    UPDATE public.ai_chat_sessions SET status=CASE WHEN p_reset THEN 'closed' ELSE 'expired' END,
      closed_at=now_at,close_reason=CASE WHEN p_reset THEN 'reset' ELSE 'expiry_or_scope_changed' END,
      lease_token=NULL,lease_turn_id=NULL,lease_expires_at=NULL WHERE id=s.id;
    UPDATE public.ai_chat_turns SET status='failed',completed_at=now_at WHERE session_id=s.id AND status='pending';
    s.id:=NULL;
  END IF;
  IF s.id IS NULL THEN
    INSERT INTO public.ai_chat_sessions(org_id,actor_employee_id,actor_kind,actor_key,scope,scope_fingerprint,expires_at,idle_expires_at)
    VALUES(p_org_id,p_actor_employee_id,p_actor_kind,ctx->>'actorKey',p_scope,ctx->>'fingerprint',
      now_at+make_interval(secs=>age_s),now_at+make_interval(secs=>LEAST(idle_s,age_s))) RETURNING * INTO s;
  END IF;
  RETURN s;
END $$;

CREATE OR REPLACE FUNCTION public.ai_chat_get_session(
  p_org_id UUID,p_actor_employee_id UUID,p_actor_kind TEXT,p_scope TEXT,p_can_view_payroll BOOLEAN,
  p_idle_seconds INTEGER DEFAULT 28800,p_max_age_seconds INTEGER DEFAULT 604800,p_reset BOOLEAN DEFAULT FALSE
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s public.ai_chat_sessions%ROWTYPE;
BEGIN
  s:=ai_private.ensure_session(p_org_id,p_actor_employee_id,p_actor_kind,p_scope,p_can_view_payroll,p_idle_seconds,p_max_age_seconds,p_reset);
  RETURN jsonb_build_object('session',ai_private.session_json(s),'messages',ai_private.history(s.id));
END $$;

CREATE OR REPLACE FUNCTION public.ai_chat_begin_turn(
  p_org_id UUID,p_actor_employee_id UUID,p_actor_kind TEXT,p_scope TEXT,p_can_view_payroll BOOLEAN,
  p_channel TEXT,p_request_id TEXT,p_message TEXT,p_idle_seconds INTEGER DEFAULT 28800,
  p_max_age_seconds INTEGER DEFAULT 604800,p_lease_seconds INTEGER DEFAULT 180
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s public.ai_chat_sessions%ROWTYPE; t public.ai_chat_turns%ROWTYPE; token UUID:=gen_random_uuid(); now_at TIMESTAMPTZ:=clock_timestamp();
BEGIN
  IF p_channel NOT IN ('web','liff','line') OR length(p_request_id) NOT BETWEEN 1 AND 128
    OR length(btrim(p_message)) NOT BETWEEN 1 AND 8000 THEN
    RAISE EXCEPTION 'invalid_chat_request' USING ERRCODE='22023';
  END IF;
  s:=ai_private.ensure_session(p_org_id,p_actor_employee_id,p_actor_kind,p_scope,p_can_view_payroll,p_idle_seconds,p_max_age_seconds);
  SELECT * INTO t FROM public.ai_chat_turns WHERE session_id=s.id AND request_id=p_request_id;
  IF FOUND AND t.user_message<>p_message THEN RAISE EXCEPTION 'request_id_conflict' USING ERRCODE='22023'; END IF;
  IF t.status='completed' THEN
    RETURN jsonb_build_object('status','duplicate','session',ai_private.session_json(s),'history',ai_private.history(s.id),
      'cachedAnswer',t.assistant_answer,'cachedMetadata',t.metadata);
  END IF;
  IF s.lease_token IS NOT NULL AND s.lease_expires_at>now_at THEN
    RETURN jsonb_build_object('status','busy','session',ai_private.session_json(s),'history',ai_private.history(s.id));
  END IF;
  IF s.lease_turn_id IS NOT NULL THEN
    UPDATE public.ai_chat_turns SET status='failed',completed_at=now_at WHERE id=s.lease_turn_id AND status='pending';
  END IF;
  INSERT INTO public.ai_chat_turns(session_id,request_id,channel,user_message)
    VALUES(s.id,p_request_id,p_channel,p_message)
    ON CONFLICT(session_id,request_id) DO UPDATE SET status='pending',completed_at=NULL,channel=EXCLUDED.channel
    RETURNING * INTO t;
  UPDATE public.ai_chat_sessions SET lease_token=token,lease_turn_id=t.id,
    lease_expires_at=now_at+make_interval(secs=>LEAST(300,GREATEST(30,COALESCE(p_lease_seconds,180)))),
    last_activity_at=now_at,idle_expires_at=LEAST(expires_at,now_at+make_interval(secs=>LEAST(604800,GREATEST(60,p_idle_seconds))))
    WHERE id=s.id RETURNING * INTO s;
  RETURN jsonb_build_object('status','acquired','session',ai_private.session_json(s),'turnId',t.id,
    'leaseToken',token,'requestId',p_request_id,'history',ai_private.history(s.id));
END $$;

CREATE OR REPLACE FUNCTION public.ai_chat_finish_turn(
  p_org_id UUID,p_actor_employee_id UUID,p_actor_kind TEXT,p_scope TEXT,p_can_view_payroll BOOLEAN,
  p_session_id UUID,p_turn_id UUID,p_lease_token UUID,p_answer TEXT DEFAULT NULL,
  p_metadata JSONB DEFAULT '{}'::JSONB,p_failed BOOLEAN DEFAULT FALSE,p_idle_seconds INTEGER DEFAULT 28800
) RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE ctx JSONB; s public.ai_chat_sessions%ROWTYPE; now_at TIMESTAMPTZ:=clock_timestamp();
BEGIN
  ctx:=ai_private.resolve_scope(p_org_id,p_actor_employee_id,p_actor_kind,p_scope,p_can_view_payroll);
  PERFORM pg_advisory_xact_lock(hashtextextended(ctx->>'actorKey',0));
  SELECT * INTO s FROM public.ai_chat_sessions WHERE id=p_session_id FOR UPDATE;
  IF NOT FOUND OR s.status<>'active' OR s.actor_key<>ctx->>'actorKey' OR s.org_id<>p_org_id
    OR s.scope_fingerprint<>ctx->>'fingerprint' OR s.expires_at<=now_at OR s.idle_expires_at<=now_at
    OR s.lease_token IS DISTINCT FROM p_lease_token OR s.lease_turn_id IS DISTINCT FROM p_turn_id
    OR s.lease_expires_at<=now_at THEN RETURN FALSE; END IF;
  IF NOT p_failed AND (p_answer IS NULL OR length(p_answer) NOT BETWEEN 1 AND 24000 OR octet_length(p_metadata::TEXT)>32768) THEN
    RAISE EXCEPTION 'invalid_chat_completion' USING ERRCODE='22023';
  END IF;
  UPDATE public.ai_chat_turns SET status=CASE WHEN p_failed THEN 'failed' ELSE 'completed' END,
    assistant_answer=CASE WHEN p_failed THEN NULL ELSE p_answer END,
    metadata=CASE WHEN p_failed THEN '{}'::JSONB ELSE COALESCE(p_metadata,'{}'::JSONB) END,completed_at=now_at
    WHERE id=p_turn_id AND session_id=s.id AND status='pending';
  IF NOT FOUND THEN RETURN FALSE; END IF;
  UPDATE public.ai_chat_sessions SET lease_token=NULL,lease_turn_id=NULL,lease_expires_at=NULL,
    last_activity_at=now_at,idle_expires_at=LEAST(expires_at,now_at+make_interval(secs=>LEAST(604800,GREATEST(60,p_idle_seconds)))) WHERE id=s.id;
  RETURN TRUE;
END $$;

-- Independent DB guard: it receives only AST-regenerated SQL from the app, but
-- still refuses writes, schema escapes, nested queries, functions and huge SQL.
CREATE OR REPLACE FUNCTION ai_private.validate_select(p_sql TEXT) RETURNS VOID
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE check_sql TEXT; match TEXT[]; relation TEXT;
BEGIN
  IF p_sql IS NULL OR length(p_sql)>8000 THEN RAISE EXCEPTION 'invalid_sql' USING ERRCODE='22023'; END IF;
  check_sql:=regexp_replace(p_sql,'''([^'']|'''')*''','''''','g');
  check_sql:=regexp_replace(check_sql,'"([a-z_][a-z0-9_]*)"','\1','gi');
  IF check_sql !~* '^\s*SELECT\s' OR check_sql ~ '(;|--|/\*|\*/|\$|\\)'
    OR check_sql ~* '\m(with|insert|update|delete|merge|drop|alter|create|truncate|copy|grant|revoke|execute|call|do|into|for|union|intersect|except|lateral|operator|collate|over|filter|within|pg_[a-z0-9_]*|information_schema|public|ai_private|current_user|session_user|current_role|current_schema|current_catalog)\M'
    OR (SELECT count(*) FROM regexp_matches(check_sql,'\mselect\M','gi'))<>1
    OR check_sql ~* '\m(from|join)\M\s*\(' THEN
    RAISE EXCEPTION 'invalid_sql' USING ERRCODE='22023';
  END IF;
  FOR match IN SELECT regexp_matches(check_sql,'\m(from|join)\M\s+([a-z_][a-z0-9_]*)(\s*\.)?','gi') LOOP
    relation:=lower(match[2]);
    IF match[3] IS NOT NULL OR relation NOT IN ('hr_employees','hr_attendance','hr_leave','hr_overtime','hr_contacts','hr_schedule','hr_payroll') THEN
      RAISE EXCEPTION 'invalid_source' USING ERRCODE='22023';
    END IF;
  END LOOP;
  IF check_sql !~* '\mfrom\M\s+hr_' THEN RAISE EXCEPTION 'invalid_source' USING ERRCODE='22023'; END IF;
  FOR match IN SELECT regexp_matches(check_sql,'([a-z_][a-z0-9_]*)\s*\(','gi') LOOP
    IF lower(match[1]) NOT IN ('count','sum','avg','min','max','round','coalesce','nullif','abs','lower','upper','date_trunc','select','where','having','on','by','as','in','not','and','or','when','then','else') THEN
      RAISE EXCEPTION 'invalid_function' USING ERRCODE='22023';
    END IF;
  END LOOP;
  FOR match IN SELECT regexp_matches(check_sql,'::\s*([a-z_][a-z0-9_]*)','gi') LOOP
    IF lower(match[1]) NOT IN ('text','date','timestamp','timestamptz','integer','int','bigint','numeric','decimal','float','real','boolean','bool') THEN
      RAISE EXCEPTION 'invalid_cast' USING ERRCODE='22023';
    END IF;
  END LOOP;
END $$;

-- Runs as a role with SELECT grants only on the safe temporary snapshots.
-- It never inherits postgres/service_role permissions and cannot read base HR.
CREATE OR REPLACE FUNCTION ai_private.execute_select(p_sql TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_temp,pg_catalog SET statement_timeout='3s' AS $$
DECLARE row_value RECORD; item JSONB; rows JSONB:='[]'::JSONB; bytes INTEGER:=2; truncated BOOLEAN:=FALSE; count_rows INTEGER:=0;
BEGIN
  FOR row_value IN EXECUTE p_sql LOOP
    item:=to_jsonb(row_value);
    -- Reserve result metadata/column-list overhead inside the 64 KiB budget.
    IF count_rows>=200 OR bytes+octet_length(item::TEXT)+2>63488 THEN truncated:=TRUE; EXIT; END IF;
    rows:=rows||jsonb_build_array(item); bytes:=bytes+octet_length(item::TEXT)+2; count_rows:=count_rows+1;
  END LOOP;
  RETURN jsonb_build_object('ok',TRUE,'rows',rows,'rowCount',count_rows,'truncated',truncated,'source','supabase');
END $$;
GRANT CREATE ON SCHEMA ai_private TO ec_ai_sql_reader;
ALTER FUNCTION ai_private.execute_select(TEXT) OWNER TO ec_ai_sql_reader;
REVOKE CREATE ON SCHEMA ai_private FROM ec_ai_sql_reader;
REVOKE ALL ON FUNCTION ai_private.execute_select(TEXT) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION ai_private.execute_select(TEXT) TO postgres;

CREATE OR REPLACE FUNCTION public.execute_ai_readonly_query(
  p_org_id UUID,p_actor_employee_id UUID,p_actor_kind TEXT,p_scope TEXT,p_can_view_payroll BOOLEAN,p_sql TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET statement_timeout='3s' SET lock_timeout='1s' AS $$
DECLARE ctx JSONB; ids UUID[]; zone TEXT; result JSONB;
BEGIN
  PERFORM ai_private.validate_select(p_sql);
  ctx:=ai_private.resolve_scope(p_org_id,p_actor_employee_id,p_actor_kind,p_scope,p_can_view_payroll);
  SELECT COALESCE(array_agg(value::UUID),'{}'::UUID[]) INTO ids FROM jsonb_array_elements_text(ctx->'employeeIds');
  SELECT timezone INTO zone FROM public.organizations WHERE id=p_org_id;
  IF p_sql ~* '\mhr_payroll\M' AND (ctx->>'canViewPayroll')::BOOLEAN IS NOT TRUE THEN
    RAISE EXCEPTION 'scope_denied' USING ERRCODE='42501';
  END IF;
  CREATE TEMP TABLE hr_employees ON COMMIT DROP AS SELECT id AS employee_id,employee_code,name_th,name_en,department,position,role,account_status,is_supervisor,hire_date,employment_type FROM public.employees WHERE org_id=p_org_id AND id=ANY(ids);
  CREATE TEMP TABLE hr_attendance ON COMMIT DROP AS SELECT id,employee_id,timestamp,(timestamp AT TIME ZONE COALESCE(zone,'Asia/Bangkok'))::DATE AS date,type,status,source,geofence_result FROM public.attendance_logs WHERE employee_id=ANY(ids);
  CREATE TEMP TABLE hr_leave ON COMMIT DROP AS SELECT id,employee_id,leave_type,start_date,end_date,days,status FROM public.leave_requests WHERE employee_id=ANY(ids);
  CREATE TEMP TABLE hr_overtime ON COMMIT DROP AS SELECT id,employee_id,date,hours,status FROM public.overtime_requests WHERE employee_id=ANY(ids);
  CREATE TEMP TABLE hr_contacts ON COMMIT DROP AS SELECT id,employee_id,requested_date,time_start,time_end,status FROM public.contact_requests WHERE employee_id=ANY(ids);
  CREATE TEMP TABLE hr_schedule ON COMMIT DROP AS SELECT employee_id,date,entry_type,hours,is_supervisor_override FROM public.schedule_entries WHERE employee_id=ANY(ids);
  CREATE TEMP TABLE hr_payroll ON COMMIT DROP AS SELECT employee_id,month_year,base_pay,ot_pay,gross_pay,ssf_deduction,tax_deduction,other_deductions,net_pay,calculation_status FROM public.payrolls WHERE employee_id=ANY(ids) AND (ctx->>'canViewPayroll')::BOOLEAN;
  GRANT SELECT ON TABLE pg_temp.hr_employees,pg_temp.hr_attendance,pg_temp.hr_leave,pg_temp.hr_overtime,pg_temp.hr_contacts,pg_temp.hr_schedule,pg_temp.hr_payroll TO ec_ai_sql_reader;
  result:=ai_private.execute_select(p_sql);
  DROP TABLE pg_temp.hr_employees,pg_temp.hr_attendance,pg_temp.hr_leave,pg_temp.hr_overtime,pg_temp.hr_contacts,pg_temp.hr_schedule,pg_temp.hr_payroll;
  RETURN result;
EXCEPTION
  WHEN query_canceled THEN RETURN jsonb_build_object('ok',FALSE,'rows','[]'::JSONB,'rowCount',0,'truncated',FALSE,'source','supabase','error',jsonb_build_object('code','timeout','message','Query exceeded 3 seconds. Simplify the JOIN or aggregation.'));
  WHEN insufficient_privilege THEN RETURN jsonb_build_object('ok',FALSE,'rows','[]'::JSONB,'rowCount',0,'truncated',FALSE,'source','supabase','error',jsonb_build_object('code','scope_denied','message','This query is outside your current permissions.'));
  WHEN invalid_parameter_value THEN RETURN jsonb_build_object('ok',FALSE,'rows','[]'::JSONB,'rowCount',0,'truncated',FALSE,'source','supabase','error',jsonb_build_object('code','invalid_sql','message','Use a single SELECT with catalog sources and approved functions.'));
  WHEN OTHERS THEN RETURN jsonb_build_object('ok',FALSE,'rows','[]'::JSONB,'rowCount',0,'truncated',FALSE,'source','supabase','error',jsonb_build_object('code','query_error','message','Check the SQL catalog columns, data types, JOINs, and grouping.'));
END $$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ai_private FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.execute_ai_readonly_query(UUID,UUID,TEXT,TEXT,BOOLEAN,TEXT) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.ai_agent_scope(UUID,UUID,TEXT,TEXT,BOOLEAN) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.ai_chat_get_session(UUID,UUID,TEXT,TEXT,BOOLEAN,INTEGER,INTEGER,BOOLEAN) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.ai_chat_begin_turn(UUID,UUID,TEXT,TEXT,BOOLEAN,TEXT,TEXT,TEXT,INTEGER,INTEGER,INTEGER) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.ai_chat_finish_turn(UUID,UUID,TEXT,TEXT,BOOLEAN,UUID,UUID,UUID,TEXT,JSONB,BOOLEAN,INTEGER) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.execute_ai_readonly_query(UUID,UUID,TEXT,TEXT,BOOLEAN,TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_agent_scope(UUID,UUID,TEXT,TEXT,BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_chat_get_session(UUID,UUID,TEXT,TEXT,BOOLEAN,INTEGER,INTEGER,BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_chat_begin_turn(UUID,UUID,TEXT,TEXT,BOOLEAN,TEXT,TEXT,TEXT,INTEGER,INTEGER,INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_chat_finish_turn(UUID,UUID,TEXT,TEXT,BOOLEAN,UUID,UUID,UUID,TEXT,JSONB,BOOLEAN,INTEGER) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
