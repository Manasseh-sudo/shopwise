alter table public.sales
  add column if not exists status text,
  add column if not exists voided_at timestamptz,
  add column if not exists voided_by uuid references auth.users(id) on delete restrict;

update public.sales set status = 'completed' where status is null;
alter table public.sales alter column status set default 'completed';
alter table public.sales alter column status set not null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.sales'::regclass
      and conname = 'sales_status_check'
  ) then
    alter table public.sales
      add constraint sales_status_check check (status in ('completed', 'voided'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.sales'::regclass
      and conname = 'sales_void_metadata_check'
  ) then
    alter table public.sales
      add constraint sales_void_metadata_check
      check (
        (status = 'completed' and voided_at is null and voided_by is null)
        or (status = 'voided' and voided_at is not null and voided_by is not null)
      );
  end if;
end;
$$;

create or replace function public.void_sale(target_shop_id uuid, target_sale_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := auth.uid();
  current_status text;
  requested_item record;
  current_stock integer;
begin
  if current_user_id is null or not exists (
    select 1
    from public.shop_members as membership
    where membership.shop_id = target_shop_id
      and membership.user_id = current_user_id
      and membership.role = 'owner'
  ) then
    raise exception 'Only a shop owner can void a sale';
  end if;

  select sale.status into current_status
  from public.sales as sale
  where sale.id = target_sale_id
    and sale.shop_id = target_shop_id
  for update;

  if not found then
    raise exception 'Sale not found';
  end if;

  if current_status = 'voided' then
    return jsonb_build_object('id', target_sale_id, 'status', 'voided');
  end if;

  -- Lock and validate every affected product before changing any quantities.
  for requested_item in
    select item.product_id, sum(item.quantity)::bigint as quantity
    from public.sale_items as item
    where item.shop_id = target_shop_id
      and item.sale_id = target_sale_id
    group by item.product_id
    order by item.product_id
  loop
    select product.stock_on_hand into current_stock
    from public.products as product
    where product.id = requested_item.product_id
      and product.shop_id = target_shop_id
    for update;

    if not found then
      raise exception 'A product from this sale no longer exists';
    end if;

    if current_stock::bigint + requested_item.quantity > 2147483647 then
      raise exception 'Restoring this sale would exceed the stock limit';
    end if;
  end loop;

  update public.products as product
  set stock_on_hand = product.stock_on_hand + requested.quantity::integer
  from (
    select item.product_id, sum(item.quantity)::bigint as quantity
    from public.sale_items as item
    where item.shop_id = target_shop_id
      and item.sale_id = target_sale_id
    group by item.product_id
  ) as requested
  where product.id = requested.product_id
    and product.shop_id = target_shop_id;

  update public.sales as sale
  set status = 'voided', voided_at = now(), voided_by = current_user_id
  where sale.id = target_sale_id
    and sale.shop_id = target_shop_id;

  return jsonb_build_object('id', target_sale_id, 'status', 'voided');
end;
$$;

revoke all on function public.void_sale(uuid, uuid) from public;
grant execute on function public.void_sale(uuid, uuid) to authenticated;
