-- Limit bulk sale creation even when a client bypasses the browser UI.
create index if not exists sales_shop_cashier_created_idx
  on public.sales (shop_id, cashier_id, created_at desc);

create or replace function public.enforce_sale_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  recent_sales integer;
begin
  -- Serialize inserts for one cashier and shop before counting recent sales.
  perform pg_advisory_xact_lock(hashtextextended(
    new.shop_id::text || ':' || new.cashier_id::text || ':sales-per-minute', 0
  ));

  select count(*)::integer into recent_sales
  from public.sales as sale
  where sale.shop_id = new.shop_id
    and sale.cashier_id = new.cashier_id
    and sale.created_at > now() - interval '1 minute';

  if recent_sales >= 60 then
    raise exception 'Sale limit reached. Wait a minute before recording more sales.'
      using errcode = '54000';
  end if;

  return new;
end;
$$;

revoke all on function public.enforce_sale_rate_limit() from public, anon, authenticated;

drop trigger if exists sales_rate_limit_before_insert on public.sales;
create trigger sales_rate_limit_before_insert
before insert on public.sales
for each row execute function public.enforce_sale_rate_limit();
