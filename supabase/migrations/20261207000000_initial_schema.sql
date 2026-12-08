create table public.shops (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 2 and 100),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now()
);

create table public.shop_members (
  shop_id uuid not null references public.shops(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'owner' check (role in ('owner', 'cashier')),
  created_at timestamptz not null default now(),
  primary key (shop_id, user_id)
);

create table public.products (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 120),
  category text not null default 'Other' check (char_length(trim(category)) between 1 and 60),
  unit_price numeric(12, 2) not null check (unit_price > 0),
  stock_on_hand integer not null default 0 check (stock_on_hand >= 0),
  reorder_level integer not null default 5 check (reorder_level >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (shop_id, id)
);

create index products_shop_active_name_idx on public.products (shop_id, active, name);

create table public.sales (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete restrict,
  cashier_id uuid not null references auth.users(id) on delete restrict,
  payment_method text not null check (payment_method in ('Cash', 'Mobile money', 'Credit')),
  total numeric(12, 2) not null check (total > 0),
  idempotency_key uuid not null default gen_random_uuid(),
  created_at timestamptz not null default now(),
  unique (shop_id, id),
  unique (shop_id, idempotency_key)
);

create index sales_shop_created_idx on public.sales (shop_id, created_at desc);

create table public.sale_items (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null,
  sale_id uuid not null,
  product_id uuid not null,
  product_name text not null,
  quantity integer not null check (quantity > 0),
  unit_price numeric(12, 2) not null check (unit_price > 0),
  created_at timestamptz not null default now(),
  foreign key (shop_id, sale_id) references public.sales(shop_id, id) on delete cascade,
  foreign key (shop_id, product_id) references public.products(shop_id, id) on delete restrict
);

create index sale_items_shop_sale_idx on public.sale_items (shop_id, sale_id);

create function public.is_shop_member(target_shop_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.shop_members as membership
    where membership.shop_id = target_shop_id
      and membership.user_id = (select auth.uid())
  );
$$;

revoke all on function public.is_shop_member(uuid) from public;
grant execute on function public.is_shop_member(uuid) to authenticated;

create function public.create_shop(shop_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_shop_id uuid;
  current_user_id uuid := auth.uid();
begin
  if current_user_id is null then
    raise exception 'You must be signed in to create a shop';
  end if;

  if char_length(trim(shop_name)) not between 2 and 100 then
    raise exception 'Shop name must be between 2 and 100 characters';
  end if;

  insert into public.shops (name, created_by)
  values (trim(shop_name), current_user_id)
  returning id into new_shop_id;

  insert into public.shop_members (shop_id, user_id, role)
  values (new_shop_id, current_user_id, 'owner');

  return new_shop_id;
end;
$$;

revoke all on function public.create_shop(text) from public;
grant execute on function public.create_shop(text) to authenticated;

create function public.record_sale(
  target_shop_id uuid,
  sale_payment_method text,
  requested_items jsonb,
  request_key uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := auth.uid();
  existing_sale public.sales%rowtype;
  new_sale_id uuid;
  sale_total numeric(12, 2) := 0;
  requested_item record;
  current_product public.products%rowtype;
  item_total numeric(12, 2);
  inserted_items jsonb := '[]'::jsonb;
begin
  if current_user_id is null or not public.is_shop_member(target_shop_id) then
    raise exception 'You do not have access to this shop';
  end if;

  if sale_payment_method not in ('Cash', 'Mobile money', 'Credit') then
    raise exception 'Unsupported payment method';
  end if;

  if request_key is null then
    raise exception 'Sale request key is required';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(target_shop_id::text || request_key::text, 0));

  select * into existing_sale
  from public.sales as sale
  where sale.shop_id = target_shop_id
    and sale.idempotency_key = request_key;

  if found then
    return jsonb_build_object(
      'id', existing_sale.id,
      'payment_method', existing_sale.payment_method,
      'total', existing_sale.total,
      'created_at', existing_sale.created_at
    );
  end if;

  if jsonb_typeof(requested_items) <> 'array' then
    raise exception 'Sale items must be an array';
  end if;

  if jsonb_array_length(requested_items) = 0 then
    raise exception 'A sale must contain at least one item';
  end if;

  for requested_item in
    select item.product_id, sum(item.quantity)::integer as quantity
    from jsonb_to_recordset(requested_items) as item(product_id uuid, quantity integer)
    group by item.product_id
    order by item.product_id
  loop
    if requested_item.product_id is null or requested_item.quantity is null or requested_item.quantity <= 0 then
      raise exception 'Sale quantities must be positive whole numbers';
    end if;

    select * into current_product
    from public.products as product
    where product.id = requested_item.product_id
      and product.shop_id = target_shop_id
      and product.active
    for update;

    if not found then
      raise exception 'A product in this sale is unavailable';
    end if;

    if current_product.stock_on_hand < requested_item.quantity then
      raise exception 'Not enough stock for %', current_product.name;
    end if;

    item_total := current_product.unit_price * requested_item.quantity;
    sale_total := sale_total + item_total;
    inserted_items := inserted_items || jsonb_build_array(jsonb_build_object(
      'product_id', current_product.id,
      'product_name', current_product.name,
      'quantity', requested_item.quantity,
      'unit_price', current_product.unit_price
    ));
  end loop;

  if sale_total <= 0 then
    raise exception 'Sale total must be positive';
  end if;

  insert into public.sales (shop_id, cashier_id, payment_method, total, idempotency_key)
  values (target_shop_id, current_user_id, sale_payment_method, sale_total, request_key)
  returning id into new_sale_id;

  insert into public.sale_items (shop_id, sale_id, product_id, product_name, quantity, unit_price)
  select target_shop_id,
         new_sale_id,
         (item->>'product_id')::uuid,
         item->>'product_name',
         (item->>'quantity')::integer,
         (item->>'unit_price')::numeric
  from jsonb_array_elements(inserted_items) as entry(item);

  update public.products as product
  set stock_on_hand = product.stock_on_hand - requested.quantity
  from (
    select item.product_id, sum(item.quantity)::integer as quantity
    from jsonb_to_recordset(requested_items) as item(product_id uuid, quantity integer)
    group by item.product_id
  ) as requested
  where product.id = requested.product_id
    and product.shop_id = target_shop_id;

  return jsonb_build_object(
    'id', new_sale_id,
    'payment_method', sale_payment_method,
    'total', sale_total,
    'created_at', now(),
    'items', inserted_items
  );
end;
$$;

revoke all on function public.record_sale(uuid, text, jsonb, uuid) from public;
grant execute on function public.record_sale(uuid, text, jsonb, uuid) to authenticated;

create function public.restock_product(
  target_shop_id uuid,
  target_product_id uuid,
  quantity_to_add integer
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  updated_stock integer;
begin
  if not exists (
    select 1 from public.shop_members as membership
    where membership.shop_id = target_shop_id
      and membership.user_id = (select auth.uid())
      and membership.role = 'owner'
  ) then
    raise exception 'Only a shop owner can adjust stock';
  end if;

  if quantity_to_add is null or quantity_to_add < 1 then
    raise exception 'Restock quantity must be a positive whole number';
  end if;

  update public.products as product
  set stock_on_hand = product.stock_on_hand + quantity_to_add
  where product.id = target_product_id
    and product.shop_id = target_shop_id
    and product.active
    and product.stock_on_hand <= 2147483647 - quantity_to_add
  returning stock_on_hand into updated_stock;

  if updated_stock is null then
    raise exception 'Product not found or stock limit exceeded';
  end if;

  return updated_stock;
end;
$$;

revoke all on function public.restock_product(uuid, uuid, integer) from public;
grant execute on function public.restock_product(uuid, uuid, integer) to authenticated;

alter table public.shops enable row level security;
alter table public.shop_members enable row level security;
alter table public.products enable row level security;
alter table public.sales enable row level security;
alter table public.sale_items enable row level security;

create policy "Members can read their shops"
on public.shops for select to authenticated
using (public.is_shop_member(id));

create policy "Members can read shop membership"
on public.shop_members for select to authenticated
using (public.is_shop_member(shop_id));

create policy "Members can read products"
on public.products for select to authenticated
using (public.is_shop_member(shop_id));

create policy "Members can add products"
on public.products for insert to authenticated
with check (public.is_shop_member(shop_id));

create policy "Owners can update products"
on public.products for update to authenticated
using (exists (
  select 1 from public.shop_members as membership
  where membership.shop_id = products.shop_id
    and membership.user_id = (select auth.uid())
    and membership.role = 'owner'
))
with check (exists (
  select 1 from public.shop_members as membership
  where membership.shop_id = products.shop_id
    and membership.user_id = (select auth.uid())
    and membership.role = 'owner'
));

create policy "Members can read sales"
on public.sales for select to authenticated
using (public.is_shop_member(shop_id));

create policy "Members can read sale items"
on public.sale_items for select to authenticated
using (public.is_shop_member(shop_id));

grant select, insert, update on public.products to authenticated;
grant select on public.shops, public.shop_members, public.sales, public.sale_items to authenticated;
