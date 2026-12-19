-- TCG Manager: phone / PC notifications (Web Push) for new chat messages and build suggestions
-- (run after 001–006, then deploy the Edge Function in supabase/functions/push).
-- How it works:
--   1. A browser that turns notifications on saves its push address here (push_subscriptions).
--   2. When a chat message or a build suggestion is added, a trigger writes one notification per
--      person to push_outbox (only people who have notifications on), then wakes the Edge Function
--      "push" through pg_net.
--   3. The Edge Function takes the waiting notifications, sends them, and forgets addresses the
--      browser has thrown away. It makes its own signing keys (VAPID) on first use and keeps them
--      in push_config, so no key has to be copied by hand.
-- Nobody can read these tables from the site: everything goes through the functions below, and
-- only the Edge Function (service role) reads push_outbox, push_config and the addresses.
-- Safe to run more than once.

create extension if not exists pg_net with schema extensions;

create table if not exists public.push_subscriptions (
  endpoint     text        primary key check (char_length(endpoint) < 1000 and endpoint ~ '^https://'),
  user_id      uuid        not null references auth.users (id) on delete cascade,
  p256dh       text        not null check (char_length(p256dh) between 1 and 200),
  auth         text        not null check (char_length(auth) between 1 and 100),
  created_at   timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);

create table if not exists public.push_outbox (
  id         bigint      generated always as identity primary key,
  user_id    uuid        not null references auth.users (id) on delete cascade,
  payload    jsonb       not null,
  created_at timestamptz not null default now()
);

create table if not exists public.push_config (
  id          int         primary key check (id = 1),
  public_key  text        not null,
  private_key text        not null,
  created_at  timestamptz not null default now()
);

alter table public.push_subscriptions enable row level security;
alter table public.push_outbox enable row level security;
alter table public.push_config enable row level security;
revoke all on public.push_subscriptions, public.push_outbox, public.push_config from anon, authenticated;
grant select, insert, update, delete on public.push_subscriptions, public.push_outbox, public.push_config to service_role;

-- ---------- from the site ----------

-- This browser's push address now belongs to me (a shared PC moves to whoever turned it on last).
create or replace function public.save_push_subscription(sub_endpoint text, sub_p256dh text, sub_auth text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'ログインが必要です。' using errcode = '42501'; end if;
  insert into public.push_subscriptions (endpoint, user_id, p256dh, auth) values (sub_endpoint, uid, sub_p256dh, sub_auth)
    on conflict (endpoint) do update set user_id = uid, p256dh = excluded.p256dh, auth = excluded.auth, created_at = now();
  -- at most 10 devices per person: drop the oldest
  delete from public.push_subscriptions where user_id = uid and endpoint not in (
    select endpoint from public.push_subscriptions where user_id = uid order by created_at desc limit 10);
end;
$$;

create or replace function public.delete_push_subscription(sub_endpoint text)
returns void language sql volatile security definer set search_path = '' as $$
  delete from public.push_subscriptions where endpoint = sub_endpoint and user_id = (select auth.uid());
$$;

create or replace function public.has_push_subscription(sub_endpoint text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.push_subscriptions where endpoint = sub_endpoint and user_id = (select auth.uid()));
$$;

-- ---------- queueing ----------

-- Wakes the Edge Function. A failure here never blocks the message itself.
create or replace function public.tcg_push_wake()
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  perform net.http_post(
    url := 'https://tkiyguvgrintoszlocvt.supabase.co/functions/v1/push',
    body := jsonb_build_object('type', 'run'),
    headers := jsonb_build_object('Content-Type', 'application/json'));
exception when others then
  raise warning 'push wake failed: %', sqlerrm;
end;
$$;

create or replace function public.tcg_push_on_message()
returns trigger language plpgsql volatile security definer set search_path = '' as $$
declare n int; preview text;
begin
  if new.deleted_at is not null then return new; end if;
  preview := case
    when new.body ~ '[?&]deck=[A-HJ-NP-Z2-9]{10}' then 'デッキを共有しました'
    when btrim(new.body) <> '' then regexp_replace(btrim(new.body), '\s+', ' ', 'g')
    else 'カードを' || jsonb_array_length(new.cards) || '枚送りました' end;
  insert into public.push_outbox (user_id, payload)
  select m.user_id, jsonb_build_object(
      'title', g.name,
      'body', left(coalesce(s.display_name, 'メンバー') || '：' || preview, 140),
      'url', '?group=' || new.group_id,
      'tag', 'group-' || new.group_id)
    from public.group_members m
    join public.groups g on g.id = new.group_id
    left join public.group_members s on s.group_id = new.group_id and s.user_id = new.sender_id
    where m.group_id = new.group_id and m.left_at is null and m.user_id <> new.sender_id
      and exists (select 1 from public.push_subscriptions p where p.user_id = m.user_id);
  get diagnostics n = row_count;
  if n > 0 then perform public.tcg_push_wake(); end if;
  return new;
end;
$$;

create or replace function public.tcg_push_on_suggestion()
returns trigger language plpgsql volatile security definer set search_path = '' as $$
declare n int; d public.shared_decks;
begin
  select * into d from public.shared_decks where id = new.deck_id;
  if d.id is null then return new; end if;
  insert into public.push_outbox (user_id, payload)
  select u, jsonb_build_object(
      'title', '構築提案が届きました',
      'body', left(coalesce(nullif(new.author_name, ''), '誰か') || 'さんから「' || d.name || '」へ' ||
                   case when btrim(new.reason) <> '' then '：' || regexp_replace(btrim(new.reason), '\s+', ' ', 'g') else '' end, 140),
      'url', '?deck=' || d.code,
      'tag', 'deck-' || d.id)
    from unnest(array[d.owner_id] || d.editor_ids) u
    where u <> new.author_id and exists (select 1 from public.push_subscriptions p where p.user_id = u);
  get diagnostics n = row_count;
  if n > 0 then perform public.tcg_push_wake(); end if;
  return new;
end;
$$;

drop trigger if exists tcg_push_message on public.group_messages;
create trigger tcg_push_message after insert on public.group_messages
  for each row execute function public.tcg_push_on_message();
drop trigger if exists tcg_push_suggestion on public.deck_suggestions;
create trigger tcg_push_suggestion after insert on public.deck_suggestions
  for each row execute function public.tcg_push_on_suggestion();

-- ---------- for the Edge Function (service role only) ----------

-- Takes up to max_jobs waiting notifications; two runs at once never take the same one.
create or replace function public.tcg_push_claim(max_jobs int)
returns setof jsonb language sql volatile security definer set search_path = '' as $$
  with taken as (
    delete from public.push_outbox where id in (
      select id from public.push_outbox order by id limit greatest(1, least(max_jobs, 500)) for update skip locked)
    returning id, user_id, payload, created_at)
  select jsonb_build_object('id', id, 'user_id', user_id, 'payload', payload) from taken
    where created_at > now() - interval '1 day';   -- older ones are dropped, not sent
$$;

-- ---------- permissions ----------
revoke all on function public.save_push_subscription(text, text, text), public.delete_push_subscription(text),
  public.has_push_subscription(text), public.tcg_push_wake(), public.tcg_push_on_message(), public.tcg_push_on_suggestion(),
  public.tcg_push_claim(int) from public, anon, authenticated;
grant execute on function public.save_push_subscription(text, text, text), public.delete_push_subscription(text),
  public.has_push_subscription(text) to authenticated;
grant execute on function public.tcg_push_claim(int) to service_role;
