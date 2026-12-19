-- Resume parses saved in older shapes, as the current schema reads them: one of three levels, at most two highlights a
-- role, and projects always there. profiles.level has been one of the three since 0083.
update resumes set gemini_profile = gemini_profile || jsonb_build_object(
  'level', case gemini_profile->>'level' when 'junior' then 'entry' when 'lead' then 'senior' when 'executive' then 'senior'
    else gemini_profile->>'level' end,
  'projects', coalesce(gemini_profile->'projects', '[]'),
  'experience', (
    select coalesce(jsonb_agg(role || jsonb_build_object('highlights', jsonb_path_query_array(role->'highlights', '$[0 to 1]')) order by n), '[]')
    from jsonb_array_elements(gemini_profile->'experience') with ordinality as roles(role, n)
  )
)
where jsonb_typeof(gemini_profile->'experience') = 'array';
