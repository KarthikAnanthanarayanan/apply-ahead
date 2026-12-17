-- Tailoring is kept in the browser (localStorage), not here: tailored_at was written but never read.
alter table job_matches drop column tailored_at;
