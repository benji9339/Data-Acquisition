import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, appendFile, writeFile, readFile, readdir, copyFile, stat } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(__dirname, "data");
const PORT = Number(process.env.TEMU_COLLECTOR_PORT || 8787);

const AD_PROMOTION_STORE_REPORT_COLUMNS = [
  { key: "data_date", label: "\u65e5\u671f" },
  { key: "ad_spend", label: "\u603b\u82b1\u8d39" },
  { key: "net_ad_spend", label: "\u51c0\u603b\u82b1\u8d39" },
  { key: "total_order_pay_amt", label: "\u7533\u62a5\u7684\u9500\u552e\u989d\uff08\u5168\u7ad9\uff09" },
  { key: "total_roas", label: "\u6295\u8d44\u56de\u62a5\u7387(ROAS)\uff08\u5168\u7ad9\uff09" },
  { key: "total_acos", label: "\u8d39\u6bd4\uff08\u5168\u7ad9\uff09" },
  { key: "total_transaction_cost", label: "\u6bcf\u7b14\u6210\u4ea4\u82b1\u8d39\uff08\u5168\u7ad9\uff09" },
  { key: "total_order_pay_cnt", label: "\u5b50\u8ba2\u5355\u91cf\uff08\u5168\u7ad9\uff09" },
  { key: "total_goods_num", label: "\u4ef6\u6570\uff08\u5168\u7ad9\uff09" },
  { key: "total_impr_cnt", label: "\u66dd\u5149\u91cf\uff08\u5168\u7ad9\uff09" },
  { key: "total_clk_cnt", label: "\u70b9\u51fb\u91cf\uff08\u5168\u7ad9\uff09" },
  { key: "total_ctr", label: "\u70b9\u51fb\u7387(CTR)\uff08\u5168\u7ad9\uff09" },
  { key: "total_cvr", label: "\u8f6c\u5316\u7387(CVR)\uff08\u5168\u7ad9\uff09" },
  { key: "total_cart_cnt", label: "\u52a0\u5165\u8d2d\u7269\u8f66\u6570\uff08\u5168\u7ad9\uff09" },
  { key: "net_order_pay_amt", label: "\u51c0\u7533\u62a5\u7684\u9500\u552e\u989d\uff08\u5168\u7ad9\uff09" },
  { key: "net_roas", label: "\u51c0\u6295\u8d44\u56de\u62a5\u7387(ROAS)\uff08\u5168\u7ad9\uff09" },
  { key: "net_acos", label: "\u51c0\u8d39\u6bd4\uff08\u5168\u7ad9\uff09" },
  { key: "net_transaction_cost", label: "\u51c0\u6bcf\u7b14\u6210\u4ea4\u82b1\u8d39\uff08\u5168\u7ad9\uff09" },
  { key: "net_order_pay_cnt", label: "\u51c0\u5b50\u8ba2\u5355\u91cf\uff08\u5168\u7ad9\uff09" },
  { key: "net_goods_num", label: "\u51c0\u4ef6\u6570\uff08\u5168\u7ad9\uff09" }
];

function jsonResponse(res, status, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "content-type"
  });
  res.end(body);
}

function todayKey(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function stableHash(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function uniqueValues(values) {
  return [...new Set(values.filter((value) => value !== undefined && value !== null && value !== ""))];
}

function responseRows(responseBody) {
  const result = responseBody?.result ?? responseBody?.data ?? responseBody;
  if (!result || typeof result !== "object") return [];

  if (Array.isArray(responseBody?.rows)) return responseBody.rows;
  const candidates = [
    result.subOrderList,
    result.reports_item_list,
    result.ads_detail,
    result.list,
    result.rows,
    result.records,
    result.items,
    result.dataList,
    result.data_list,
    result.productList,
    result.product_list,
    result.goodsList,
    result.goods_list,
    result.skcList,
    result.skc_list,
    result.pageItems,
    result.page_items,
    result.data?.list,
    result.data?.rows,
    result.data?.records,
    responseBody?.list,
    responseBody?.records
  ];
  return candidates.find((candidate) => Array.isArray(candidate)) ?? [];
}

function responseTotalCount(responseBody, requestBody) {
  const result = responseBody?.result ?? responseBody?.data ?? {};
  return numberOrNull(
    responseBody?.page_total_count ??
    requestBody?.page_total_count ??
    result.total ??
    result.totalCount ??
    result.total_count ??
    result.totalCnt ??
    result.total_cnt ??
    result.totalItems ??
    result.total_items ??
    result.totalItemNum ??
    result.total_item_num ??
    result.totalNum ??
    result.total_num ??
    result.totalRows ??
    result.total_rows ??
    result.count
  );
}

function extensionFromExportPayload(payload) {
  const filename = String(payload.filename || "");
  const filenameMatch = /\.([a-z0-9]+)$/i.exec(filename);
  if (filenameMatch) return filenameMatch[1].toLowerCase();
  const contentType = String(payload.content_type || payload.contentType || "").toLowerCase();
  if (contentType.includes("spreadsheet") || contentType.includes("excel")) return "xlsx";
  if (contentType.includes("csv")) return "csv";
  if (contentType.includes("json")) return "json";
  if (contentType.includes("zip")) return "zip";
  return "bin";
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch (error) {
    const err = new Error("Invalid JSON body");
    err.statusCode = 400;
    err.details = error.message;
    throw err;
  }
}

async function appendJsonl(relativePath, record) {
  const target = join(DATA_DIR, relativePath);
  await mkdir(dirname(target), { recursive: true });
  await appendFile(target, `${JSON.stringify(record)}\n`, "utf8");
  return target;
}

async function readJsonl(relativePath) {
  const target = join(DATA_DIR, relativePath);
  let text = "";
  try {
    text = await readFile(target, "utf8");
  } catch {
    return [];
  }

  return text
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function validationGroupKey(record) {
  return [
    record.region_code ?? "",
    record.stat_date ?? "",
    record.report_scope ?? "",
    record.report_subtype ?? "",
    record.source_spu_id ?? "",
    record.source_goods_id ?? "",
    record.requested_granularity ?? ""
  ].join("|");
}

function buildValidationGroups(rawRecords, normalizedRecords) {
  const normalizedByRawId = new Map();
  for (const record of normalizedRecords) {
    const rawId = record.source_raw_id;
    if (!rawId) continue;
    normalizedByRawId.set(rawId, (normalizedByRawId.get(rawId) ?? 0) + Number(record.row_count ?? record.rows?.length ?? 0));
  }

  const groups = new Map();
  for (const record of rawRecords) {
    const key = validationGroupKey(record);
    const group = groups.get(key) ?? {
      region_code: record.region_code ?? null,
      stat_date: record.stat_date ?? null,
      report_scope: record.report_scope ?? null,
      report_subtype: record.report_subtype ?? null,
      source_spu_id: record.source_spu_id ?? null,
      source_goods_id: record.source_goods_id ?? null,
      requested_granularity: record.requested_granularity ?? null,
      raw_records: 0,
      raw_rows: 0,
      normalized_rows: 0,
      expected_total_count: null,
      page_numbers: [],
      page_row_counts: [],
      is_complete: true,
      issues: []
    };

    const rawRows = responseRows(record.response_body);
    const rawRowCount = rawRows.length;
    const normalizedRowCount = normalizedByRawId.get(record.id) ?? 0;
    const totalCount = responseTotalCount(record.response_body, record.request_body);
    const responseComplete = record.response_body?.is_complete;
    const incompleteReason = record.response_body?.incomplete_reason;

    group.raw_records += 1;
    group.raw_rows += rawRowCount;
    group.normalized_rows += normalizedRowCount;
    if (totalCount !== null) {
      group.expected_total_count = Math.max(group.expected_total_count ?? 0, totalCount);
    }
    if (record.page_no !== null && record.page_no !== undefined) group.page_numbers.push(record.page_no);
    if (Array.isArray(record.response_body?.page_row_counts)) {
      group.page_row_counts.push(...record.response_body.page_row_counts);
    } else if (rawRowCount > 0) {
      group.page_row_counts.push(rawRowCount);
    }

    if (responseComplete === false) {
      group.is_complete = false;
      group.issues.push(incompleteReason || "source marked capture incomplete");
    }
    if (rawRowCount > 0 && normalizedRowCount === 0) {
      group.is_complete = false;
      group.issues.push("raw rows were captured but no normalized rows were written");
    }

    groups.set(key, group);
  }

  return [...groups.values()].map((group) => {
    const expected = group.expected_total_count;
    if (expected !== null && group.raw_rows < expected) {
      group.is_complete = false;
      group.issues.push(`raw row count ${group.raw_rows} is below expected total ${expected}`);
    }
    return {
      ...group,
      page_numbers: uniqueValues(group.page_numbers).sort((a, b) => Number(a) - Number(b)),
      page_row_counts: group.page_row_counts,
      issues: uniqueValues(group.issues)
    };
  });
}

async function writeValidationSummary(day, sourceModule, batchId) {
  const rawRecords = (await readJsonl(`raw/${day}/${sourceModule}.jsonl`))
    .filter((record) => !batchId || record.batch_id === batchId);
  const normalizedRecords = (await readJsonl(`normalized/${day}/${sourceModule}.jsonl`))
    .filter((record) => !batchId || record.batch_id === batchId);
  const groups = buildValidationGroups(rawRecords, normalizedRecords);
  const issues = groups.flatMap((group) =>
    group.issues.map((issue) => ({
      region_code: group.region_code,
      stat_date: group.stat_date,
      report_scope: group.report_scope,
      report_subtype: group.report_subtype,
      issue
    }))
  );
  if (rawRecords.length === 0) {
    issues.push({ issue: "no raw records found for validation scope" });
  }

  const summary = {
    generated_at: new Date().toISOString(),
    day,
    source_module: sourceModule,
    batch_id: batchId ?? null,
    raw_records: rawRecords.length,
    normalized_records: normalizedRecords.length,
    raw_rows: groups.reduce((sum, group) => sum + group.raw_rows, 0),
    normalized_rows: normalizedRecords.reduce((sum, record) => sum + Number(record.row_count ?? record.rows?.length ?? 0), 0),
    regions: uniqueValues(rawRecords.map((record) => record.region_code)),
    stat_dates: uniqueValues(rawRecords.map((record) => record.stat_date)),
    report_scopes: uniqueValues(rawRecords.map((record) => record.report_scope)),
    report_subtypes: uniqueValues(rawRecords.map((record) => record.report_subtype)),
    is_complete: issues.length === 0,
    issues,
    groups
  };

  const safeBatchId = String(batchId || "latest").replace(/[^\w.-]+/g, "_");
  const relativePath = `validation/${day}/${sourceModule}-${safeBatchId}.json`;
  const validationPath = join(DATA_DIR, relativePath);
  await mkdir(dirname(validationPath), { recursive: true });
  await writeFile(validationPath, JSON.stringify(summary, null, 2), "utf8");
  await writeFile(join(DATA_DIR, "latest-validation.json"), JSON.stringify({
    ...summary,
    validation_path: validationPath
  }, null, 2), "utf8");
  return {
    summary,
    validationPath
  };
}

async function lookupSalesManagementGoodsIds(spuIds) {
  const requested = [...new Set((Array.isArray(spuIds) ? spuIds : [])
    .map((value) => String(value ?? "").trim())
    .filter(Boolean))];
  const requestedSet = new Set(requested);
  const mappings = new Map();
  const rawDir = join(DATA_DIR, "raw");

  let dayEntries = [];
  try {
    dayEntries = await readdir(rawDir, { withFileTypes: true });
  } catch {
    return {
      requested,
      mappings: [],
      missing: requested
    };
  }

  const days = dayEntries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .reverse();

  for (const day of days) {
    if (mappings.size === requestedSet.size) break;
    const filePath = join(rawDir, day, "sales-management.jsonl");
    let text = "";
    try {
      text = await readFile(filePath, "utf8");
    } catch {
      continue;
    }

    const lines = text.split(/\r?\n/).filter(Boolean);
    for (let lineNo = lines.length - 1; lineNo >= 0; lineNo -= 1) {
      if (mappings.size === requestedSet.size) break;
      let record = null;
      try {
        record = JSON.parse(lines[lineNo]);
      } catch {
        continue;
      }

      const result = record?.response_body?.result ?? {};
      const rows = Array.isArray(result.subOrderList)
        ? result.subOrderList
        : Array.isArray(result.list)
          ? result.list
          : [];

      for (const row of rows) {
        const spuId = String(row.productId ?? row.spuId ?? row.spu ?? "").trim();
        const goodsId = String(row.goodsId ?? "").trim();
        if (!spuId || !goodsId || !requestedSet.has(spuId) || mappings.has(spuId)) {
          continue;
        }

        mappings.set(spuId, {
          spu_id: spuId,
          goods_id: goodsId,
          product_skc_id: row.productSkcId ?? row.skcId ?? null,
          product_name: row.productName ?? null,
          source_day: day,
          source_line: lineNo + 1
        });
      }
    }
  }

  const mappingRows = requested
    .filter((spuId) => mappings.has(spuId))
    .map((spuId) => mappings.get(spuId));

  return {
    requested,
    mappings: mappingRows,
    missing: requested.filter((spuId) => !mappings.has(spuId))
  };
}

function scoreReportRows(rows) {
  const reportKeyPattern = /(date|time|spend|cost|fee|sales|roas|order|unit|impression|view|click|ctr|cvr|cart|goods|product|spu|campaign|ad)/i;
  return rows.slice(0, 5).reduce((score, row) => {
    const keys = Object.keys(row);
    const keyScore = keys.filter((key) => reportKeyPattern.test(key)).length;
    const sizeScore = keys.length >= 4 ? 1 : 0;
    return score + keyScore + sizeScore;
  }, 0);
}

function findNestedObjectRows(value, depth = 0, seen = new Set()) {
  let bestRows = [];
  let bestScore = 0;

  function visit(node, currentDepth) {
    if (!node || currentDepth > 8) return;
    if (typeof node !== "object") return;
    if (seen.has(node)) return;
    seen.add(node);

    if (Array.isArray(node)) {
      const objectRows = node.filter((item) => item && typeof item === "object" && !Array.isArray(item));
      if (objectRows.length > 0) {
        const score = scoreReportRows(objectRows);
        if (score > bestScore || (score === bestScore && objectRows.length > bestRows.length)) {
          bestRows = objectRows;
          bestScore = score;
        }
      }
      node.forEach((item) => visit(item, currentDepth + 1));
      return;
    }

    Object.values(node).forEach((nestedValue) => visit(nestedValue, currentDepth + 1));
  }

  visit(value, depth);
  return bestRows;
}

function dateFromTimestamp(value) {
  const timestamp = Number(value);
  if (!Number.isFinite(timestamp)) return null;
  return new Date(timestamp + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function metricVal(row, key) {
  const metric = row?.[key];
  if (!metric || typeof metric !== "object") return {
    value: metric ?? null,
    display: metric ?? null,
    change_rate: null
  };
  return {
    value: metric.val ?? null,
    display: metric.trans_val ?? null,
    change_rate: metric.incr_rate ?? null
  };
}

function adPromotionFrontendTableValues(row) {
  return AD_PROMOTION_STORE_REPORT_COLUMNS.map((column, index) => ({
    column_index: index + 1,
    key: column.key,
    label: column.label,
    value: row[column.key] ?? null
  }));
}

function normalizeRows(sourceModule, responseBody, context = {}) {
  const result = responseBody?.result ?? responseBody?.data ?? responseBody;
  if (!result || typeof result !== "object") return [];

  if (sourceModule === "ad-promotion") {
    if (responseBody?.capture_mode === "page_dom_table") {
      const rows = Array.isArray(responseBody.rows) ? responseBody.rows : [];
      return rows.map((row, index) => ({
        row_index: index + 1,
        goods_id: responseBody.goods_id ?? null,
        page_path: responseBody.page_path ?? null,
        page_total_count: responseBody.page_total_count ?? null,
        visible_row_count: responseBody.visible_row_count ?? rows.length,
        captured_page_count: responseBody.captured_page_count ?? null,
        page_row_counts: responseBody.page_row_counts ?? null,
        is_complete: responseBody.is_complete ?? null,
        incomplete_reason: responseBody.incomplete_reason ?? null,
        headers: responseBody.headers ?? [],
        values: row.values ?? {},
        cells: row.cells ?? [],
        raw: row
      }));
    }

    if (Array.isArray(result.reports_item_list) && result.reports_item_list.length > 0) {
      return result.reports_item_list.map((row, index) => {
        const normalizedRow = {
          row_index: index + 1,
          data_date: dateFromTimestamp(row.ts),
          ts: row.ts ?? null,
          end_ts: row.end_ts ?? null,
          goods_id: row.goods_id ?? row.goodsId ?? context.source_goods_id ?? null,
          spu_id: row.spu_id ?? row.spuId ?? context.source_spu_id ?? null,
          promotion_scope: context.report_scope ?? (row.goods_id || row.goodsId ? "GOODS_REPORT" : "STORE_REPORT"),
          promotion_subtype: context.report_subtype ?? null,
          ad_spend: metricVal(row, "ad_spend"),
          net_ad_spend: metricVal(row, "net_ad_spend"),
          net_order_pay_amt: metricVal(row, "net_order_pay_amt"),
          net_roas: metricVal(row, "net_roas"),
          net_acos: metricVal(row, "net_acos"),
          net_transaction_cost: metricVal(row, "net_transaction_cost"),
          net_order_pay_cnt: metricVal(row, "net_order_pay_cnt"),
          net_goods_num: metricVal(row, "net_goods_num"),
          total_impr_cnt: metricVal(row, "total_impr_cnt"),
          total_clk_cnt: metricVal(row, "total_clk_cnt"),
          total_ctr: metricVal(row, "total_ctr"),
          total_cvr: metricVal(row, "total_cvr"),
          total_cart_cnt: metricVal(row, "total_cart_cnt"),
          total_order_pay_amt: metricVal(row, "total_order_pay_amt"),
          total_order_pay_cnt: metricVal(row, "total_order_pay_cnt"),
          total_roas: metricVal(row, "total_roas"),
          total_acos: metricVal(row, "total_acos"),
          total_transaction_cost: metricVal(row, "total_transaction_cost"),
          total_goods_num: metricVal(row, "total_goods_num"),
          raw: row
        };
        return {
          ...normalizedRow,
          frontend_table_values: adPromotionFrontendTableValues(normalizedRow)
        };
      });
    }

    if ((context.api_url ?? "").includes("/api/v1/coconut/ad/ads_report")) {
      const rows = Array.isArray(result.ads_detail) ? result.ads_detail : [];
      return rows.map((row, index) => ({
        row_index: index + 1,
        goods_id: row.goods_id ?? row.goodsId ?? row.productId ?? row.product_id ?? null,
        spu_id: row.spu_id ?? row.spuId ?? row.productSpuId ?? row.product_spu_id ?? null,
        ad_id: row.ad_id ?? row.adId ?? null,
        ad_name: row.ad_name ?? row.adName ?? row.goods_title ?? null,
        goods_name: row.goods_title ?? row.goodsName ?? row.goods_name ?? null,
        promotion_scope: context.report_scope ?? "GOODS_REPORT",
        promotion_subtype: context.report_subtype ?? null,
        raw: row
      }));
    }

    const candidates = [
      result.ad_list,
      result.adList,
      result.ads_list,
      result.adsList,
      result.goods_list,
      result.goodsList,
      result.goods_report_list,
      result.goodsReportList,
      result.report_list,
      result.reportList,
      result.data_list,
      result.dataList,
      result.list,
      result.rows,
      result.records,
      result.items,
      result.tableData,
      result.detailList,
      result.data,
      responseBody.ad_list,
      responseBody.adList,
      responseBody.ads_list,
      responseBody.adsList,
      responseBody.goods_list,
      responseBody.goodsList,
      responseBody.goods_report_list,
      responseBody.goodsReportList,
      responseBody.report_list,
      responseBody.reportList,
      responseBody.data_list,
      responseBody.dataList,
      responseBody.list,
      responseBody.rows,
      responseBody.records,
      responseBody.items,
      responseBody.tableData,
      responseBody.detailList
    ];
    const rows = candidates.find((candidate) => Array.isArray(candidate) && candidate.length > 0) ??
      findNestedObjectRows(result);
    if (rows.length === 0) {
      return [{
        row_index: 1,
        goods_id: result.goodsId ?? result.goods_id ?? responseBody.goodsId ?? responseBody.goods_id ?? context.source_goods_id ?? null,
        spu_id: result.spuId ?? result.spu_id ?? responseBody.spuId ?? responseBody.spu_id ?? context.source_spu_id ?? null,
        promotion_scope: context.report_scope ?? "REPORT_RESPONSE",
        raw: result
      }];
    }
    return rows.map((row, index) => ({
      row_index: index + 1,
      goods_id: row.goodsId ?? row.goods_id ?? row.productId ?? row.product_id ?? row.goodsInfo?.goodsId ?? row.goods_info?.goods_id ?? context.source_goods_id ?? null,
      spu_id: row.spuId ?? row.spu_id ?? row.productSpuId ?? row.product_spu_id ?? row.productId ?? row.product_id ?? row.goodsInfo?.productSpuId ?? row.goods_info?.product_spu_id ?? context.source_spu_id ?? null,
      ad_id: row.adId ?? row.ad_id ?? row.adgroupId ?? row.adgroup_id ?? row.adGroupId ?? null,
      ad_name: row.adName ?? row.ad_name ?? row.name ?? null,
      goods_name: row.goodsName ?? row.goods_name ?? row.productName ?? row.product_name ?? row.goodsInfo?.goodsName ?? row.goods_info?.goods_name ?? null,
      promotion_scope: row.promotionScope ?? row.promotion_scope ?? row.scope ?? context.report_scope ?? "DEFAULT",
      raw: row
    }));
  }

  if (sourceModule === "activity-data") {
    const rows = Array.isArray(result.list) ? result.list : [];
    return rows.map((row) => ({
      spu_id: row.spuId ?? row.productId ?? row.goodsId ?? null,
      total_visitors_num: row.totalVisitorsNum ?? null,
      click_visitors_num: row.clickVisitorsNum ?? null,
      activity_sales: row.activitySales ?? null,
      raw: row
    }));
  }

  if (sourceModule === "store-traffic" && responseBody?.capture_mode === "page_dom_table") {
    const rows = Array.isArray(responseBody.rows) ? responseBody.rows : [];
    return rows.map((row, index) => ({
      row_index: index + 1,
      goods_id: responseBody.goods_id ?? null,
      page_path: responseBody.page_path ?? null,
      page_total_count: responseBody.page_total_count ?? null,
      visible_row_count: responseBody.visible_row_count ?? rows.length,
      captured_page_count: responseBody.captured_page_count ?? null,
      page_row_counts: responseBody.page_row_counts ?? null,
      is_complete: responseBody.is_complete ?? null,
      incomplete_reason: responseBody.incomplete_reason ?? null,
      headers: responseBody.headers ?? [],
      values: row.values ?? {},
      cells: row.cells ?? [],
      raw: row
    }));
  }

  if (sourceModule === "product-listing" || sourceModule === "new-lifecycle") {
    if (responseBody?.capture_mode === "page_dom_table") {
      const rows = Array.isArray(responseBody.rows) ? responseBody.rows : [];
      return rows.map((row, index) => ({
        row_index: index + 1,
        page_no: context.page_no ?? null,
        page_path: responseBody.page_url ?? null,
        page_total_count: responseBody.page_total_count ?? null,
        visible_row_count: responseBody.visible_row_count ?? rows.length,
        captured_page_count: responseBody.captured_page_count ?? null,
        page_row_counts: responseBody.page_row_counts ?? null,
        is_complete: responseBody.is_complete ?? null,
        incomplete_reason: responseBody.incomplete_reason ?? null,
        headers: responseBody.headers ?? [],
        values: row.values ?? {},
        cells: row.cells ?? [],
        raw: row
      }));
    }

    const candidates = [
      result.list,
      result.rows,
      result.records,
      result.items,
      result.dataList,
      result.data_list,
      result.productList,
      result.product_list,
      result.goodsList,
      result.goods_list,
      result.skcList,
      result.skc_list,
      result.pageItems,
      result.page_items,
      result.data?.list,
      result.data?.rows,
      result.data?.records,
      responseBody.list,
      responseBody.rows,
      responseBody.records
    ];
    const rows = candidates.find((candidate) => Array.isArray(candidate) && candidate.length > 0) ??
      findNestedObjectRows(result);

    return rows.map((row, index) => {
      const productInfo = row.productInfo ?? row.product_info ?? row.goodsInfo ?? row.goods_info ?? {};
      const skcInfo = row.skcInfo ?? row.skc_info ?? {};
      return {
        row_index: index + 1,
        page_no: context.page_no ?? null,
        product_id: row.productId ?? row.product_id ?? row.spuId ?? row.spu_id ?? productInfo.productId ?? productInfo.product_id ?? null,
        spu_id: row.spuId ?? row.spu_id ?? row.productSpuId ?? row.product_spu_id ?? productInfo.spuId ?? productInfo.spu_id ?? null,
        goods_id: row.goodsId ?? row.goods_id ?? productInfo.goodsId ?? productInfo.goods_id ?? null,
        product_skc_id: row.productSkcId ?? row.product_skc_id ?? row.skcId ?? row.skc_id ?? skcInfo.productSkcId ?? skcInfo.product_skc_id ?? null,
        product_name: row.productName ?? row.product_name ?? row.goodsName ?? row.goods_name ?? productInfo.productName ?? productInfo.product_name ?? productInfo.goodsName ?? productInfo.goods_name ?? null,
        product_image: row.productImage ?? row.product_image ?? row.goodsImageUrl ?? row.goods_image_url ?? row.imageUrl ?? row.image_url ?? productInfo.imageUrl ?? productInfo.image_url ?? null,
        category_id: row.catId ?? row.cat_id ?? row.categoryId ?? row.category_id ?? null,
        category_name: row.categoryName ?? row.category_name ?? row.category ?? null,
        product_status: row.productStatus ?? row.product_status ?? row.status ?? row.goodsStatus ?? row.goods_status ?? null,
        sale_status: row.saleStatus ?? row.sale_status ?? row.onSaleStatus ?? row.on_sale_status ?? null,
        supplier_price: row.supplierPrice ?? row.supplier_price ?? row.price ?? row.productPrice ?? row.product_price ?? null,
        currency_type: row.currencyType ?? row.currency_type ?? row.currency ?? null,
        created_at: row.createdAt ?? row.created_at ?? row.createTime ?? row.create_time ?? null,
        updated_at: row.updatedAt ?? row.updated_at ?? row.updateTime ?? row.update_time ?? null,
        raw: row
      };
    });
  }

  if (sourceModule === "sales-management") {
    const rows = Array.isArray(result.subOrderList)
      ? result.subOrderList
      : Array.isArray(result.list)
        ? result.list
        : [];
    return rows.flatMap((row) => {
      const skuRows = Array.isArray(row.skuQuantityDetailList)
        ? row.skuQuantityDetailList
        : [];

      const base = {
        product_id: row.productId ?? row.spuId ?? null,
        goods_id: row.goodsId ?? null,
        product_skc_id: row.productSkcId ?? row.skcId ?? null,
        supplier_id: row.supplierId ?? null,
        supplier_name: row.supplierName ?? null,
        product_name: row.productName ?? null,
        category: row.category ?? null,
        product_skc_picture: row.productSkcPicture ?? null,
        skc_ext_code: row.skcExtCode ?? null,
        cat_id: row.catId ?? null,
        is_lack: row.isLack ?? null,
        is_enough_stock: row.isEnoughStock ?? null,
        is_ad_product: row.isAdProduct ?? null,
        is_advice_stock: row.isAdviceStock ?? null,
        stock_status: row.stockStatus ?? null,
        supply_status: row.supplyStatus ?? null,
        purchase_stock_type: row.purchaseStockType ?? null,
        inventory_region: row.inventoryRegion ?? null
      };

      if (skuRows.length === 0) {
        return [{
          ...base,
          product_sku_id: null,
          row_level: "skc_without_sku",
          raw: row
        }];
      }

      return skuRows.map((sku) => {
        const inventory = sku.inventoryNumInfo ?? {};
        return {
          ...base,
          row_level: "sku",
          product_sku_id: sku.productSkuId ?? sku.skuId ?? null,
          goods_sku_id: sku.goodsSkuId ?? null,
          class_name: sku.className ?? null,
          sku_ext_code: sku.skuExtCode ?? null,
          warehouse_group_id: sku.warehouseGroupId ?? null,
          warehouse_group_name: sku.warehouseGroupName ?? null,
          can_purchase: sku.canPurchase ?? null,
          currency_type: sku.currencyType ?? null,
          supplier_price_raw: sku.supplierPrice ?? null,
          lack_quantity: sku.lackQuantity ?? null,
          advice_quantity: sku.adviceQuantity ?? null,
          today_sale_volume: sku.todaySaleVolume ?? null,
          last_seven_days_sale_volume: sku.lastSevenDaysSaleVolume ?? null,
          last_thirty_days_sale_volume: sku.lastThirtyDaysSaleVolume ?? null,
          total_sale_volume: sku.totalSaleVolume ?? null,
          available_sale_days: sku.availableSaleDays ?? null,
          available_sale_days_from_inventory: sku.availableSaleDaysFromInventory ?? null,
          warehouse_available_sale_days: sku.warehouseAvailableSaleDays ?? null,
          predict_today_sale_volume: sku.predictTodaySaleVolume ?? null,
          predict_last_seven_days_sale_volume: sku.predictLastSevenDaysSaleVolume ?? null,
          predict_last_fifty_days_sale_volume: sku.predictLastFiftyDaysSaleVolume ?? null,
          predict_sale_advice_quantity: sku.predictSaleAdviceQuantity ?? null,
          predict_sale_available_days: sku.predictSaleAvailableDays ?? null,
          suggest_purchase_num_up: sku.suggestPurchaseNumUp ?? null,
          suggest_purchase_num_down: sku.suggestPurchaseNumDown ?? null,
          purchase_config: sku.purchaseConfig ?? null,
          safe_inventory_days: sku.safeInventoryDays ?? null,
          stock_days: sku.stockDays ?? null,
          purchase_limit_days: sku.purchaseLimitDays ?? null,
          in_cart_number_7d: sku.inCartNumber7d ?? null,
          is_adjusted: sku.isAdjusted ?? null,
          is_verify_price: sku.isVerifyPrice ?? null,
          price_review_status: sku.priceReviewStatus ?? null,
          warehouse_inventory_num: inventory.warehouseInventoryNum ?? null,
          wait_qc_num: inventory.waitQcNum ?? null,
          wait_on_shelf_num: inventory.waitOnShelfNum ?? null,
          wait_in_stock: inventory.waitInStock ?? null,
          wait_receive_num: inventory.waitReceiveNum ?? null,
          wait_delivery_inventory_num: inventory.waitDeliveryInventoryNum ?? null,
          wait_approve_inventory_num: inventory.waitApproveInventoryNum ?? null,
          sales_inventory_num: inventory.salesInventoryNum ?? sku.salesInventoryNum ?? null,
          unavailable_warehouse_inventory_num: inventory.unavailableWarehouseInventoryNum ?? null,
          expected_occupied_inventory_num: inventory.expectedOccupiedInventoryNum ?? null,
          normal_lock_number: inventory.normalLockNumber ?? null,
          raw_sku: sku
        };
      });
    });
  }

  return [];
}

async function handleIngest(req, res, sourceModule) {
  const payload = await readJson(req);
  const collectedAt = new Date().toISOString();
  const responseBody = payload.response_body ?? payload.responseBody ?? payload.response ?? null;
  const record = {
    id: randomUUID(),
    batch_id: payload.batch_id ?? payload.batchId ?? null,
    source_module: sourceModule,
    api_url: payload.api_url ?? payload.url ?? null,
    region_code: payload.region_code ?? payload.region ?? null,
    mall_id: payload.mall_id ?? payload.mallId ?? null,
    stat_date: payload.stat_date ?? payload.statDate ?? null,
    report_scope: payload.report_scope ?? payload.reportScope ?? null,
    report_subtype: payload.report_subtype ?? payload.reportSubtype ?? null,
    source_spu_id: payload.source_spu_id ?? payload.sourceSpuId ?? null,
    source_spu_ids: payload.source_spu_ids ?? payload.sourceSpuIds ?? null,
    source_goods_id: payload.source_goods_id ?? payload.sourceGoodsId ?? null,
    source_goods_ids: payload.source_goods_ids ?? payload.sourceGoodsIds ?? null,
    source_product_skc_id: payload.source_product_skc_id ?? payload.sourceProductSkcId ?? null,
    requested_start_date: payload.requested_start_date ?? payload.requestedStartDate ?? null,
    requested_end_date: payload.requested_end_date ?? payload.requestedEndDate ?? null,
    requested_granularity: payload.requested_granularity ?? payload.requestedGranularity ?? null,
    page_no: payload.page_no ?? payload.pageNo ?? null,
    page_size: payload.page_size ?? payload.pageSize ?? null,
    page_fields_applied: payload.page_fields_applied ?? payload.pageFieldsApplied ?? null,
    date_fields_applied: payload.date_fields_applied ?? payload.dateFieldsApplied ?? null,
    request_mode: payload.request_mode ?? payload.requestMode ?? null,
    date_override_supported: payload.date_override_supported ?? payload.dateOverrideSupported ?? null,
    auto_paging_supported: payload.auto_paging_supported ?? payload.autoPagingSupported ?? null,
    captured_request_at: payload.captured_request_at ?? payload.capturedRequestAt ?? null,
    captured_page_url: payload.captured_page_url ?? payload.capturedPageUrl ?? null,
    request_body: payload.request_body ?? payload.requestBody ?? null,
    response_body: responseBody,
    collected_at: collectedAt,
    checksum: stableHash(payload)
  };

  const day = todayKey();
  const rawPath = await appendJsonl(`raw/${day}/${sourceModule}.jsonl`, record);
  const normalizedRows = normalizeRows(sourceModule, responseBody, record);
  let normalizedPath = null;

  if (normalizedRows.length > 0) {
    normalizedPath = await appendJsonl(
      `normalized/${day}/${sourceModule}.jsonl`,
      {
        id: randomUUID(),
        batch_id: record.batch_id,
        source_raw_id: record.id,
        source_module: sourceModule,
        region_code: record.region_code,
        mall_id: record.mall_id,
        stat_date: record.stat_date,
        report_scope: record.report_scope,
        report_subtype: record.report_subtype,
        page_no: record.page_no,
        page_size: record.page_size,
        source_spu_id: record.source_spu_id,
        source_goods_id: record.source_goods_id,
        source_product_skc_id: record.source_product_skc_id,
        ...(sourceModule === "ad-promotion" ? { frontend_table_columns: AD_PROMOTION_STORE_REPORT_COLUMNS } : {}),
        row_count: normalizedRows.length,
        rows: normalizedRows,
        collected_at: collectedAt
      }
    );
  }

  const validation = await writeValidationSummary(day, sourceModule, record.batch_id);

  await writeFile(
    join(DATA_DIR, "latest-status.json"),
    JSON.stringify(
      {
        last_ingest_at: collectedAt,
        source_module: sourceModule,
        region_code: record.region_code,
        report_subtype: record.report_subtype,
        raw_path: rawPath,
        normalized_path: normalizedPath,
        validation_path: validation.validationPath,
        page_no: record.page_no,
        normalized_row_count: normalizedRows.length,
        validation_summary: {
          is_complete: validation.summary.is_complete,
          raw_records: validation.summary.raw_records,
          raw_rows: validation.summary.raw_rows,
          normalized_rows: validation.summary.normalized_rows,
          issue_count: validation.summary.issues.length
        }
      },
      null,
      2
    ),
    "utf8"
  );

  jsonResponse(res, 200, {
    ok: true,
    source_module: sourceModule,
    raw_path: rawPath,
    normalized_path: normalizedPath,
    validation_path: validation.validationPath,
    normalized_row_count: normalizedRows.length,
    validation_summary: {
      is_complete: validation.summary.is_complete,
      raw_records: validation.summary.raw_records,
      raw_rows: validation.summary.raw_rows,
      normalized_rows: validation.summary.normalized_rows,
      issue_count: validation.summary.issues.length
    }
  });
}

async function handleProductListingExport(req, res) {
  const payload = await readJson(req);
  const contentBase64 = payload.content_base64 ?? payload.contentBase64;
  if (!contentBase64) {
    jsonResponse(res, 400, {
      ok: false,
      error: "Missing content_base64"
    });
    return;
  }

  const collectedAt = new Date().toISOString();
  const id = randomUUID();
  const batchId = payload.batch_id ?? payload.batchId ?? id;
  const ext = extensionFromExportPayload(payload);
  const day = todayKey();
  const exportRelativePath = `exports/${day}/product-listing-${batchId}.${ext}`;
  const exportPath = join(DATA_DIR, exportRelativePath);
  await mkdir(dirname(exportPath), { recursive: true });
  await writeFile(exportPath, Buffer.from(contentBase64, "base64"));

  const record = {
    id,
    batch_id: batchId,
    source_module: "product-listing-export",
    api_url: payload.api_url ?? payload.url ?? null,
    region_code: payload.region_code ?? payload.region ?? null,
    mall_id: payload.mall_id ?? payload.mallId ?? null,
    stat_date: payload.stat_date ?? payload.statDate ?? null,
    request_mode: payload.request_mode ?? payload.requestMode ?? null,
    request_method: payload.request_method ?? payload.requestMethod ?? null,
    captured_request_at: payload.captured_request_at ?? payload.capturedRequestAt ?? null,
    captured_page_url: payload.captured_page_url ?? payload.capturedPageUrl ?? null,
    requested_granularity: payload.requested_granularity ?? payload.requestedGranularity ?? "DOWNLOAD_EXPORT",
    request_body: payload.request_body ?? payload.requestBody ?? null,
    content_type: payload.content_type ?? payload.contentType ?? null,
    content_disposition: payload.content_disposition ?? payload.contentDisposition ?? null,
    filename: payload.filename ?? null,
    export_path: exportPath,
    collected_at: collectedAt,
    checksum: stableHash({
      request_body: payload.request_body ?? payload.requestBody ?? null,
      content_sha256: createHash("sha256").update(Buffer.from(contentBase64, "base64")).digest("hex")
    })
  };

  const rawPath = await appendJsonl(`raw/${day}/product-listing-export.jsonl`, record);
  const validation = await writeValidationSummary(day, "product-listing-export", record.batch_id);
  await writeFile(
    join(DATA_DIR, "latest-status.json"),
    JSON.stringify(
      {
        last_ingest_at: collectedAt,
        source_module: "product-listing-export",
        region_code: record.region_code,
        raw_path: rawPath,
        export_path: exportPath,
        validation_path: validation.validationPath,
        normalized_path: null,
        normalized_row_count: 0,
        validation_summary: {
          is_complete: validation.summary.is_complete,
          raw_records: validation.summary.raw_records,
          raw_rows: validation.summary.raw_rows,
          normalized_rows: validation.summary.normalized_rows,
          issue_count: validation.summary.issues.length
        }
      },
      null,
      2
    ),
    "utf8"
  );

  jsonResponse(res, 200, {
    ok: true,
    source_module: "product-listing-export",
    raw_path: rawPath,
    export_path: exportPath,
    validation_path: validation.validationPath,
    content_type: record.content_type,
    filename: record.filename,
    validation_summary: {
      is_complete: validation.summary.is_complete,
      raw_records: validation.summary.raw_records,
      raw_rows: validation.summary.raw_rows,
      normalized_rows: validation.summary.normalized_rows,
      issue_count: validation.summary.issues.length
    }
  });
}

async function handleProductListingExportFile(req, res) {
  const payload = await readJson(req);
  const filePath = payload.file_path ?? payload.filePath;
  if (!filePath || typeof filePath !== "string") {
    jsonResponse(res, 400, {
      ok: false,
      error: "Missing file_path"
    });
    return;
  }

  const ext = extname(filePath).replace(/^\./, "").toLowerCase();
  if (!["xlsx", "xls", "csv"].includes(ext)) {
    jsonResponse(res, 400, {
      ok: false,
      error: "Unsupported product listing export file type",
      file_path: filePath
    });
    return;
  }

  let sourceStat = null;
  try {
    sourceStat = await stat(filePath);
  } catch (error) {
    jsonResponse(res, 400, {
      ok: false,
      error: "Downloaded file is not readable by local server",
      details: error.message,
      file_path: filePath
    });
    return;
  }

  const collectedAt = new Date().toISOString();
  const id = randomUUID();
  const batchId = payload.batch_id ?? payload.batchId ?? id;
  const day = todayKey();
  const safeName = basename(filePath).replace(/[^\w.\-\u4e00-\u9fff]+/g, "_");
  const exportRelativePath = `exports/${day}/product-listing-${batchId}-${safeName}`;
  const exportPath = join(DATA_DIR, exportRelativePath);
  await mkdir(dirname(exportPath), { recursive: true });
  await copyFile(filePath, exportPath);

  const record = {
    id,
    batch_id: batchId,
    source_module: "product-listing-export-file",
    region_code: payload.region_code ?? payload.region ?? null,
    mall_id: payload.mall_id ?? payload.mallId ?? null,
    stat_date: payload.stat_date ?? payload.statDate ?? null,
    requested_granularity: payload.requested_granularity ?? payload.requestedGranularity ?? "DOWNLOAD_EXPORT_FILE",
    download_id: payload.download_id ?? payload.downloadId ?? null,
    source_file_path: filePath,
    source_file_name: basename(filePath),
    source_file_size: sourceStat.size,
    source_file_mtime: sourceStat.mtime?.toISOString?.() ?? null,
    url: payload.url ?? null,
    final_url: payload.final_url ?? payload.finalUrl ?? null,
    mime: payload.mime ?? null,
    start_time: payload.start_time ?? payload.startTime ?? null,
    end_time: payload.end_time ?? payload.endTime ?? null,
    export_path: exportPath,
    collected_at: collectedAt,
    checksum: stableHash({
      source_file_path: filePath,
      source_file_size: sourceStat.size,
      source_file_mtime: sourceStat.mtimeMs
    })
  };

  const rawPath = await appendJsonl(`raw/${day}/product-listing-export-file.jsonl`, record);
  const validation = await writeValidationSummary(day, "product-listing-export-file", record.batch_id);
  await writeFile(
    join(DATA_DIR, "latest-status.json"),
    JSON.stringify(
      {
        last_ingest_at: collectedAt,
        source_module: "product-listing-export-file",
        region_code: record.region_code,
        raw_path: rawPath,
        export_path: exportPath,
        source_file_path: filePath,
        validation_path: validation.validationPath,
        normalized_path: null,
        normalized_row_count: 0,
        validation_summary: {
          is_complete: validation.summary.is_complete,
          raw_records: validation.summary.raw_records,
          raw_rows: validation.summary.raw_rows,
          normalized_rows: validation.summary.normalized_rows,
          issue_count: validation.summary.issues.length
        }
      },
      null,
      2
    ),
    "utf8"
  );

  jsonResponse(res, 200, {
    ok: true,
    source_module: "product-listing-export-file",
    raw_path: rawPath,
    export_path: exportPath,
    source_file_path: filePath,
    source_file_size: sourceStat.size,
    validation_path: validation.validationPath,
    validation_summary: {
      is_complete: validation.summary.is_complete,
      raw_records: validation.summary.raw_records,
      raw_rows: validation.summary.raw_rows,
      normalized_rows: validation.summary.normalized_rows,
      issue_count: validation.summary.issues.length
    }
  });
}

const server = createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") {
      jsonResponse(res, 204, {});
      return;
    }

    if (req.method === "GET" && req.url === "/health") {
      jsonResponse(res, 200, {
        ok: true,
        service: "temu-data-mvp-local-server",
        port: PORT,
        data_dir: DATA_DIR,
        time: new Date().toISOString()
      });
      return;
    }

    if (req.method === "GET" && req.url === "/validation/latest") {
      let summary = null;
      try {
        summary = JSON.parse(await readFile(join(DATA_DIR, "latest-validation.json"), "utf8"));
      } catch {
        let status = null;
        try {
          status = JSON.parse(await readFile(join(DATA_DIR, "latest-status.json"), "utf8"));
        } catch {
          jsonResponse(res, 404, {
            ok: false,
            error: "No validation summary found yet"
          });
          return;
        }

        const rawPathMatch = String(status.raw_path || "").match(/[\\/]raw[\\/]([^\\/]+)[\\/]([^\\/]+)\.jsonl$/);
        const day = rawPathMatch?.[1] ?? todayKey(new Date(status.last_ingest_at || Date.now()));
        const sourceModule = status.source_module || rawPathMatch?.[2];
        if (!sourceModule) {
          jsonResponse(res, 404, {
            ok: false,
            error: "No validation source module found"
          });
          return;
        }

        const rawRecords = await readJsonl(`raw/${day}/${sourceModule}.jsonl`);
        const latestRecord = rawRecords.at(-1);
        const validation = await writeValidationSummary(day, sourceModule, latestRecord?.batch_id ?? null);
        summary = {
          ...validation.summary,
          validation_path: validation.validationPath
        };
      }

      jsonResponse(res, 200, {
        ok: true,
        summary
      });
      return;
    }

    if (req.method === "POST" && req.url === "/ingest/raw") {
      await handleIngest(req, res, "raw");
      return;
    }

    if (req.method === "POST" && req.url === "/ingest/sales-management") {
      await handleIngest(req, res, "sales-management");
      return;
    }

    if (req.method === "POST" && req.url === "/ingest/activity-data") {
      await handleIngest(req, res, "activity-data");
      return;
    }

    if (req.method === "POST" && req.url === "/ingest/product-traffic") {
      await handleIngest(req, res, "product-traffic");
      return;
    }

    if (req.method === "POST" && req.url === "/ingest/product-traffic-link") {
      await handleIngest(req, res, "product-traffic-link");
      return;
    }

    if (req.method === "POST" && req.url === "/ingest/product-listing") {
      await handleIngest(req, res, "product-listing");
      return;
    }

    if (req.method === "POST" && req.url === "/ingest/product-listing-export") {
      await handleProductListingExport(req, res);
      return;
    }

    if (req.method === "POST" && req.url === "/ingest/product-listing-export-file") {
      await handleProductListingExportFile(req, res);
      return;
    }

    if (req.method === "POST" && req.url === "/ingest/new-lifecycle") {
      await handleIngest(req, res, "new-lifecycle");
      return;
    }

    if (req.method === "POST" && req.url === "/ingest/store-traffic") {
      await handleIngest(req, res, "store-traffic");
      return;
    }

    if (req.method === "POST" && req.url === "/ingest/ad-promotion") {
      await handleIngest(req, res, "ad-promotion");
      return;
    }

    if (req.method === "POST" && req.url === "/lookup/sales-management-goods-id") {
      const payload = await readJson(req);
      const result = await lookupSalesManagementGoodsIds(payload.spu_ids ?? payload.spuIds ?? []);
      jsonResponse(res, 200, {
        ok: true,
        ...result
      });
      return;
    }

    jsonResponse(res, 404, {
      ok: false,
      error: "Not found",
      path: req.url
    });
  } catch (error) {
    jsonResponse(res, error.statusCode || 500, {
      ok: false,
      error: error.message,
      details: error.details
    });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Temu data MVP local server listening on http://127.0.0.1:${PORT}`);
  console.log(`Data directory: ${DATA_DIR}`);
});
