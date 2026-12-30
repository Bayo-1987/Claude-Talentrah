-- Undoes 0292: signed-in users hold table-level INSERT and UPDATE on public.applications again, as before it. anon held neither and gets nothing.
-- Revoking the table privilege also removes the column grants 0292 made. Privileges only. Run the whole file in one transaction.

revoke insert, update on table public.applications from authenticated;

grant insert, update on table public.applications to authenticated;
