# Temu Collector Implementation Notes

## 2026-06-18 Collection Validation Summary

Context:

- Project docs define the next engineering step as collection completeness validation.
- The MVP already writes raw JSONL, normalized JSONL, and `latest-status.json`, but it did not leave a machine-readable summary that answers whether the latest collection looks complete.

Current MVP implementation:

- After every local-server ingest, the server builds a validation summary for the same `source_module` and `batch_id`.
- Summaries are written to:
  - `local-server/data/validation/YYYY-MM-DD/{source_module}-{batch_id}.json`
  - `local-server/data/latest-validation.json`
- The summary groups records by region, stat date, report scope, report subtype, source SPU/goods ID, and requested granularity.
- Each group records raw record count, raw row count, normalized row count, expected total when discoverable, page numbers, page row counts, completeness flag, and issues.
- The local server exposes `GET /validation/latest`.
- The extension popup adds `查看最近采集校验`, which reads the latest summary through the background service worker.

Validation rules:

- If a source response marks `is_complete = false`, the group is incomplete.
- If raw rows were captured but no normalized rows were written, the group is incomplete.
- If an API/page total is available and captured raw rows are below that total, the group is incomplete.
- Export-only captures can be complete with zero normalized rows because their primary artifact is the saved file.

Open verification:

- The rule set is intentionally conservative. After more live collections, module-specific expected totals may need tightening for daily loops and multi-region jobs.

## 2026-06-16 Product Traffic SPU Mapping

Context:

- The database design uses `SPU ID` as the business identifier for product traffic.
- The product traffic page also presents product data by `SPU / SPU ID`.
- The backend product traffic APIs use a hidden `goodsId` parameter:
  - `/api/seller/full/flow/analysis/goods/list` accepts `goodsIdList`.
  - `/api/seller/full/flow/analysis/goods/detail` accepts `goodsId`.
- `goodsId` is not treated as the business key for product traffic. It is only an interface-level helper ID.

Current MVP implementation:

- The extension UI accepts `SPU ID`.
- The local server exposes `/lookup/sales-management-goods-id`.
- The lookup scans `local-server/data/raw/*/sales-management.jsonl`.
- It resolves `productId / spuId / spu` from sales-management raw rows to the hidden `goodsId`.
- The extension uses the resolved `goodsId` only when calling Temu product traffic APIs.
- Raw product traffic records preserve both identifiers:
  - `source_spu_id` or `source_spu_ids`
  - `source_goods_id` or `source_goods_ids`

Database integration notes:

- Keep `SPU ID` as the primary product key for:
  - `fact_product_traffic_daily`
  - `fact_product_traffic_link_daily`
  - `view_product_traffic_total_daily`
- Keep `goodsId` as source metadata or an auxiliary mapping column, not as the fact table business key.
- When database ingestion is added, replace raw-file scanning with a durable mapping table, for example:
  - `dim_product_id_mapping`
  - columns: `store_id`, `spu_id`, `goods_id`, `product_skc_id`, `source_module`, `first_seen_at`, `last_seen_at`
- Refresh the mapping from authoritative product/sales/listing sources before product traffic collection.
- If a `SPU ID` cannot be resolved to `goodsId`, do not silently drop it. Mark it as unresolved and request a product-listing or sales-management refresh.

Open verification:

- Product traffic list/detail API date semantics still need validation from successful non-empty responses.

## 2026-06-17 Product Listing Capture

Context:

- The database design treats product listing as `GLOBAL_NO_REGION` product dimension data for `dim_product_listing`.
- Product listing should refresh product/SPU/SKC status and ID mapping before downstream fact collection relies on product identifiers.

Current MVP implementation:

- The extension observes POST XHR requests made from likely seller product-list pages.
- The user should open the product list page, apply page filters, and click the page query once.
- The popup provides:
  - `商品列表：查看已捕获接口`
  - `商品列表：采集全部快照`
- Collection reuses the captured request and only rewrites pagination fields such as `pageNum`, `pageNo`, `pageNumber`, `page_size`, `pageSize`, `size`, `limit`, and `offset`.
- Raw records are saved as `product-listing` with `page_no`, `page_size`, `page_fields_applied`, and the original request/response bodies.
- Normalized rows extract common product dimension fields when present: `product_id`, `spu_id`, `goods_id`, `product_skc_id`, `product_name`, image, category, status, price, currency, created time, and updated time. The full raw row is preserved for later database mapping refinements.

Open verification:

- The exact Temu product-list endpoint and response field names need validation from the first successful capture.

## 2026-06-16 Store Traffic Request Capture

Context:

- The database design requires store traffic to be collected by `GLOBAL / US / EU`.
- Old Jiangyang extension versions expose product traffic endpoints, but no clear store traffic endpoint was found.
- The store traffic page URL is known:
  - `/main/mall-flux-analysis-full`

Current MVP implementation:

- The extension observes POST XHR requests made from the store traffic page.
- It stores the latest captured request per region in `chrome.storage.local`.
- The UI provides:
  - `店铺流量：查看已捕获接口`
  - `店铺流量：采集原始数据（自动翻页）`
- Collection reuses the captured URL and request body, then changes the detected page field (`pageNum` or `pageNo`) to auto-page until the API `total` is covered.
- Collection overwrites recognized date range fields with the extension `startDate / endDate`.
- Collection forces recognized time granularity fields to daily (`DAY` or numeric `1`).
- Store traffic range collection is capped at 60 days per request, matching the page limit.
- Raw records are saved as `store-traffic`.

Database integration notes:

- Keep `region_code` in `fact_store_traffic_daily`.
- Full store totals should be calculated from `GLOBAL + US + EU`.
- Ratio metrics should be recalculated from summed numerators and denominators.
- Once the store traffic endpoint is confirmed stable, move it from capture-based operation to an explicit module config.

Open verification:

- Store traffic endpoint path and request body still need validation from the first successful captured request.
- Date field detection should be tightened after raw captured request fields are known.

Update after live capture:

- The currently captured store traffic request is:
  - `https://agentseller.temu.com/api/phantom/xg/pfb/a4`
  - request body shape: `appKey`, encrypted `data`, `sign`, `timestamp`
- This means date range, daily granularity, and pagination parameters are not visible as normal JSON fields.
- The MVP must not mutate this encrypted payload. Changing outer fields would not change the real query and may invalidate the signature.
- Current behavior:
  - encrypted payload requests are not used as the primary data source;
  - the extension injects a read-only scraper into the opened store traffic page and saves the rendered table rows;
  - when pagination is present, the scraper clicks the next-page control and merges rows until the page total is reached or no next page is available;
  - raw records are marked with `request_mode = page_dom_table`;
  - `date_override_supported = false`;
  - `auto_paging_supported = false`;
  - `requested_granularity = PAGE_RENDERED`;
  - normalized records are generated from `response_body.rows`.
- Practical use for now:
  - choose the desired date and daily view inside the Temu store traffic page;
  - set the page size to 100 rows when available;
  - click the page query button so the browser generates the signed request;
  - use the extension to save the page table data.
- Store traffic daily table fallback headers:
  - 日期
  - 总浏览量
  - 总访客数
  - 总支付买家数
  - 总支付转化率
  - 总支付件数
  - 商品浏览量
  - 商品访客数
  - 商详支付买家数
  - 商详支付转化率
  - 店铺页浏览量
  - 店铺页面访客数
  - 店铺页支付买家数
  - 店铺页支付转化率
- Future path for automated historical store traffic:
  - switch from backend request mutation to page-driven collection;
  - inject a content script into the existing logged-in page;
  - set the page date picker/day granularity through DOM actions;
  - let the Temu page generate the encrypted request/signature;
  - intercept and save the response.

## 2026-06-16 Ad Promotion Page Capture

Context:

- Database design maps promotion data to `fact_ad_promotion_daily`.
- Promotion data is not region-split and should use `GLOBAL_NO_REGION`.
- The source pages are:
  - `https://ads.temu.com/data-report.html`
  - `https://ads.temu.com/goods-report.html?goods_id=...`
- The promotion fact table uses `goods_id` as the primary product identifier. `spu_id` is only a cross-page bridge.

Current MVP implementation:

- The extension first captures the latest POST XHR request made by `ads.temu.com`.
- `推广数据：查看已捕获接口` shows the latest captured request.
- `推广数据：接口采集` replays the captured request with the current browser session and saves the API response.
- If the latest captured request is `reports/queryReports`, the extension reuses it as the request template.
- If there is no captured report request, the extension uses a built-in `reports/queryReports` template.
- The extension rewrites `start_ts`, `end_ts`, `last_start_ts`, `last_end_ts`, and `time_type` from the popup date range before requesting data.
- Store report and goods report captured templates are stored separately, so opening the goods report page does not overwrite the validated store report flow.
- `reports/queryReports` is the store daily trend report source.
- `ad/ads_report` is the goods/ad list report source. The extension treats it as `GOODS_REPORT`, rewrites `start_time` / `end_time`, resets `page_number`, and auto-pages until the returned `ads_detail` count is smaller than `page_size`.
- For goods/ad list collection, the popup date range is a daily loop range, not one aggregate query. Each date is requested separately with `start_time` and `end_time` set to that single day, then all pages for that day are saved with `stat_date` equal to that day.
- Goods/ad list collection now records `report_subtype`: `GOODS_GLOBAL_PROMOTION` for `columns_type=21` full-domain promotion, and `GOODS_BID_PROMOTION` for `columns_type=14` promotion-bid data. Unknown goods table column types are kept as `GOODS_REPORT_COLUMNS_<columns_type>` until mapped.
- Goods report collection still accepts `SPU ID` in the popup. The extension resolves `SPU ID -> goodsId` from previously captured sales-management raw data, then only uses `goodsId` as the hidden ads API parameter.
- Goods report raw records are saved with `report_scope: GOODS_REPORT`, `report_subtype`, `source_spu_id`, and `source_goods_id`; normalized rows use those context fields if the ads response does not repeat product identifiers on each daily row.
- Promotion collection does not use rendered table capture, per the current no-plaintext-capture requirement.
- User only needs to stay logged in to `ads.temu.com`; manual page query is no longer required for every collection.
- Raw records are saved as `ad-promotion`.
- Normalized records are generated from `result.reports_item_list`.
- The ads report API may return `columns_list: []`, so the local server now adds a fixed frontend table mapping for store-report rows:
  `data_date`, `ad_spend`, `net_ad_spend`, `total_order_pay_amt`, `total_roas`, `total_acos`, `total_transaction_cost`, `total_order_pay_cnt`, `total_goods_num`, `total_impr_cnt`, `total_clk_cnt`, `total_ctr`, `total_cvr`, `total_cart_cnt`, `net_order_pay_amt`, `net_roas`, `net_acos`, `net_transaction_cost`, `net_order_pay_cnt`, `net_goods_num`.
  Each normalized row includes `frontend_table_values` with `column_index`, `key`, `label`, and `value` for direct comparison with the rendered ads table.
- `region_code` is always `GLOBAL_NO_REGION`.

Open verification:

- Goods-report specific column naming should be checked separately if its rendered table diverges from store-report columns.
