-- Product creation changes prices and stock, so only owners may create products.
drop policy if exists "Members can add products" on public.products;
drop policy if exists "Owners can add products" on public.products;
create policy "Owners can add products"
on public.products for insert to authenticated
with check (exists (
  select 1 from public.shop_members as membership
  where membership.shop_id = products.shop_id
    and membership.user_id = (select auth.uid())
    and membership.role = 'owner'
));

-- Remove broad table grants, then grant only what the client actually uses.
revoke all on table public.shops, public.shop_members, public.products, public.sales, public.sale_items
  from public, anon, authenticated;

grant select on table public.shops, public.shop_members, public.sales, public.sale_items to authenticated;
grant select, insert, update on table public.products to authenticated;
