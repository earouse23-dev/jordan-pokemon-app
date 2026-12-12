-- Reconsider only the prior title rejections in derived eBay caches.
-- Does not change a sale, a quote, the provider cursors, TTLs or user data.
-- Run the SELECT first. Re-run with apply_review = true only after the
-- classifier and a sample of the retained rows pass the replay checks.
with settings as (select false as apply_review, 'titles-2026-12' as revision),
archives as materialized (
  select cache_key, fetched_at, body->>'cardId' as card_id,
         body->'upstreamExclusions' as excluded
  from public.provider_response_cache, settings
  where body->>'initialized' = 'true' and body ? 'cardId'
    and jsonb_typeof(body->'sales') = 'array'
    and jsonb_typeof(body->'upstreamExclusions') = 'array'
    and not body ? 'reviewCandidates'
    and body->>'reviewRevision' is distinct from revision
    and (refresh_until is null or refresh_until < now())
),
rejected as materialized (
  select distinct a.cache_key, split_part(ex->>'id', ':', 2) as id
  from archives a cross join lateral jsonb_array_elements(a.excluded) ex
  where ex->>'reason' = 'canonical_identity_mismatch'
    and ex->>'id' ~ '^pkmnprices:[0-9]+$'
),
-- The same transaction can be returned by initial, incremental and
-- correction pages. Prefer the newest provider revision, never the first hit.
raw as materialized (
  select distinct on (s->>'id') s->>'id' as id, s as sale, pc.fetched_at
  from public.provider_response_cache pc
  cross join lateral jsonb_array_elements(case when pc.body->'data'->0 ? 'sold_at'
    then pc.body->'data' end) s
  where s ? 'sold_at' and s ? 'id' and s ? 'listing_url' and s ? 'ingested_at'
  order by s->>'id', s->>'updated_at' desc nulls last, pc.fetched_at desc
),
queued as materialized (
  select a.cache_key, a.card_id, a.fetched_at,
         jsonb_agg(sale - 'seller_country' order by r.id) as rows
  from archives a join rejected r using (cache_key) join raw s using (id)
  -- Never move a later correction into an archive yet to poll it.
  where sale->>'attribution' = 'exact'
    and coalesce(sale->>'updated_at', sale->>'ingested_at')::timestamptz <= a.fetched_at
  group by a.cache_key, a.card_id, a.fetched_at
),
applied as (
  update public.provider_response_cache pc
  set body = pc.body || jsonb_build_object('reviewCandidates', q.rows, 'reviewRevision', revision)
  from queued q, settings
  where apply_review and pc.cache_key = q.cache_key and pc.fetched_at = q.fetched_at
    and (pc.refresh_until is null or pc.refresh_until < now())
    and not pc.body ? 'reviewCandidates'
  returning pc.cache_key
)
select count(*) as eligible_archives, count(distinct card_id) as cards,
       coalesce(sum(jsonb_array_length(rows)), 0) as candidates,
       (select count(*) from applied) as queued_archives
from queued;
