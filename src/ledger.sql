-- The ledger: raw events in, one class per event, rollups out. Rules are in SPEC.md.

create table cost_events (
  event_id text primary key,
  source text not null,
  user_ref text not null,
  workspace_ref text,
  role_ref text,
  internal boolean not null,
  plan text,
  action text not null,
  provider text,
  status text not null,
  outcome text,
  estimated_cost_usd numeric,
  actual_cost_usd numeric,          -- null = never measured (A2)
  created_at timestamptz not null,
  settled_at timestamptz
);

-- One class per event (A1), checked in SPEC order.
create view classified as
with ranked as (
  select e.*,
         case when e.status = 'settled' and e.role_ref is not null
              then row_number() over (
                     partition by e.status = 'settled', e.user_ref, e.role_ref, e.action, e.provider
                     order by e.created_at, e.event_id)
         end as repeat_rank
  from cost_events e
)
select r.*,
       case
         when r.internal then 'internal'
         when r.status in ('released', 'blocked', 'estimated', 'failed')
           or r.outcome in ('none_found', 'all_rejected', 'no_domain') then 'no_output'
         when r.repeat_rank > 1 then 'rework'
         else 'delivered'
       end as cost_class,
       coalesce(r.actual_cost_usd, 0) as spend_usd,
       r.actual_cost_usd is null as unmeasured,
       -- A resume score is metered as two lines (an internal step and the model call); count it once.
       not (r.action = 'resume_score' and r.provider = 'internal') as is_unit,
       date_trunc('week', r.created_at at time zone 'UTC')::date as week
from ranked r;

create view cost_by_class as
select cost_class,
       count(*) as events,
       count(*) filter (where unmeasured) as unmeasured_events,
       round(sum(spend_usd), 4) as spend_usd
from classified
group by cost_class;

create view cost_by_action as
select action,
       count(*) filter (where cost_class = 'delivered' and is_unit) as delivered_units,
       count(*) as events,
       round(sum(spend_usd), 4) as spend_usd,
       round(sum(spend_usd) filter (where cost_class = 'delivered')
             / nullif(count(*) filter (where cost_class = 'delivered' and is_unit), 0), 4) as cost_per_delivered_unit_usd,
       round(sum(estimated_cost_usd) filter (where not unmeasured and actual_cost_usd > 0)
             / nullif(sum(actual_cost_usd) filter (where actual_cost_usd > 0), 0), 2) as estimate_to_actual_ratio
from classified
group by action;

-- Cost to serve one role, outside accounts only.
create view cost_per_role_task as
select user_ref, role_ref,
       count(*) as events,
       round(sum(spend_usd), 4) as spend_usd,
       round(sum(spend_usd) filter (where cost_class = 'delivered'), 4) as delivered_usd,
       round(sum(spend_usd) filter (where cost_class = 'rework'), 4) as rework_usd,
       round(sum(spend_usd) filter (where cost_class = 'no_output'), 4) as no_output_usd
from classified
where not internal and role_ref is not null
group by user_ref, role_ref;

create view weekly as
select week,
       round(sum(spend_usd), 4) as spend_usd,
       round(sum(spend_usd) filter (where cost_class = 'delivered'), 4) as delivered_usd,
       count(*) filter (where cost_class = 'delivered' and is_unit) as delivered_units
from classified
group by week;

create view weekly_driver_spend as
select week, cost_class, action, sum(spend_usd) as spend_usd
from classified
group by week, cost_class, action;

-- Growth-or-waste rule (SPEC). The week before is the nearest earlier week with any events.
create view weekly_growth_or_waste as
with w as (
  select *,
         spend_usd - coalesce(lag(spend_usd) over (order by week), 0) as change_usd,
         coalesce(delivered_usd, 0) - coalesce(lag(delivered_usd) over (order by week), 0) as delivered_change_usd,
         lag(week) over (order by week) as prev_week
  from weekly
),
driver as (
  select distinct on (cur.week) cur.week, cur.cost_class, cur.action,
         cur.spend_usd - coalesce(prev.spend_usd, 0) as rise_usd
  from weekly_driver_spend cur
  join w on w.week = cur.week
  left join weekly_driver_spend prev
    on prev.week = w.prev_week and prev.cost_class = cur.cost_class and prev.action = cur.action
  order by cur.week, cur.spend_usd - coalesce(prev.spend_usd, 0) desc
)
select w.week, w.spend_usd, w.delivered_units,
       round(w.change_usd, 4) as spend_change_usd,
       round(w.delivered_change_usd, 4) as delivered_part_usd,
       round(w.change_usd - w.delivered_change_usd, 4) as other_part_usd,
       case
         when abs(w.change_usd) < 0.01 then 'flat'
         when w.change_usd < 0 then 'down'
         when w.delivered_change_usd >= w.change_usd / 2 then 'growth'
         else 'waste'
       end as verdict,
       case when w.change_usd >= 0.01 and d.rise_usd > 0 then d.cost_class || ' / ' || d.action end as driver,
       case when w.change_usd >= 0.01 and d.rise_usd > 0 then round(d.rise_usd, 4) end as driver_rise_usd
from w
left join driver d on d.week = w.week
order by w.week;
