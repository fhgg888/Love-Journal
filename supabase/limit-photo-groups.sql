-- 在已初始化的项目中执行，限制新记录每组最多 9 张，保留旧记录。
begin;
alter table public.photo_groups drop constraint if exists photo_groups_max_nine;
alter table public.photo_groups add constraint photo_groups_max_nine
  check (cardinality(paths) between 1 and 9) not valid;
commit;
