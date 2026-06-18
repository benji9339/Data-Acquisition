# Temu Region Collection Policy

Source: `Temu数据结构_补充版.xlsx`, sheets `03_汇总规则` and `08_区域区分说明`.

## No Region Split

These pages are displayed as global-scope data in the Temu UI, but they do not have `GLOBAL / US / EU` switching.
Use `GLOBAL_NO_REGION` to distinguish this scope from the `GLOBAL` region used by region-split pages.

| Page/Data Domain | MVP region_code | Target Table |
| --- | --- | --- |
| 销售管理 | `GLOBAL_NO_REGION` | `fact_sales_sku_inventory_daily` / `fact_sales_spu_inventory_daily` |
| 商品列表 | `GLOBAL_NO_REGION` | `dim_product_listing` |
| 上新生命周期 | `GLOBAL_NO_REGION` | `dim_product_listing` |
| 推广数据页面 | `GLOBAL_NO_REGION` | `fact_ad_promotion_daily` |
| 数据报表/推广部分 | `GLOBAL_NO_REGION` | `fact_ad_promotion_daily` |

Rules:

- Do not collect or sum these pages by region.
- Do not label this data as `GLOBAL`; reserve `GLOBAL` for the actual global region on region-split pages.
- `GLOBAL_NO_REGION` is a collection-scope marker for "global data without region split". Final database tables can omit `region_code` for these domains if preferred, but the raw collection files should keep this marker.

## Region Split Required

These pages must be collected separately by region.

| Page/Data Domain | Regions | Target Table/View |
| --- | --- | --- |
| 流量分析-商品流量 | `GLOBAL` / `US` / `EU` | `fact_product_traffic_daily` / `fact_product_traffic_link_daily` / `view_product_traffic_total_daily` |
| 流量分析-店铺流量 | `GLOBAL` / `US` / `EU` | `fact_store_traffic_daily` / `view_store_traffic_total_daily` |
| 活动数据 | `GLOBAL` / `US` / `EU` | `fact_activity_product_daily` / `view_activity_product_total_daily` |

Rules:

- Raw fact tables should keep `region_code`.
- Full-scope totals are calculated as `GLOBAL + US + EU`.
- `GLOBAL` is an independent region, not the non-region global-scope page data.
- Additive metrics can be summed: impressions, clicks, visitors, carts, orders, units, sales amount, spend.
- Ratio metrics must be recalculated from summed numerator and denominator: CTR, CVR, ROAS, cost ratio, average order value.

## MVP Status

- `sales-management`: no region split, writes `region_code = GLOBAL_NO_REGION`.
- `activity-data`: region split, defaults to `GLOBAL / US / EU`.
- `product-traffic`: region split, defaults to `GLOBAL / US / EU`; raw list data writes `product-traffic`, product link/source detail writes `product-traffic-link`.
- `store-traffic`: should follow the same region-split rule when added; endpoint still needs live-page confirmation.
