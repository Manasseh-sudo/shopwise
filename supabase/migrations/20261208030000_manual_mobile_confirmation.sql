alter table public.sales
  add column if not exists payment_provider text,
  add column if not exists payment_reference text,
  add column if not exists payment_confirmation_status text not null default 'not_required',
  add column if not exists payment_confirmed_at timestamptz,
  add column if not exists payment_confirmed_by uuid references auth.users(id) on delete restrict;

-- Existing mobile-money rows have no provider proof in this app. Keep them visible
-- but do not silently treat them as manually confirmed by the new workflow.
update public.sales
set payment_confirmation_status = 'unverified'
where payment_method = 'Mobile money'
  and payment_confirmation_status = 'not_required';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.sales'::regclass
      and conname = 'sales_payment_confirmation_status_check'
  ) then
    alter table public.sales add constraint sales_payment_confirmation_status_check
      check (payment_confirmation_status in ('not_required', 'unverified', 'manually_confirmed'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.sales'::regclass
      and conname = 'sales_payment_confirmation_metadata_check'
  ) then
    alter table public.sales add constraint sales_payment_confirmation_metadata_check
      check (
        (payment_method = 'Mobile money' and (
          (payment_confirmation_status = 'unverified'
            and payment_provider is null and payment_reference is null
            and payment_confirmed_at is null and payment_confirmed_by is null)
          or
          (payment_confirmation_status = 'manually_confirmed'
            and payment_provider is not null
            and payment_provider in ('MTN MoMo', 'Airtel Money')
            and payment_reference is not null
            and char_length(trim(payment_reference)) between 3 and 120
            and payment_confirmed_at is not null and payment_confirmed_by is not null)
        ))
        or
        (payment_method <> 'Mobile money'
          and payment_confirmation_status = 'not_required'
          and payment_provider is null and payment_reference is null
          and payment_confirmed_at is null and payment_confirmed_by is null)
      );
  end if;
end;
$$;

create unique index if not exists sales_mobile_payment_reference_unique
  on public.sales (shop_id, payment_provider, lower(trim(payment_reference)))
  where payment_method = 'Mobile money' and payment_reference is not null;

create table if not exists public.manual_mobile_payment_confirmations (
  shop_id uuid not null references public.shops(id) on delete cascade,
  request_key uuid not null,
  cashier_id uuid not null references auth.users(id) on delete restrict,
  provider text not null check (provider in ('MTN MoMo', 'Airtel Money')),
  payment_reference text not null check (char_length(trim(payment_reference)) between 3 and 120),
  confirmed_at timestamptz not null default now(),
  sale_id uuid,
  consumed_at timestamptz,
  primary key (shop_id, request_key),
  foreign key (shop_id, sale_id) references public.sales(shop_id, id) on delete restrict,
  check ((sale_id is null and consumed_at is null) or (sale_id is not null and consumed_at is not null))
);

alter table public.manual_mobile_payment_confirmations enable row level security;
revoke all on table public.manual_mobile_payment_confirmations from public, anon, authenticated;

create or replace function public.authorize_manual_mobile_payment(
  target_shop_id uuid,
  target_request_key uuid,
  selected_provider text,
  entered_reference text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := auth.uid();
  existing_confirmation public.manual_mobile_payment_confirmations%rowtype;
  clean_reference text := trim(entered_reference);
begin
  if current_user_id is null or not public.is_shop_member(target_shop_id) then
    raise exception 'You do not have access to this shop';
  end if;
  if target_request_key is null then
    raise exception 'Sale request key is required';
  end if;
  if selected_provider is null or selected_provider not in ('MTN MoMo', 'Airtel Money') then
    raise exception 'Select MTN MoMo or Airtel Money';
  end if;
  if clean_reference is null or char_length(clean_reference) not between 3 and 120 then
    raise exception 'Enter the transaction reference from the successful payment receipt';
  end if;

  select * into existing_confirmation
  from public.manual_mobile_payment_confirmations as confirmation
  where confirmation.shop_id = target_shop_id
    and confirmation.request_key = target_request_key
  for update;

  if found then
    if existing_confirmation.cashier_id <> current_user_id
      or existing_confirmation.provider <> selected_provider
      or existing_confirmation.payment_reference <> clean_reference then
      raise exception 'This checkout key is already tied to a different confirmation';
    end if;
    return jsonb_build_object('request_key', target_request_key, 'status', 'confirmed');
  end if;

  if exists (
    select 1 from public.sales as sale
    where sale.shop_id = target_shop_id
      and sale.payment_method = 'Mobile money'
      and sale.payment_provider = selected_provider
      and lower(trim(sale.payment_reference)) = lower(clean_reference)
  ) then
    raise exception 'This transaction reference is already recorded for this shop';
  end if;

  insert into public.manual_mobile_payment_confirmations
    (shop_id, request_key, cashier_id, provider, payment_reference)
  values
    (target_shop_id, target_request_key, current_user_id, selected_provider, clean_reference);

  return jsonb_build_object('request_key', target_request_key, 'status', 'confirmed');
end;
$$;

create or replace function public.apply_manual_mobile_confirmation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  confirmation public.manual_mobile_payment_confirmations%rowtype;
begin
  if new.payment_method <> 'Mobile money' then
    return new;
  end if;

  select * into confirmation
  from public.manual_mobile_payment_confirmations as record
  where record.shop_id = new.shop_id
    and record.request_key = new.idempotency_key
    and record.cashier_id = new.cashier_id
  for update;

  if not found or confirmation.consumed_at is not null then
    raise exception 'Confirm receipt of the mobile payment before recording this sale';
  end if;

  new.payment_provider := confirmation.provider;
  new.payment_reference := confirmation.payment_reference;
  new.payment_confirmation_status := 'manually_confirmed';
  new.payment_confirmed_at := confirmation.confirmed_at;
  new.payment_confirmed_by := confirmation.cashier_id;
  return new;
end;
$$;

create or replace function public.consume_manual_mobile_confirmation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.payment_method = 'Mobile money' then
    update public.manual_mobile_payment_confirmations as confirmation
    set sale_id = new.id, consumed_at = now()
    where confirmation.shop_id = new.shop_id
      and confirmation.request_key = new.idempotency_key
      and confirmation.cashier_id = new.cashier_id
      and confirmation.sale_id is null;
  end if;
  return new;
end;
$$;

revoke all on function public.apply_manual_mobile_confirmation() from public, anon, authenticated;
revoke all on function public.consume_manual_mobile_confirmation() from public, anon, authenticated;

drop trigger if exists sales_apply_manual_mobile_confirmation on public.sales;
create trigger sales_apply_manual_mobile_confirmation
before insert on public.sales
for each row execute function public.apply_manual_mobile_confirmation();

drop trigger if exists sales_consume_manual_mobile_confirmation on public.sales;
create trigger sales_consume_manual_mobile_confirmation
after insert on public.sales
for each row execute function public.consume_manual_mobile_confirmation();

revoke all on function public.authorize_manual_mobile_payment(uuid, uuid, text, text) from public;
grant execute on function public.authorize_manual_mobile_payment(uuid, uuid, text, text) to authenticated;

create or replace function public.confirm_existing_mobile_payment(
  target_shop_id uuid,
  target_sale_id uuid,
  selected_provider text,
  entered_reference text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := auth.uid();
  clean_reference text := trim(entered_reference);
  current_sale public.sales%rowtype;
begin
  if current_user_id is null or not public.is_shop_member(target_shop_id) then
    raise exception 'You do not have access to this shop';
  end if;
  if selected_provider is null or selected_provider not in ('MTN MoMo', 'Airtel Money') then
    raise exception 'Select MTN MoMo or Airtel Money';
  end if;
  if clean_reference is null or char_length(clean_reference) not between 3 and 120 then
    raise exception 'Enter the transaction reference from the successful payment receipt';
  end if;

  select * into current_sale
  from public.sales as sale
  where sale.shop_id = target_shop_id
    and sale.id = target_sale_id
  for update;

  if not found or current_sale.payment_method <> 'Mobile money' or current_sale.status = 'voided' then
    raise exception 'This sale cannot be confirmed as a mobile payment';
  end if;

  if current_sale.payment_confirmation_status = 'manually_confirmed' then
    return jsonb_build_object('id', target_sale_id, 'status', 'manually_confirmed');
  end if;

  update public.sales as sale
  set payment_provider = selected_provider,
      payment_reference = clean_reference,
      payment_confirmation_status = 'manually_confirmed',
      payment_confirmed_at = now(),
      payment_confirmed_by = current_user_id
  where sale.shop_id = target_shop_id and sale.id = target_sale_id;

  return jsonb_build_object('id', target_sale_id, 'status', 'manually_confirmed');
end;
$$;

revoke all on function public.confirm_existing_mobile_payment(uuid, uuid, text, text) from public;
grant execute on function public.confirm_existing_mobile_payment(uuid, uuid, text, text) to authenticated;
