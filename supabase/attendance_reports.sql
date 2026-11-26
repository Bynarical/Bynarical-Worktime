-- 출퇴근 체크 실패 보고 — GPS 오류(권한 거부·정확도 부족·위치 없음)·반경 밖 판정·서버 저장 실패·앱 오류로
-- 출퇴근이 제대로 찍히지 않았을 때, 근로자가 기기에 남은 '시도 기록'(누른 시각·위치·오류)을 근거로
-- 관리자에게 보고한다. 관리자는 팝업에서 승인(그 시각으로 출근/퇴근 기록 반영) 또는 반려한다.
--
-- 시도 기록 자체는 기기에만 남는다(서버가 죽어 있을 때도 남아야 하므로). 서버에는 근로자가 보고한 건만 온다.
-- created_at(서버가 받은 시각)과 attempted_at(버튼을 누른 시각)의 차이로 나중에 보고했는지 알 수 있다.
--
-- 직원은 본인 보고만 넣고 볼 수 있으며, 승인·반려는 관리자만 한다(guard_employee_reports가 조용히 되돌림 —
-- employee_guard.sql과 같은 방식). 직원이 할 수 있는 변경은 승인 대기 중인 보고의 취소·메모 수정뿐이다.

create table if not exists public.attendance_reports (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  date date not null,                         -- 그 시도가 속한 근무일(KST)
  kind text not null,                         -- IN(출근) | OUT(퇴근)
  attempted_at timestamptz not null,          -- 버튼을 누른 시각
  reason text not null,                       -- GPS_DENIED | GPS_APPROX | GPS_NONE | OUT_OF_RANGE | SERVER | ERROR
  detail text,                                -- 당시 화면에 나온 안내·오류 문구
  lat double precision,
  lng double precision,
  accuracy double precision,                  -- 위치 오차(m)
  within boolean,                             -- 그때 위치가 근무지 반경 안으로 확인됐는지
  workplace_name text,
  distance_m double precision,                -- 가장 가까운 근무지까지 거리(m)
  message text,                               -- 근로자 설명
  status text not null default 'REQUESTED',   -- REQUESTED | APPROVED | REJECTED | CANCELED
  decided_by text,
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz not null default now()
);

alter table public.attendance_reports drop constraint if exists attendance_reports_kind_check;
alter table public.attendance_reports add constraint attendance_reports_kind_check check (kind in ('IN', 'OUT'));
alter table public.attendance_reports drop constraint if exists attendance_reports_status_check;
alter table public.attendance_reports add constraint attendance_reports_status_check
  check (status in ('REQUESTED', 'APPROVED', 'REJECTED', 'CANCELED'));

create index if not exists attendance_reports_user_date_idx on public.attendance_reports (user_id, date);
create index if not exists attendance_reports_status_idx on public.attendance_reports (status);

alter table public.attendance_reports enable row level security;

do $$
declare r record;
begin
  for r in select policyname from pg_policies
           where schemaname = 'public' and tablename = 'attendance_reports'
  loop
    execute format('drop policy if exists %I on public.attendance_reports', r.policyname);
  end loop;
end $$;

create policy attendance_reports_select on public.attendance_reports for select
  using (user_id = auth.uid() or public.is_admin());
create policy attendance_reports_insert on public.attendance_reports for insert
  with check (user_id = auth.uid() or public.is_admin());
create policy attendance_reports_update on public.attendance_reports for update
  using (user_id = auth.uid() or public.is_admin())
  with check (user_id = auth.uid() or public.is_admin());
create policy attendance_reports_admin_delete on public.attendance_reports for delete
  using (public.is_admin());

create or replace function public.guard_employee_reports()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or public.is_admin() then return new; end if;

  if TG_OP = 'INSERT' then
    new.status := 'REQUESTED';
    new.decided_by := null;
    new.decided_at := null;
    new.decision_note := null;
    new.created_at := now();
    if new.attempted_at > now() + interval '5 minutes' then new.attempted_at := now(); end if;
    return new;
  end if;

  -- UPDATE: 결정된 보고는 그대로. 대기 중이면 취소와 메모만.
  if old.status <> 'REQUESTED' then return old; end if;
  if new.status not in ('REQUESTED', 'CANCELED') then new.status := old.status; end if;
  new.user_id := old.user_id;
  new.date := old.date;
  new.kind := old.kind;
  new.attempted_at := old.attempted_at;
  new.reason := old.reason;
  new.detail := old.detail;
  new.lat := old.lat;
  new.lng := old.lng;
  new.accuracy := old.accuracy;
  new.within := old.within;
  new.workplace_name := old.workplace_name;
  new.distance_m := old.distance_m;
  new.decided_by := old.decided_by;
  new.decided_at := old.decided_at;
  new.decision_note := old.decision_note;
  new.created_at := old.created_at;
  return new;
end;
$$;

drop trigger if exists trg_guard_employee_reports on public.attendance_reports;
create trigger trg_guard_employee_reports before insert or update on public.attendance_reports
  for each row execute function public.guard_employee_reports();
