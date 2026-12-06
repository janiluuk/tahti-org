# Tahti ry — running costs (home primary + Hetzner DR)

Operational opex for the **current** hosting shape: home-primary compute and
storage, warm Hetzner Helsinki (HEL1) failover, Cloudflare **DNS only**. GPU
boxes (LocalAI / Forge) are excluded — they stay optional on the LAN and are
disabled on failover.

Strategy and deeper comparisons:
[`infra-strategy.md`](infra-strategy.md),
[`hosting-budget.md`](hosting-budget.md),
[`hosting-budget-home-2026-2027.md`](hosting-budget-home-2026-2027.md),
[`failover-home-hetzner.md`](failover-home-hetzner.md).
Org-wide P&L (grants, staff, dues): [`financial-model.md`](financial-model.md),
[`budget-detailed.md`](budget-detailed.md). Topology:
[`../ops/ARCHITECTURE.md`](../ops/ARCHITECTURE.md).

Verify live Hetzner HEL1 quotes and your real kWh rate before treating these
as invoices.

## Monthly stack (steady state)

Home healthy; DR paid but idle except replication traffic.

| Line | Spec | ~€/mo | ~€/yr |
| ---- | ---- | ----- | ----- |
| Home electricity | Tahti stack hosts only (not GPU fleet); recompute with `kW × 24 × 365 × €/kWh` | ~80–130 | ~960–1,560 |
| UPS upkeep | Battery / expansion amortized | ~12 | ~150 |
| Storage contingency | ~1× 4 TB drive/yr at 2026 prices + parts | ~58 | ~700 |
| Domain / misc | DNS, odd fees (Let’s Encrypt free) | ~4 | ~50 |
| Hetzner AX52 | API + Postgres replica + Redis + CPU workers | 68 | 816 |
| Hetzner AX41-NVMe | MinIO offsite + Caddy edge | 43 | 516 |
| Cloudflare DNS | Free; Pro only if paid health checks | 0–20 | 0–240 |
| Hetzner traffic (standby) | Within 20 TB/server included | ~0 | ~0 |
| **Total (no GPU)** | | **~€265–335/mo** | **~€3.2–4.0k/yr** |

Without the Hetzner DR pair, home-only incremental opex was modeled at
~€2.98k/yr in the home hosting budget (including an older UpCloud DR line).
**Replacing UpCloud DR with HEL1 warm standby** is the ~€1.3–1.6k/yr Hetzner
block above.

```mermaid
pie title Steady_state_annual_opex_approx_EUR
  "Home electricity" : 1260
  "UPS and storage contingency" : 850
  "Domain misc" : 50
  "Hetzner AX52" : 816
  "Hetzner AX41" : 516
  "Cloudflare DNS band" : 120
```

## Failover month (home down)

Only the delta while DNS points at Hetzner:

| Line | Note | Rough |
| ---- | ---- | ----- |
| Extra Hetzner egress | €1/TB after included transfer | e.g. 5 TB → €5 |
| Ops time | Promote Postgres/MinIO, flip DNS, failback | human |

Live encode fleet and GPU transcode are **not** provisioned on HEL1; media
jobs queue or run CPU-only.

```mermaid
flowchart LR
  subgraph alwaysOn [Always_on_monthly]
    homePower[Home_power_UPS_disks]
    hzStandby[Hetzner_AX52_AX41]
    cfDns[Cloudflare_DNS]
  end
  subgraph whenDown [Only_when_home_down]
    egress[Hetzner_egress_overage]
    promote[Promote_DB_and_MinIO]
  end
  alwaysOn --> whenDown
```

## Compared to other hosting paths

| Path | ~Y1 infra opex | Capex | Notes |
| ---- | -------------- | ----- | ----- |
| Home + Hetzner DR (this page) | ~€3.2–4.0k | sunk home HW | Primary at home; HEL1 warm failover |
| Hetzner-primary (3 boxes) | ~€2.9k | €0 | From [`hosting-budget.md`](hosting-budget.md); weaker “Finnish colo” story |
| Owned Helsinki colo + fiber | ~€8.5k | ~€6k | Strong grant narrative; fiber dominates |
| Home without offsite DR | ~€2.5–3.0k | sunk | Rejected: power loss = total outage + data risk |

```mermaid
xychart-beta
  title "Y1_infra_opex_EUR_approx"
  x-axis [Home_plus_HEL1_DR, Hetzner_primary, Colo_plus_fiber]
  y-axis "EUR_per_year" 0 --> 9000
  bar [3600, 2868, 8460]
```

## Storage growth (not GPU)

~1.7 TB/yr new content (+ local redundancy) from the home budget model. Keep
EC MinIO on tahti.local; when HEL1 disks fill, add a Hetzner Storage Box
(~€3–10/mo for a few TB) rather than a GPU host.

## What this page is not

- Not the full org budget (director, legal, audit, grants) — see
  [`budget-detailed.md`](budget-detailed.md).
- Not a commitment to Cloudflare as CDN — DNS/DDNS only.
- Not pricing for vimage2/3/5 AI boxes — leave them off production DR and
  omit from Tahti platform opex unless the board decides otherwise.
