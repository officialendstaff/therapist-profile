-- Only the new desktop workflow writes this queue. No historical print state inferred.
create table public.interview_sheet_print_queue (
 sheet_id uuid primary key references public.interview_applicants(id) on delete cascade,
 queued_at timestamptz not null default now(),
 printed_at timestamptz
);
alter table public.interview_sheet_print_queue enable row level security;
revoke all on public.interview_sheet_print_queue from public,anon,authenticated;

create function public.interview_sheet_desk(p_action text,p_input jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
 a public.interview_applicants%rowtype;
 r public.staff_interviews%rowtype;
 result text := p_input->>'result';
 stage text := nullif(btrim(p_input->>'stage_name'),'');
 shop_name text := p_input->>'shop';
 linked bigint;
begin
 if not exists (
   select 1 from public.interview_staff_assignments s
   join public.recruit_staff_profiles p on p.user_id=s.user_id
   where s.user_id=auth.uid() and p.approved_at is not null
   and ((p.role='master' and s.profile_key='owner') or
        (p.role='full' and s.profile_key in ('president','ota','festival')))
 ) or not coalesce(public.staff_session_current((auth.jwt()->>'session_id')::uuid,auth.uid()),false)
 then raise exception '管理者の再ログインが必要です'; end if;

 if p_action='queue' then
   return (select coalesce(jsonb_agg(jsonb_build_object('id',q.sheet_id,'queued',q.queued_at)), '[]'::jsonb)
     from public.interview_sheet_print_queue q join public.interview_applicants x on x.id=q.sheet_id
     where q.printed_at is null and x.status in ('採用','在籍','入店'));
 end if;
 select * into strict a from public.interview_applicants where id=(p_input->>'sheet_id')::uuid for update;
 if length(stage)>100 then raise exception '源氏名は100文字以内で入力してください'; end if;
 if p_action in ('stage','printed') then
   if a.status not in ('採用','在籍','入店') or a.status is null or stage is null
      or not exists(select 1 from public.interview_sheet_print_queue where sheet_id=a.id and printed_at is null)
   then raise exception '印刷待ちの状態と源氏名を確認してください'; end if;
   if p_action='stage' then
     if coalesce(a.stage_name,'') is distinct from coalesce(p_input->>'previous','') then
       raise exception '源氏名が変更されました。再読み込みしてください'; end if;
     update public.interview_applicants set stage_name=stage,updated_at=now() where id=a.id;
   else
     if stage is distinct from a.stage_name then raise exception '源氏名が変わったため再印刷してください'; end if;
     update public.interview_sheet_print_queue set printed_at=now() where sheet_id=a.id;
   end if;
   return jsonb_build_object('ok',true);
 end if;
 if p_action is distinct from 'decide' or result is null or result not in ('採用','不採用')
    or a.status is distinct from '面接前' then raise exception 'シートの状態が変わりました'; end if;
 select * into strict r from public.staff_interviews where id=(p_input->>'interview_id')::bigint for update;
 if r.status is null or r.status not in ('面接予定','日程変更','来店済み','面接来た','面接済み','来店')
   or r.interview_date is null or r.interview_date>(now() at time zone 'Asia/Tokyo')::date
   or r.shop is distinct from (p_input->>'booking_shop')
   or r.interview_date is distinct from (p_input->>'day')::date
   or r.interview_time is distinct from (p_input->>'time')::time
   or r.interviewer_user_id::text is distinct from (p_input->>'staff')
 then raise exception '面接予約が変更されました。再確認してください'; end if;
 if result='採用' then
   if shop_name is null or shop_name not in ('Grand Luxe','LUXY OSAKA','薔薇と紳士','Un Secret','BUSTY OSAKA','SWEET TUNE')
    or coalesce(p_input->>'recruit_source','') not in ('エステ魂','メンズエステワーク','エステラブワーク','リラクジョブ','エステクイーン','Richセラピ','エステアイ','メンエスリクルート','バニラ','02','X','ココア','HP','その他')
   then raise exception '採用店舗と広告媒体を選択してください'; end if;
 elsif jsonb_typeof(p_input->'reasons') is distinct from 'array' or jsonb_array_length(p_input->'reasons') not between 1 and 30
   or exists(select 1 from jsonb_array_elements_text(p_input->'reasons') t(v) where v is null or length(btrim(v)) not between 1 and 100)
 then raise exception '不採用理由を選択してください'; end if;
 select interview_id into linked from public.staff_interview_form_links where interview_applicant_id=a.id for update;
 if linked is null then
   insert into public.staff_interview_form_links(interview_id,interview_applicant_id) values(r.id,a.id);
 elsif linked<>r.id then raise exception '別の予約と紐づけ済みです'; end if;
 if r.status in ('面接予定','日程変更') then
   update public.staff_interviews set status='来店済み',updated_at=now() where id=r.id;
 end if;
 -- The existing sync_interview_form_outcome trigger writes the final interview result.
 if result='採用' then
   update public.interview_applicants set status=result,hire_shop=shop_name,stage_name=stage,
     hire_date=nullif(p_input->>'hire_date','')::date,recruit_source=p_input->>'recruit_source',
     rejection_reason=null,rejection_note=null,updated_at=now() where id=a.id;
   insert into public.interview_sheet_print_queue(sheet_id) values(a.id);
 else
   update public.interview_applicants set status=result,rejection_reason=(p_input->'reasons')::text,
     rejection_note=null,updated_at=now() where id=a.id;
 end if;
 if not exists(select 1 from public.staff_interviews where id=r.id and status=result)
 then raise exception '予約の結果を確認できませんでした'; end if;
 return jsonb_build_object('ok',true);
end $$;
revoke all on function public.interview_sheet_desk(text,jsonb) from public,anon;
grant execute on function public.interview_sheet_desk(text,jsonb) to authenticated;
