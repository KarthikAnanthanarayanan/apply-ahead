-- match_models is the only source of the match model's weights: version 11, trained 2026-12-07, when none is saved.
insert into match_models (version, trained_at, starting_point, role_match, resume_fit_vs_your_average, title_match, not_your_level)
select 11, '2026-12-07T00:00:00Z', -38.065, 31.6814, 0.5725, 6.9556, -3
where not exists (select 1 from match_models);
