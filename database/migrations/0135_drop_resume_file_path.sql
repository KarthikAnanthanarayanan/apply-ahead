-- Each user's one resume file is stored at their user id, so the path isn't kept.
alter table resumes drop column file_path;
