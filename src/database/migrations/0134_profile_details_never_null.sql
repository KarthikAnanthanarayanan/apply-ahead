-- A profile's education, experience and projects are always lists, empty until it's confirmed, so nothing reads a profile
-- saved before it had details.
update profiles set education = coalesce(education, '[]'), experience = coalesce(experience, '[]'), projects = coalesce(projects, '[]')
where education is null or experience is null or projects is null;
alter table profiles
  alter education set default '[]', alter education set not null,
  alter experience set default '[]', alter experience set not null,
  alter projects set default '[]', alter projects set not null;
