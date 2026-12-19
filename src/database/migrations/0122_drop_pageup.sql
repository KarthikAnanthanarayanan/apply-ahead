-- PageUp is no longer read: its companies go, with every job they held and, through their foreign keys, those jobs'
-- matches.
delete from companies where job_board = 'pageup';

alter table companies drop constraint companies_job_board_check;
alter table companies add constraint companies_job_board_check
  check (job_board in ('greenhouse', 'lever', 'ashby', 'workday', 'workable', 'teamtailor', 'bamboohr', 'smartrecruiters',
                       'rippling', 'jobadder', 'oracle', 'prosple'));
