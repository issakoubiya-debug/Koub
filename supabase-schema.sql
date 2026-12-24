-- ============================================================
-- AGRI MANAGER v2.0 — Schéma PostgreSQL / Supabase multi-utilisateur
-- À exécuter dans l'éditeur SQL de votre projet Supabase.
-- Inclut l'isolation multi-organisations via Row Level Security (RLS).
-- ============================================================

create extension if not exists pgcrypto;

create table if not exists public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  phone text default '',
  address text default '',
  tax_id text default '',
  currency text default 'FCFA',
  footer text default 'Merci pour votre confiance.',
  created_at timestamptz not null default now()
);

create table if not exists public.memberships (
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('admin', 'manager', 'seller')) default 'manager',
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  unit text not null default 'kg',
  threshold numeric(14,2) not null default 100,
  unique (org_id, name)
);

create table if not exists public.contacts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  type text not null default 'Client',
  phone text default '',
  location text default '',
  note text default '',
  created_at timestamptz not null default now()
);

create table if not exists public.purchases (
  id text primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  date date not null,
  product_name text not null,
  supplier_name text default '',
  qty numeric(14,2) not null check (qty > 0),
  unit_price numeric(14,2) not null check (unit_price >= 0),
  fees numeric(14,2) not null default 0 check (fees >= 0),
  paid numeric(14,2) not null default 0 check (paid >= 0),
  method text default 'Espèces',
  note text default '',
  payments jsonb not null default '[]'::jsonb,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

create table if not exists public.sales (
  id text primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  date date not null,
  product_name text not null,
  client_name text default '',
  qty numeric(14,2) not null check (qty > 0),
  unit_price numeric(14,2) not null check (unit_price >= 0),
  paid numeric(14,2) not null default 0 check (paid >= 0),
  method text default 'Espèces',
  note text default '',
  payments jsonb not null default '[]'::jsonb,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

create table if not exists public.expenses (
  id text primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  date date not null,
  category text not null,
  amount numeric(14,2) not null check (amount > 0),
  method text default 'Espèces',
  note text default '',
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

-- RLS helpers
create or replace function public.is_org_member(target_org uuid)
returns boolean language sql security definer stable as $$
  select exists (
    select 1 from public.memberships
    where org_id = target_org and user_id = auth.uid()
  );
$$;

alter table public.organizations enable row level security;
alter table public.memberships enable row level security;
alter table public.products enable row level security;
alter table public.contacts enable row level security;
alter table public.purchases enable row level security;
alter table public.sales enable row level security;
alter table public.expenses enable row level security;

create policy "org_member_select" on public.organizations for select using (public.is_org_member(id));
create policy "membership_self_select" on public.memberships for select using (user_id = auth.uid());

create policy "products_rw" on public.products for all using (public.is_org_member(org_id)) with check (public.is_org_member(org_id));
create policy "contacts_rw" on public.contacts for all using (public.is_org_member(org_id)) with check (public.is_org_member(org_id));
create policy "purchases_rw" on public.purchases for all using (public.is_org_member(org_id)) with check (public.is_org_member(org_id));
create policy "sales_rw" on public.sales for all using (public.is_org_member(org_id)) with check (public.is_org_member(org_id));
create policy "expenses_rw" on public.expenses for all using (public.is_org_member(org_id)) with check (public.is_org_member(org_id));

-- Index de performance
create index if not exists idx_purchases_org_date on public.purchases (org_id, date desc);
create index if not exists idx_sales_org_date on public.sales (org_id, date desc);
create index if not exists idx_expenses_org_date on public.expenses (org_id, date desc);
