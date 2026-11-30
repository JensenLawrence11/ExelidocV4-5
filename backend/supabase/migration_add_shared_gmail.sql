-- Run once in Supabase SQL Editor to enable shared account data across Chrome and Office.

create table if not exists public.account_preferences (
  user_id uuid primary key references public.users(id) on delete cascade,
  sheets_launcher_x double precision,
  sheets_launcher_y double precision,
  updated_at timestamptz not null default now(),
  check ((sheets_launcher_x is null) = (sheets_launcher_y is null)),
  check (sheets_launcher_x is null or sheets_launcher_x between 0 and 1),
  check (sheets_launcher_y is null or sheets_launcher_y between 0 and 1)
);

alter table public.account_preferences enable row level security;

create table if not exists public.gmail_sync_consents (
  user_id uuid primary key references public.users(id) on delete cascade,
  enabled boolean not null default false,
  consent_version text not null,
  consented_at timestamptz not null default now(),
  last_synced_at timestamptz
);

create table if not exists public.gmail_synced_messages (
  user_id uuid not null references public.users(id) on delete cascade,
  message_id text not null,
  thread_id text not null default '',
  subject text not null default '',
  sender text not null default '',
  sent_at text not null default '',
  internal_date bigint not null default 0,
  snippet text not null default '',
  body text not null default '',
  labels text[] not null default '{}',
  updated_at timestamptz not null default now(),
  search_vector tsvector generated always as (
    to_tsvector(
      'simple',
      coalesce(subject, '') || ' ' || coalesce(sender, '') || ' '
      || coalesce(snippet, '') || ' ' || coalesce(body, '')
    )
  ) stored,
  primary key (user_id, message_id)
);

create index if not exists idx_gmail_synced_messages_search
  on public.gmail_synced_messages using gin(search_vector);
create index if not exists idx_gmail_synced_messages_user_date
  on public.gmail_synced_messages(user_id, internal_date desc);

alter table public.gmail_sync_consents enable row level security;
alter table public.gmail_synced_messages enable row level security;

create or replace function public.search_gmail_synced_messages(
  p_user_id uuid,
  p_query text,
  p_limit integer default 20
)
returns table (
  message_id text,
  thread_id text,
  subject text,
  sender text,
  sent_at text,
  internal_date bigint,
  snippet text
)
language sql
stable
security definer
set search_path = public
as $$
  select messages.message_id,
         messages.thread_id,
         messages.subject,
         messages.sender,
         messages.sent_at,
         messages.internal_date,
         messages.snippet
    from public.gmail_synced_messages as messages
   where messages.user_id = p_user_id
     and exists (
       select 1
         from public.gmail_sync_consents as consent
        where consent.user_id = p_user_id
          and consent.enabled
     )
     and messages.search_vector @@ websearch_to_tsquery('simple', p_query)
   order by messages.internal_date desc
   limit least(greatest(coalesce(p_limit, 20), 1), 20);
$$;

create or replace function public.sync_gmail_synced_messages(
  p_user_id uuid,
  p_messages jsonb,
  p_deleted_ids text[]
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  synced_count integer;
begin
  perform 1
    from public.gmail_sync_consents
   where user_id = p_user_id
     and enabled
   for update;

  if not found then
    return -1;
  end if;

  delete from public.gmail_synced_messages
   where user_id = p_user_id
     and message_id = any(coalesce(p_deleted_ids, '{}'::text[]));

  insert into public.gmail_synced_messages (
    user_id,
    message_id,
    thread_id,
    subject,
    sender,
    sent_at,
    internal_date,
    snippet,
    body,
    labels,
    updated_at
  )
  select p_user_id,
         message.message_id,
         message.thread_id,
         message.subject,
         message.sender,
         message.sent_at,
         message.internal_date,
         message.snippet,
         message.body,
         message.labels,
         message.updated_at
    from jsonb_to_recordset(coalesce(p_messages, '[]'::jsonb)) as message(
      message_id text,
      thread_id text,
      subject text,
      sender text,
      sent_at text,
      internal_date bigint,
      snippet text,
      body text,
      labels text[],
      updated_at timestamptz
    )
  on conflict (user_id, message_id) do update
    set thread_id = excluded.thread_id,
        subject = excluded.subject,
        sender = excluded.sender,
        sent_at = excluded.sent_at,
        internal_date = excluded.internal_date,
        snippet = excluded.snippet,
        body = excluded.body,
        labels = excluded.labels,
        updated_at = excluded.updated_at;

  get diagnostics synced_count = row_count;
  update public.gmail_sync_consents
     set last_synced_at = now()
   where user_id = p_user_id;
  return synced_count;
end;
$$;

create or replace function public.delete_gmail_account_data(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform 1
    from public.gmail_sync_consents
   where user_id = p_user_id
   for update;

  delete from public.gmail_synced_messages where user_id = p_user_id;
  delete from public.gmail_sync_consents where user_id = p_user_id;
end;
$$;

revoke all on function public.search_gmail_synced_messages(uuid, text, integer)
  from public, anon, authenticated;
revoke all on function public.sync_gmail_synced_messages(uuid, jsonb, text[])
  from public, anon, authenticated;
revoke all on function public.delete_gmail_account_data(uuid)
  from public, anon, authenticated;
grant execute on function public.search_gmail_synced_messages(uuid, text, integer)
  to service_role;
grant execute on function public.sync_gmail_synced_messages(uuid, jsonb, text[])
  to service_role;
grant execute on function public.delete_gmail_account_data(uuid)
  to service_role;
