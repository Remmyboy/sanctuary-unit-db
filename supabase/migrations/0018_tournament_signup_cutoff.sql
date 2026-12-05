-- Signups can close on a set time ahead of check-in and the start: players
-- can't sign up after it, though they can still withdraw and check in.
-- Null keeps signups open for as long as the status allows.

alter table tournaments add column signups_close_at timestamptz;
alter table tournaments add constraint tournaments_signups_close_before_checkin
  check (not checkin_enabled or signups_close_at is null or signups_close_at <= checkin_opens_at);
