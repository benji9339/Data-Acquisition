# Temu Data Collector MVP

这是最小化验证版本，当前只验证页面原始数据采集：

```text
已登录的浏览器会话
  -> 浏览器插件直接请求 Temu 销售管理接口
  -> 本地服务保存每一页原始返回
  -> 后续再做筛选、清洗、入库
```

当前 MVP 不捕获页面筛选条件，也不在采集阶段做筛选。先把页面接口返回的原始数据拿完整。

## 1. 启动本地服务

在这个目录运行：

```powershell
cd "C:\Users\Benji\Documents\New project 2\temu-data-mvp\local-server"
npm start
```

服务地址：

```text
http://127.0.0.1:8787
```

采集结果写入：

```text
C:\Users\Benji\Documents\New project 2\temu-data-mvp\local-server\data
```

核心文件：

- `raw/YYYY-MM-DD/sales-management.jsonl`：每一页接口原始返回，后续以它为准。
- `raw/YYYY-MM-DD/activity-data.jsonl`：活动数据三地域接口原始返回。
- `raw/YYYY-MM-DD/product-traffic.jsonl`：商品流量列表三地域接口原始返回。
- `raw/YYYY-MM-DD/product-traffic-link.jsonl`：商品流量链接/来源明细三地域接口原始返回。
- `raw/YYYY-MM-DD/store-traffic.jsonl`：店铺流量三地域接口原始返回。
- `normalized/YYYY-MM-DD/sales-management.jsonl`：临时展开后的 SKU 级结果，仅用于快速验证。
- `latest-status.json`：最近一次写入状态。
- `validation/YYYY-MM-DD/*.json`：按采集批次生成的完整性校验摘要。
- `latest-validation.json`：最近一次采集校验摘要，可在插件里点“查看最近采集校验”查看。

实现登记：

- `docs/region-policy.md`：记录区域口径，区分 `GLOBAL_NO_REGION` 和 `GLOBAL / US / EU`。
- `docs/implementation-notes.md`：记录 MVP 里的临时实现决策，例如商品流量 `SPU ID -> goodsId` 隐藏映射。

## 2. 重新加载插件

打开：

```text
chrome://extensions
```

选择这个目录重新加载：

```text
C:\Users\Benji\Documents\New project 2\temu-data-mvp\extension
```

如果插件已经加载，点一次“重新加载”即可。

## 3. 采集销售管理全量原始数据

1. 在同一个浏览器里打开并登录 Temu 后台。
2. 打开插件弹窗。
3. 先点“检测本地服务”。
4. 点“全量采集销售管理”。

当前销售管理接口默认请求体为：

```json
{
  "pageNo": 1,
  "pageSize": 40,
  "isLack": 0,
  "priceAdjustRecentDays": 7
}
```

插件会自动递增 `pageNo`，直到接口返回的 `total` 被采完。按你当前页面看到的 `574` 条 SPU，预计会采集约 `15` 页。

每次全量采集会生成一个 `batch_id`，后续可以用它区分同一次采集的所有页面。

“销售管理指定采集页数”只影响“销售管理：采集指定页数”按钮，用于接口调试和页面对照；“销售管理：采集全部快照”会按接口 `total` 自动采完。

## 4. 采集活动数据三地域原始数据

活动数据接口：

```text
/api/activity/data/goods/detail
```

插件会依次请求：

- `GLOBAL`: `https://agentseller.temu.com`
- `US`: `https://agentseller-us.temu.com`
- `EU`: `https://agentseller-eu.temu.com`

默认请求体为：

```json
{
  "pageNum": 1,
  "pageSize": 500,
  "statStartDate": "YYYY-MM-DD",
  "statEndDate": "YYYY-MM-DD"
}
```

勾选需要采集的区域后：

- 点击“区间聚合采集活动数据”：把开始日期到结束日期作为一个区间请求，适合过往历史数据快速补数或页面区间口径验证。
- 点击“采集活动数据（按日）”：从开始日期循环到结束日期，每天单独请求并保存，适合日常增量进入 `fact_activity_product_daily`。

后续完整活动数据 = `GLOBAL + US + EU`，比例类指标后面再统一重算。

如果返回 `403 / 40001`，先分别打开这三个页面确认都能正常进入：

- `https://agentseller.temu.com/main/act/data-full`
- `https://agentseller-us.temu.com/main/act/data-full`
- `https://agentseller-eu.temu.com/main/act/data-full`

活动数据接口会按区域使用对应页面的登录态。某个区域未登录时，插件会在结果里的 `failed` 字段标出具体区域。你也可以只勾选一个区域单独验证。

## 5. 采集商品流量三地域原始数据

商品流量页面：

```text
https://agentseller.temu.com/main/flux-analysis-full
https://agentseller-us.temu.com/main/flux-analysis-full
https://agentseller-eu.temu.com/main/flux-analysis-full
```

当前已加入两个接口：

```text
/api/seller/full/flow/analysis/goods/list
/api/seller/full/flow/analysis/goods/detail
```

插件会依次请求：

- `GLOBAL`: `https://agentseller.temu.com`
- `US`: `https://agentseller-us.temu.com`
- `EU`: `https://agentseller-eu.temu.com`

“商品流量：采集列表原始数据”默认请求体：

```json
{
  "pageNum": 1,
  "pageSize": 30,
  "timeDimension": 2
}
```

这个按钮采集商品流量列表层面的汇总数据，对应 `fact_product_traffic_daily` 的主要来源。它受“商品流量列表采集页数”控制，适合快速验证某个 SPU 在 `GLOBAL / US / EU` 三个区域的曝光、点击、访客、加购、支付等汇总字段。

如果填写了 `SPU ID`，插件会先从已采集的销售管理 raw 数据中解析出隐藏 `goodsId`，再额外传入：

```json
{
  "goodsIdList": ["601099578165994"]
}
```

“商品流量：采集链接明细”需要填写至少一个 `SPU ID`，插件会自动解析隐藏 `goodsId`，默认请求体：

```json
{
  "pageNum": 1,
  "pageSize": 40,
  "siteId": -1,
  "goodsId": "601099578165994",
  "statTimeDimension": 1
}
```

这个按钮采集商品流量明细层面的按日/站点来源数据，对应 `fact_product_traffic_link_daily` 的主要来源。它会按接口返回的 `total` 自动翻页采完，不受“商品流量列表采集页数”限制。

其中 US 区域 `siteId` 为 `6`，GLOBAL/EU 暂按旧工具口径为 `-1`。这一部分先保存接口原始返回，确认字段后再映射到：

- `fact_product_traffic_daily`
- `fact_product_traffic_link_daily`

注意：`goodsId` 只是 Temu 后端接口的隐藏查询参数。业务主键和后续数据库建模仍按 `SPU ID` 处理。插件写入 raw 时会同时记录 `source_spu_id` 和 `source_goods_id`。

如果返回 `403 / 40001`，先分别打开三个商品流量页面确认都能正常进入。

## 6. 采集店铺流量三地域原始数据

店铺流量页面：

```text
https://agentseller.temu.com/main/mall-flux-analysis-full
https://agentseller-us.temu.com/main/mall-flux-analysis-full
https://agentseller-eu.temu.com/main/mall-flux-analysis-full
```

当前店铺流量接口还没有从旧工具中确认固定路径，因此 MVP 采用“先捕获页面真实请求，再复用请求采集”的方式：

1. 重新加载插件。
2. 分别打开 `GLOBAL / US / EU` 三个店铺流量页面。
3. 在每个页面刷新，或点击页面自己的查询/筛选按钮，让页面真实发起一次接口请求。
4. 回到插件，点击“店铺流量：查看已捕获接口”。
5. 在插件上方选择开始日期和结束日期。
6. 三个区域都有捕获后，点击“店铺流量：按日采集原始数据（自动翻页）”。

店铺流量采集规则：

- 使用插件上方的开始日期和结束日期覆盖捕获请求中的日期条件。
- 强制按日粒度采集。
- 单次最长 60 天；超过 60 天请拆分区间。
- 自动按接口 `total` 翻页采完。

采集结果保存到：

```text
raw/YYYY-MM-DD/store-traffic.jsonl
```

后续完整店铺流量 = `GLOBAL + US + EU`，比例类指标后面再统一重算。店铺流量后续入库目标是：

- `fact_store_traffic_daily`
- `view_store_traffic_total_daily`

## 7. 当前边界

- 不处理筛选条件。
- 不做“已加入站点”等业务筛选。
- 不直接写数据库。
- 当前覆盖已验证的销售管理、活动数据、商品流量接口。
- 店铺流量页面已确认需要 `GLOBAL / US / EU` 三地域采集；当前通过页面请求捕获确认真实接口。
- 销售管理页面虽然显示“全球”，但这里记录为 `GLOBAL_NO_REGION`，表示“不分区域的全球口径”，区别于后续真正的 `GLOBAL / US / EU` 区域数据。
- 当前校验摘要只判断采集完整性和 raw/normalized 行数关系，不替代后续正式入库后的业务口径校验。
