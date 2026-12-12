alter table public.products
  add column if not exists unit_cost numeric(12, 2)
    check (unit_cost is null or unit_cost >= 0);

alter table public.sale_items
  add column if not exists unit_cost numeric(12, 2)
    check (unit_cost is null or unit_cost >= 0);

create or replace function public.require_new_product_cost()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.unit_cost is null then
    raise exception 'Unit cost is required when adding a product';
  end if;
  return new;
end;
$$;

create trigger products_require_unit_cost
before insert on public.products
for each row execute function public.require_new_product_cost();

create or replace function public.snapshot_sale_item_cost()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  select product.unit_cost into new.unit_cost
  from public.products as product
  where product.id = new.product_id
    and product.shop_id = new.shop_id;

  return new;
end;
$$;

revoke all on function public.snapshot_sale_item_cost() from public;

create trigger sale_items_snapshot_unit_cost
before insert on public.sale_items
for each row execute function public.snapshot_sale_item_cost();

revoke select on public.products from authenticated;
grant select (id, shop_id, name, category, unit_price, stock_on_hand, reorder_level, active, created_at)
  on public.products to authenticated;

revoke select on public.sale_items from authenticated;
grant select (id, shop_id, sale_id, product_id, product_name, quantity, unit_price, created_at)
  on public.sale_items to authenticated;

create or replace function public.get_owner_product_costs(target_shop_id uuid)
returns table(product_id uuid, unit_cost numeric)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not exists (
    select 1 from public.shop_members as membership
    where membership.shop_id = target_shop_id
      and membership.user_id = auth.uid()
      and membership.role = 'owner'
  ) then
    raise exception 'Only a shop owner can view product costs';
  end if;

  return query
  select product.id, product.unit_cost
  from public.products as product
  where product.shop_id = target_shop_id
    and product.active;
end;
$$;

revoke all on function public.get_owner_product_costs(uuid) from public;
grant execute on function public.get_owner_product_costs(uuid) to authenticated;

create or replace function public.get_owner_sale_costs(target_shop_id uuid)
returns table(sale_id uuid, cost_total numeric, cost_complete boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not exists (
    select 1 from public.shop_members as membership
    where membership.shop_id = target_shop_id
      and membership.user_id = auth.uid()
      and membership.role = 'owner'
  ) then
    raise exception 'Only a shop owner can view profit and loss';
  end if;

  return query
  select sale.id,
         coalesce(sum(item.unit_cost * item.quantity) filter (where item.unit_cost is not null), 0),
         coalesce(bool_and(item.unit_cost is not null), false)
  from public.sales as sale
  left join public.sale_items as item
    on item.shop_id = sale.shop_id
    and item.sale_id = sale.id
  where sale.shop_id = target_shop_id
    and sale.status = 'completed'
  group by sale.id, sale.created_at
  order by sale.created_at desc
  limit 200;
end;
$$;

revoke all on function public.get_owner_sale_costs(uuid) from public;
grant execute on function public.get_owner_sale_costs(uuid) to authenticated;

create or replace function public.list_shop_members(target_shop_id uuid)
returns table(user_id uuid, email text, role text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not exists (
    select 1 from public.shop_members as owner_membership
    where owner_membership.shop_id = target_shop_id
      and owner_membership.user_id = auth.uid()
      and owner_membership.role = 'owner'
  ) then
    raise exception 'Only a shop owner can manage team accounts';
  end if;

  return query
  select member.user_id, account.email::text, member.role
  from public.shop_members as member
  join auth.users as account on account.id = member.user_id
  where member.shop_id = target_shop_id
  order by member.role, account.email;
end;
$$;

revoke all on function public.list_shop_members(uuid) from public;
grant execute on function public.list_shop_members(uuid) to authenticated;

create or replace function public.add_shop_cashier(target_shop_id uuid, cashier_email text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  cashier_user_id uuid;
begin
  if auth.uid() is null or not exists (
    select 1 from public.shop_members as membership
    where membership.shop_id = target_shop_id
      and membership.user_id = auth.uid()
      and membership.role = 'owner'
  ) then
    raise exception 'Only a shop owner can add a cashier';
  end if;

  if cashier_email is null or char_length(trim(cashier_email)) not between 3 and 254 then
    raise exception 'Enter a valid cashier email address';
  end if;

  select account.id into cashier_user_id
  from auth.users as account
  where lower(account.email) = lower(trim(cashier_email))
  limit 1;

  if cashier_user_id is null then
    raise exception 'No Shopwise account found for that email. Ask the cashier to sign up first';
  end if;

  if exists (
    select 1 from public.shop_members as membership
    where membership.shop_id = target_shop_id
      and membership.user_id = cashier_user_id
  ) then
    raise exception 'This account already belongs to the shop';
  end if;

  insert into public.shop_members (shop_id, user_id, role)
  values (target_shop_id, cashier_user_id, 'cashier');

  return cashier_user_id;
end;
$$;

revoke all on function public.add_shop_cashier(uuid, text) from public;
grant execute on function public.add_shop_cashier(uuid, text) to authenticated;

create or replace function public.remove_shop_cashier(target_shop_id uuid, target_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  removed_count integer;
begin
  if auth.uid() is null or not exists (
    select 1 from public.shop_members as membership
    where membership.shop_id = target_shop_id
      and membership.user_id = auth.uid()
      and membership.role = 'owner'
  ) then
    raise exception 'Only a shop owner can remove a cashier';
  end if;

  if target_user_id = auth.uid() then
    raise exception 'An owner cannot remove their own account';
  end if;

  delete from public.shop_members as member
  where member.shop_id = target_shop_id
    and member.user_id = target_user_id
    and member.role = 'cashier';

  get diagnostics removed_count = row_count;
  if removed_count = 0 then
    raise exception 'Cashier account not found';
  end if;
end;
$$;

revoke all on function public.remove_shop_cashier(uuid, uuid) from public;
grant execute on function public.remove_shop_cashier(uuid, uuid) to authenticated;
