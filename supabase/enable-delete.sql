-- 在已初始化的项目 SQL Editor 中运行；无需重跑 setup.sql。
-- 仅允许上传名单里的用户删除自己的照片组。
begin;
grant delete on public.photo_groups to authenticated;
drop policy if exists "Members delete own groups" on public.photo_groups;
create policy "Members delete own groups" on public.photo_groups
for delete to authenticated using (
  owner_id = (select auth.uid())
  and exists (select 1 from public.upload_members where user_id = (select auth.uid()))
);
commit;
-- 原有 Members clean pending files 策略会允许清理已删记录的图片。
