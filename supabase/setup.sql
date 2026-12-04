-- 在新 Supabase 项目的 SQL Editor 中执行一次。
-- 展示公开；仅 upload_members 表中登记的用户可上传。
create table public.upload_members (
  user_id uuid primary key references auth.users(id) on delete cascade
);
alter table public.upload_members enable row level security;
grant select on public.upload_members to authenticated;
revoke all on public.upload_members from anon;
revoke insert, update, delete on public.upload_members from authenticated;
create policy "Read own membership" on public.upload_members
  for select to authenticated using (user_id = (select auth.uid()));

create table public.photo_groups (
  id uuid primary key,
  owner_id uuid not null references auth.users(id),
  date date not null,
  caption text not null check (
    char_length(caption) between 1 and 3000
    and caption !~ '^[[:space:]　 ﻿]*$'
  ),
  paths text[] not null constraint photo_groups_max_nine check (cardinality(paths) between 1 and 9),
  created_at timestamptz not null default now()
);
alter table public.photo_groups enable row level security;
grant select on public.photo_groups to anon, authenticated;
grant insert on public.photo_groups to authenticated;
revoke update, delete on public.photo_groups from anon, authenticated;
create policy "Read published groups" on public.photo_groups
  for select to anon, authenticated using (true);
create policy "Members publish own groups" on public.photo_groups
  for insert to authenticated with check (
    owner_id = (select auth.uid())
    and exists (select 1 from public.upload_members where user_id = (select auth.uid()))
  );

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('love-photos', 'love-photos', true, 15728640,
  array['image/jpeg','image/png','image/webp','image/gif']);

create policy "Members upload own photos" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'love-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and exists (select 1 from public.upload_members where user_id = (select auth.uid()))
  );
create policy "Members read own pending files" on storage.objects
  for select to authenticated using (
    bucket_id = 'love-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and exists (select 1 from public.upload_members where user_id = (select auth.uid()))
  );
-- 清理失败上传时只允许删除自己尚未发布的文件。
create policy "Members clean pending files" on storage.objects
  for delete to authenticated using (
    bucket_id = 'love-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and exists (select 1 from public.upload_members where user_id = (select auth.uid()))
    and not exists (select 1 from public.photo_groups where name = any(paths))
  );

create function public.validate_photo_group() returns trigger
language plpgsql security definer set search_path = '' as $$
declare photo_path text;
begin
  if cardinality(new.paths) <> (select count(distinct p) from unnest(new.paths) as p) then
    raise exception '照片路径不能重复或为空';
  end if;
  foreach photo_path in array new.paths loop
    if photo_path not like new.owner_id::text || '/' || new.id::text || '/%'
       or not exists (select 1 from storage.objects where bucket_id = 'love-photos' and name = photo_path) then
      raise exception '照片尚未上传完成或路径不属于此记录';
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function public.validate_photo_group() from public;
create trigger validate_photo_group_before_insert
before insert on public.photo_groups
for each row execute function public.validate_photo_group();
