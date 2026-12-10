-- 0286 (PRICING-REPRICE-1): new Starter and Plus credit packs, lower Pass prices, lower Talent Directory plan price. Deletes nothing.
--
-- ── WHAT THIS CHANGES ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
--   credit_packs   The OLD Starter (20 credits, 2500) and OLD Plus (50 credits, 5000) are RENAMED to 'Starter (previous)' and 'Plus (previous)' and set inactive. Their id, credits and price_ngn are
--                  NOT touched. Two NEW rows are inserted: Starter, 12 credits, 1499; Plus, 50 credits, 4999. credit_packs.name is unique (0051), so the rename has to come before the insert.
--                  Where a database had no Starter or Plus to rename (one built from migrations alone: the seed is what creates Starter there), the hidden 'Starter (previous)' / 'Plus (previous)' row is added
--                  with the old values and inactive, so every database ends with the same four Starter/Plus rows (two on sale, two hidden) and the catalog's retired list names rows that exist everywhere.
--   passes         7-Day Sprint Pass 6500 -> 5999, 30-Day Pass 13500 -> 12999, 90-Day Pass 30000 -> 29999. Updated in place by name, so every id and every duration stays as it was.
--   talent_directory_plans   'Local Sourcing — Monthly' 200000 -> 199999. In place; the 30-day duration and the id stay.
--
-- ── WHY THE OLD ROWS ARE KEPT, NOT UPDATED ──────────────────────────────────────────────────────────────────────────────────────────────────
--   Checkout writes payment_transactions.product_id and the amount when the buyer starts paying; fulfilment (fulfill_credit_pack_or_pass, 0159) reads the product row by that id when Paystack confirms.
--   A buyer who opened checkout for the old Starter before this ran, and pays after, is still owed 20 credits for the 2500 they were charged. That only holds if the old row still says 20 credits. So
--   the old rows are never edited, only renamed and hidden: nothing is purchasable through them (is_active = false) and anything already pointing at them resolves exactly as before.
--   The Passes and the Talent Directory plan are different: their price is read when a charge is made, and the duration is not changing, so an in-place update is correct (a renewal charges the current
--   price; a pending renewal verifies against the amount of its own recorded transaction, which this does not touch).
--
-- ── SAFE TO RE-RUN, SAFE ON A DATABASE THAT NEVER HAD THE OLD ROWS ────────────────────────────────────────────────────────────────────────────
--   Every UPDATE names the OLD values it expects, so a second run, or a database where a row is already at the new value or was never at the old one, matches nothing and changes nothing. The INSERT is
--   `on conflict (name) do nothing`. A database built only from migrations has no Starter (the seed adds it), so there the first UPDATE matches no row and the INSERT simply creates the new one.
--   ORDER ON A SEEDED DATABASE: apply this BEFORE running `npm run seed` with the new catalog. The seed upserts packs by NAME, and a seed that ran first would overwrite the old Starter's credits and price
--   in place, which is the one thing this migration exists to avoid. (A row the seed already changed no longer matches the guard, so this migration would leave it alone rather than damage it further.)
--
-- ── WHAT THIS DOES NOT TOUCH ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
--   payment_transactions (history), user_passes, credit_ledger, the webhook, fulfilment, the renewal code, mentorship, ad-wallet presets, admin messaging, any duration. No grants or policies.
--
-- ── ROLLBACK ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
--   supabase/rollbacks/0286_pricing_reprice_1.rollback.sql puts the prices back, removes the two new packs only if nothing references them (otherwise it hides them under a retired name), and renames the old
--   packs back and reactivates them.

set local lock_timeout = '3s';

-- 1. Hide the old packs under a name that frees 'Starter' and 'Plus'. Same id, same credits, same price.
update public.credit_packs
   set name = 'Starter (previous)', is_active = false
 where name = 'Starter' and credits = 20 and price_ngn = 2500;

update public.credit_packs
   set name = 'Plus (previous)', is_active = false
 where name = 'Plus' and credits = 50 and price_ngn = 5000;

-- 2. The two packs people can buy from now on.
insert into public.credit_packs (name, credits, price_ngn, is_active)
values ('Starter', 12, 1499, true),
       ('Plus', 50, 4999, true)
on conflict (name) do nothing;

-- 2b. Every database ends with the same two hidden rows. Where there was no Starter (or Plus) to rename, as on a database built from migrations alone (the seed is what creates Starter there), add the
--     hidden row anyway, with the old values, so the retired list in the catalog (RETIRED_CREDIT_PACKS) names rows that exist everywhere and tests can say so. Never fires where the rename above matched.
insert into public.credit_packs (name, credits, price_ngn, is_active)
select 'Starter (previous)', 20, 2500, false
 where not exists (select 1 from public.credit_packs where name = 'Starter (previous)');

insert into public.credit_packs (name, credits, price_ngn, is_active)
select 'Plus (previous)', 50, 5000, false
 where not exists (select 1 from public.credit_packs where name = 'Plus (previous)');

-- 3. Passes: new price, same row, same duration. Guarded to the price each had before.
update public.passes set price_ngn = 5999  where name = '7-Day Sprint Pass' and price_ngn = 6500;
update public.passes set price_ngn = 12999 where name = '30-Day Pass'       and price_ngn = 13500;
update public.passes set price_ngn = 29999 where name = '90-Day Pass'       and price_ngn = 30000;

-- 4. Talent Directory plan: new price, same row, same duration. Guarded to the price it had before (0135).
update public.talent_directory_plans set price_ngn = 199999 where name = 'Local Sourcing — Monthly' and price_ngn = 200000;
