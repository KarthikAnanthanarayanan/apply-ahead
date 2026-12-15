-- The profile holds the skills and years of experience matching reads, as the user confirmed them, so nothing merges the
-- resume parse in. Each confirmed profile starts with its resume's.
alter table profiles add column skills jsonb not null default '[]', add column years_experience real;
update profiles p set skills = coalesce(r.gemini_profile->'skills', '[]'), years_experience = (r.gemini_profile->>'years_experience')::real
from resumes r
where r.user_id = p.id and r.parse_status = 'ready';
