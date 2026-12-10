-- Rollback of 0286: prices back to what 0169/0135 left them, the two new packs removed (or hidden if anything references them), the old packs renamed back and made purchasable again.
-- Each statement names the value it expects, so it is a no-op where 0286 was never applied or was already undone.
set local lock_timeout = '3s';

update public.passes set price_ngn = 6500  where name = '7-Day Sprint Pass' and price_ngn = 5999;
update public.passes set price_ngn = 13500 where name = '30-Day Pass'       and price_ngn = 12999;
update public.passes set price_ngn = 30000 where name = '90-Day Pass'       and price_ngn = 29999;

update public.talent_directory_plans set price_ngn = 200000 where name = 'Local Sourcing — Monthly' and price_ngn = 199999;

-- The new packs. A pack someone has already bought through cannot be deleted without orphaning that history, so a referenced one is renamed and hidden instead; an unreferenced one is removed.
delete from public.credit_packs c
 where ((c.name = 'Starter' and c.credits = 12 and c.price_ngn = 1499) or (c.name = 'Plus' and c.credits = 50 and c.price_ngn = 4999))
   and not exists (select 1 from public.payment_transactions t where t.product_id = c.id);

update public.credit_packs c
   set name = case c.name when 'Starter' then 'Starter (reprice-1)' else 'Plus (reprice-1)' end, is_active = false
 where ((c.name = 'Starter' and c.credits = 12 and c.price_ngn = 1499) or (c.name = 'Plus' and c.credits = 50 and c.price_ngn = 4999));

-- The old packs come back under their own names.
update public.credit_packs set name = 'Starter', is_active = true where name = 'Starter (previous)' and credits = 20 and price_ngn = 2500;
update public.credit_packs set name = 'Plus',    is_active = true where name = 'Plus (previous)'    and credits = 50 and price_ngn = 5000;
