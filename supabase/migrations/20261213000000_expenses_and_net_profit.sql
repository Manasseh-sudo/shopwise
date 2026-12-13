create table public.shop_expenses (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete restrict,
  category text not null check (category in ('Rent', 'Wages', 'Transport', 'Utilities', 'Supplies', 'Other')),
  amount numeric(12, 2) not null check (amount > 0),
  description text not null default '' check (char_length(description) <= 160),
  expense_date date not null default current_date,
  created_at timestamptz not null default now(),
  unique (shop_id, id)
);

create index shop_expenses_shop_date_idx
  on public.shop_expenses (shop_id, expense_date desc, created_at desc);

alter table public.shop_expenses enable row level security;

revoke all on table public.shop_expenses from public, anon, authenticated;
grant select, insert, update, delete on table public.shop_expenses to authenticated;

create policy "Owners can read shop expenses"
on public.shop_expenses for select to authenticated
using (exists (
  select 1 from public.shop_members as membership
  where membership.shop_id = shop_expenses.shop_id
    and membership.user_id = (select auth.uid())
    and membership.role = 'owner'
));

create policy "Owners can add shop expenses"
on public.shop_expenses for insert to authenticated
with check (exists (
  select 1 from public.shop_members as membership
  where membership.shop_id = shop_expenses.shop_id
    and membership.user_id = (select auth.uid())
    and membership.role = 'owner'
) and created_by = (select auth.uid()));

create policy "Owners can edit shop expenses"
on public.shop_expenses for update to authenticated
using (exists (
  select 1 from public.shop_members as membership
  where membership.shop_id = shop_expenses.shop_id
    and membership.user_id = (select auth.uid())
    and membership.role = 'owner'
))
with check (exists (
  select 1 from public.shop_members as membership
  where membership.shop_id = shop_expenses.shop_id
    and membership.user_id = (select auth.uid())
    and membership.role = 'owner'
));

create policy "Owners can delete shop expenses"
on public.shop_expenses for delete to authenticated
using (exists (
  select 1 from public.shop_members as membership
  where membership.shop_id = shop_expenses.shop_id
    and membership.user_id = (select auth.uid())
    and membership.role = 'owner'
));

create function public.get_owner_financial_summary(
  target_shop_id uuid,
  period_start date,
  period_end date
)
returns table(sales_revenue numeric, cost_total numeric, cost_complete boolean, expense_total numeric)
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

  if period_start is null or period_end is null or period_end < period_start then
    raise exception 'A valid financial report date range is required';
  end if;

  return query
  with sale_costs as (
    select sale.id,
           sale.total,
           coalesce(sum(item.unit_cost * item.quantity) filter (where item.unit_cost is not null), 0) as cost_total,
           coalesce(bool_and(item.unit_cost is not null), false) as cost_complete
    from public.sales as sale
    left join public.sale_items as item
      on item.shop_id = sale.shop_id
      and item.sale_id = sale.id
    where sale.shop_id = target_shop_id
      and sale.status = 'completed'
      and (sale.created_at at time zone 'Africa/Lusaka')::date between period_start and period_end
    group by sale.id, sale.total
  )
  select coalesce(sum(sale_costs.total), 0),
         coalesce(sum(sale_costs.cost_total), 0),
         coalesce(bool_and(sale_costs.cost_complete), true),
         (select coalesce(sum(expense.amount), 0)
          from public.shop_expenses as expense
          where expense.shop_id = target_shop_id
            and expense.expense_date between period_start and period_end)
  from sale_costs;
end;
$$;

revoke all on function public.get_owner_financial_summary(uuid, date, date) from public;
grant execute on function public.get_owner_financial_summary(uuid, date, date) to authenticated;
