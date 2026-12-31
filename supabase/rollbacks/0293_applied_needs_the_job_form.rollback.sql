-- Undoes 0293: removes the trigger and its two functions. No row is read or changed. Run the whole file in one transaction.
-- Run this BEFORE rolling back the code that stores the form before marking a record applied.

drop trigger if exists applications_require_form on public.applications;
drop function if exists public.require_application_form();
drop function if exists public.application_form_missing(uuid, uuid);
