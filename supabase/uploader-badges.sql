-- 仅在 Supabase SQL Editor 中把 MALE_EMAIL_HERE、FEMALE_EMAIL_HERE
-- 替换成两个账号的邮箱后执行，不要将实际邮箱保存到公开仓库。
-- 只返回指定账号的 ID 和标识，不公开邮箱。
create or replace function public.journal_uploaders()
returns table (user_id uuid, symbol text)
language sql stable security definer
set search_path = ''
as $$
  select id, case lower(email)
    when 'MALE_EMAIL_HERE' then '♂'
    when 'FEMALE_EMAIL_HERE' then '♀'
  end
  from auth.users
  where lower(email) in ('MALE_EMAIL_HERE', 'FEMALE_EMAIL_HERE');
$$;
revoke all on function public.journal_uploaders() from public;
grant execute on function public.journal_uploaders() to anon, authenticated;
