const LOCAL_SERVER = "http://127.0.0.1:8787";

const SALES_MANAGEMENT_URL =
  "https://agentseller.temu.com/mms/venom/api/supplier/sales/management/listWarehouse";

const REGION_CODE = "GLOBAL_NO_REGION";

const REGIONS = {
  GLOBAL: "https://agentseller.temu.com",
  US: "https://agentseller-us.temu.com",
  EU: "https://agentseller-eu.temu.com"
};

const AD_PROMOTION_HOST = "https://ads.temu.com";
const AD_PROMOTION_REPORT_URL = `${AD_PROMOTION_HOST}/api/v1/coconut/reports/queryReports`;
const PRODUCT_TRAFFIC_LIST_PATH = "/api/seller/full/flow/analysis/goods/list";
const PRODUCT_TRAFFIC_DETAIL_PATH = "/api/seller/full/flow/analysis/goods/detail";
const STORE_TRAFFIC_CAPTURE_KEY = "storeTrafficCapturedRequests";
const PRODUCT_LISTING_CAPTURE_KEY = "productListingCapturedRequest";
const PRODUCT_LISTING_EXPORT_CAPTURE_KEY = "productListingExportCapturedRequest";
const NEW_LIFECYCLE_CAPTURE_KEY = "newLifecycleCapturedRequest";
const NEW_LIFECYCLE_RECENT_KEY = "newLifecycleRecentRequests";
const AD_PROMOTION_CAPTURE_KEY = "adPromotionCapturedRequest";
const AD_PROMOTION_STORE_CAPTURE_KEY = "adPromotionStoreCapturedRequest";
const AD_PROMOTION_GOODS_CAPTURE_KEY = "adPromotionGoodsCapturedRequest";
const AD_PROMOTION_GOODS_GLOBAL_CAPTURE_KEY = "adPromotionGoodsGlobalCapturedRequest";
const AD_PROMOTION_GOODS_BID_CAPTURE_KEY = "adPromotionGoodsBidCapturedRequest";

const TEMU_HOSTS = [
  "seller.kuajingmaihuo.com",
  "agentseller.temu.com",
  "agentseller-us.temu.com",
  "agentseller-eu.temu.com",
  "ads.temu.com"
];

function isoDate(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function nextDateKey(dateKey) {
  const date = new Date(`${dateKey}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return isoDate(date);
}

function dateRange(startDate, endDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    throw new Error("Invalid date range.");
  }
  if (startDate > endDate) {
    throw new Error("Start date must be earlier than or equal to end date.");
  }

  const dates = [];
  for (let dateKey = startDate; dateKey <= endDate; dateKey = nextDateKey(dateKey)) {
    dates.push(dateKey);
    if (dates.length > 366) {
      throw new Error("Date range is too large. Please collect no more than 366 days at once.");
    }
  }
  return dates;
}

function assertMaxDateSpan(startDate, endDate, maxDays, label) {
  const dates = dateRange(startDate, endDate);
  if (dates.length > maxDays) {
    throw new Error(`${label} 单次最多支持 ${maxDays} 天，请缩小日期范围。`);
  }
  return dates;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTemuBusinessSuccess(body) {
  if (!body || typeof body !== "object") return true;
  const code = body.errorCode ?? body.error_code ?? body.errCode;
  if (code !== undefined && code !== null) {
    return [200, 1000000].includes(Number(code));
  }
  if (body.success === false) return false;
  return true;
}

function getTemuBusinessError(body) {
  const code = body?.errorCode ?? body?.error_code ?? body?.errCode ?? "UNKNOWN";
  const message = body?.errorMsg ?? body?.error_msg ?? body?.message ?? body?.msg ?? "";
  return `Temu business error ${code}${message ? `: ${message}` : ""}`;
}

function isRetryableTemuBusinessError(body) {
  const code = Number(body?.errorCode ?? body?.error_code ?? body?.errCode);
  return code === 4000004;
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    throw new Error("Please open a logged-in Temu seller page first.");
  }
  return tab;
}

async function getMallIdFromTab(tabId) {
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const cookiePairs = document.cookie.split(";").map((item) => item.trim());
        const cookies = Object.fromEntries(
          cookiePairs
            .filter(Boolean)
            .map((item) => {
              const index = item.indexOf("=");
              return index === -1
                ? [item, ""]
                : [item.slice(0, index), decodeURIComponent(item.slice(index + 1))];
            })
        );
        const candidates = [
          cookies.mallid,
          cookies.mallId,
          localStorage.getItem("mallid"),
          localStorage.getItem("mallId"),
          sessionStorage.getItem("mallid"),
          sessionStorage.getItem("mallId")
        ].filter(Boolean);

        return candidates[0] || null;
      }
    });
    if (result?.result) return result.result;
  } catch {
    // Some pages may reject script injection. Cookie fallback below is enough for normal use.
  }

  for (const domain of TEMU_HOSTS) {
    const cookies = await chrome.cookies.getAll({ domain });
    const match = cookies.find((cookie) => /^mallid$/i.test(cookie.name));
    if (match?.value) return match.value;
  }

  return null;
}

async function temuPost(url, body, mallId) {
  const headers = {
    "content-type": "application/json"
  };
  if (mallId) headers.mallid = mallId;

  const response = await fetch(url, {
    method: "POST",
    credentials: "include",
    headers,
    body: JSON.stringify(body)
  });

  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { rawText: text };
  }

  if (!response.ok) {
    throw new Error(`Temu API returned ${response.status}: ${text.slice(0, 300)}`);
  }

  return parsed;
}

async function temuPostWithBusinessRetry(url, body, mallId, options = {}) {
  const attempts = Number(options.attempts || 4);
  const baseDelayMs = Number(options.baseDelayMs || 1800);
  let lastBody = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const responseBody = await temuPost(url, body, mallId);
    lastBody = responseBody;
    if (isTemuBusinessSuccess(responseBody)) return responseBody;
    if (!isRetryableTemuBusinessError(responseBody) || attempt === attempts) {
      throw new Error(getTemuBusinessError(responseBody));
    }
    await sleep(baseDelayMs * attempt);
  }

  throw new Error(getTemuBusinessError(lastBody));
}

function normalizeFormValue(value) {
  return Array.isArray(value) && value.length === 1 ? value[0] : value;
}

async function temuRequest(url, body, mallId, options = {}) {
  const method = String(options.method || "POST").toUpperCase();
  const requestMode = options.requestMode || "plain_json";
  const headers = {};
  if (mallId) headers.mallid = mallId;

  let requestUrl = url;
  let requestBody = undefined;

  if (method === "GET" || method === "HEAD") {
    const parsed = new URL(url);
    for (const [key, rawValue] of Object.entries(body || {})) {
      parsed.searchParams.delete(key);
      const values = Array.isArray(rawValue) ? rawValue : [rawValue];
      for (const value of values) {
        if (value !== undefined && value !== null) parsed.searchParams.append(key, String(value));
      }
    }
    requestUrl = parsed.toString();
  } else if (requestMode === "form_data") {
    headers["content-type"] = "application/x-www-form-urlencoded;charset=UTF-8";
    const form = new URLSearchParams();
    for (const [key, rawValue] of Object.entries(body || {})) {
      const values = Array.isArray(rawValue) ? rawValue : [rawValue];
      for (const value of values) {
        if (value !== undefined && value !== null) form.append(key, String(value));
      }
    }
    requestBody = form.toString();
  } else {
    headers["content-type"] = "application/json";
    requestBody = JSON.stringify(body || {});
  }

  const response = await fetch(requestUrl, {
    method,
    credentials: "include",
    headers,
    body: requestBody
  });

  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { rawText: text };
  }

  if (!response.ok) {
    throw new Error(`Temu API returned ${response.status}: ${text.slice(0, 300)}`);
  }

  return parsed;
}

async function temuRequestWithBusinessRetry(url, body, mallId, options = {}) {
  const attempts = Number(options.attempts || 4);
  const baseDelayMs = Number(options.baseDelayMs || 1800);
  let lastBody = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const responseBody = await temuRequest(url, body, mallId, options);
    lastBody = responseBody;
    if (isTemuBusinessSuccess(responseBody)) return responseBody;
    if (!isRetryableTemuBusinessError(responseBody) || attempt === attempts) {
      throw new Error(getTemuBusinessError(responseBody));
    }
    await sleep(baseDelayMs * attempt);
  }

  throw new Error(getTemuBusinessError(lastBody));
}

async function sendToLocal(endpoint, payload) {
  const response = await fetch(`${LOCAL_SERVER}${endpoint}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(`Local write failed ${response.status}: ${JSON.stringify(result)}`);
  }
  return result;
}

function getTotalCount(responseBody) {
  const result = responseBody?.result ?? responseBody?.data ?? {};
  return Number(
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
    result.count ??
    0
  );
}

function getAdPromotionAdsDetailRows(responseBody) {
  const result = responseBody?.result ?? responseBody?.data ?? {};
  return Array.isArray(result.ads_detail) ? result.ads_detail : [];
}

function getResponseListRows(responseBody) {
  const result = responseBody?.result ?? responseBody?.data ?? responseBody;
  if (!result || typeof result !== "object") return [];
  const directCandidates = [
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
    responseBody?.rows,
    responseBody?.records
  ];
  return directCandidates.find((candidate) => Array.isArray(candidate)) ?? findNestedObjectRows(result);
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

function hasListLikeRows(responseBody) {
  const result = responseBody?.result ?? responseBody?.data ?? responseBody;
  if (!result || typeof result !== "object") return false;
  const directCandidates = [
    result.list,
    result.rows,
    result.records,
    result.items,
    result.dataList,
    result.reportList,
    result.tableData,
    result.detailList,
    result.data,
    responseBody?.list,
    responseBody?.rows,
    responseBody?.records,
    responseBody?.items,
    responseBody?.dataList,
    responseBody?.reportList,
    responseBody?.tableData,
    responseBody?.detailList
  ];
  if (directCandidates.some((candidate) => Array.isArray(candidate) && candidate.length > 0)) return true;
  return findNestedObjectRows(result).length > 0;
}

function selectedRegionCodes(options = {}) {
  return Array.isArray(options.regions) && options.regions.length > 0
    ? options.regions.filter((regionCode) => REGIONS[regionCode])
    : Object.keys(REGIONS);
}

function getRegionCodeFromUrl(url = "") {
  if (url.startsWith(REGIONS.US)) return "US";
  if (url.startsWith(REGIONS.EU)) return "EU";
  if (url.startsWith(REGIONS.GLOBAL)) return "GLOBAL";
  return null;
}

function parseWebRequestBody(requestBody) {
  if (!requestBody) return null;

  if (requestBody.formData) return requestBody.formData;

  const rawItem = requestBody.raw?.find((item) => item.bytes);
  if (!rawItem?.bytes) return null;

  const text = new TextDecoder("utf-8").decode(rawItem.bytes);
  if (!text) return null;

  try {
    return JSON.parse(text);
  } catch {
    return { rawText: text };
  }
}

function parseUrlQueryObject(url = "") {
  try {
    const parsed = new URL(url);
    const query = {};
    for (const [key, value] of parsed.searchParams.entries()) {
      if (hasOwn(query, key)) {
        query[key] = Array.isArray(query[key]) ? [...query[key], value] : [query[key], value];
      } else {
        query[key] = value;
      }
    }
    return query;
  } catch {
    return {};
  }
}

function looksLikeStoreTrafficRequest(url = "") {
  const value = url.toLowerCase();
  if (!value.includes("/api/")) return false;
  if (value.includes("/goods/list") || value.includes("/goods/detail")) return false;
  if (value.includes("/activity/data/")) return false;
  return value.includes("mall") || value.includes("flow") || value.includes("flux") || value.includes("traffic");
}

function rememberStoreTrafficRequest(details, tabUrl) {
  const regionCode = getRegionCodeFromUrl(details.url);
  if (!regionCode) return;
  if (!tabUrl.includes("/main/mall-flux-analysis-full") && !looksLikeStoreTrafficRequest(details.url)) return;

  const requestBody = parseWebRequestBody(details.requestBody);
  if (!requestBody || typeof requestBody !== "object") return;

  const captured = {
    capturedAt: new Date().toISOString(),
    capturedBy: "webRequest",
    module: "store-traffic",
    regionCode,
    pageUrl: tabUrl,
    url: details.url,
    requestBody
  };

  chrome.storage.local.get({ [STORE_TRAFFIC_CAPTURE_KEY]: {} }, (data) => {
    const store = data[STORE_TRAFFIC_CAPTURE_KEY] ?? {};
    const previous = store[regionCode];
    if (previous?.capturedAt && previous.url === captured.url) {
      const previousTime = Date.parse(previous.capturedAt);
      const capturedTime = Date.parse(captured.capturedAt);
      if (Number.isFinite(previousTime) && capturedTime < previousTime) return;
    }
    store[regionCode] = captured;
    chrome.storage.local.set({ [STORE_TRAFFIC_CAPTURE_KEY]: store });
  });
}

function looksLikeProductListingPage(url = "") {
  const value = String(url || "").toLowerCase();
  return value.includes("/main/product") ||
    value.includes("/main/goods") ||
    value.includes("/product/list") ||
    value.includes("/goods/list") ||
    value.includes("/product-management") ||
    value.includes("/goods-management") ||
    value.includes("/product-center") ||
    value.includes("/main/item");
}

function looksLikeProductListingRequest(url = "", tabUrl = "", requestBody = {}) {
  const value = String(url || "").toLowerCase();
  if (!value.includes("/api/")) return false;
  if (value.includes("/mms/venom/api/supplier/sales/management/listwarehouse")) return false;
  if (value.includes(PRODUCT_TRAFFIC_LIST_PATH) || value.includes(PRODUCT_TRAFFIC_DETAIL_PATH)) return false;
  if (value.includes("/activity/data/")) return false;
  if (value.includes("/mall-flux") || value.includes("traffic") || value.includes("flow/analysis")) return false;
  if (value.includes("ads.temu.com")) return false;

  const hasPageField = ["pageNum", "pageNo", "pageNumber", "page_number", "page", "current", "offset"].some((key) => hasOwn(requestBody, key));
  const hasPageSizeField = ["pageSize", "page_size", "limit", "size"].some((key) => hasOwn(requestBody, key));
  const requestLooksProduct = /(product|goods|item|skc|sku)/i.test(value) && /(list|query|page|search)/i.test(value);
  return looksLikeProductListingPage(tabUrl) || requestLooksProduct || (hasPageField && hasPageSizeField && /(product|goods|item)/i.test(JSON.stringify(requestBody).slice(0, 2000)));
}

function looksLikeProductListingExportRequest(url = "", tabUrl = "", requestBody = {}) {
  const value = String(url || "").toLowerCase();
  if (!looksLikeProductListingPage(tabUrl) && !/(product|goods|item|skc|sku)/i.test(value)) return false;
  const bodyText = JSON.stringify(requestBody || {}).toLowerCase().slice(0, 4000);
  return /(export|download|excel|csv|file|async|task|xlsx|xls|queryresult|query-result|resultdownload|downloadresult)/i.test(value) ||
    /(export|download|excel|csv|file|async|task|xlsx|xls|导出|下载)/i.test(bodyText);
}

function rememberProductListingRequest(details, tabUrl) {
  const requestBody = parseWebRequestBody(details.requestBody) || {};
  if (!requestBody || typeof requestBody !== "object") return;

  if (looksLikeProductListingExportRequest(details.url, tabUrl, requestBody)) {
    chrome.storage.local.set({
      [PRODUCT_LISTING_EXPORT_CAPTURE_KEY]: {
        capturedAt: new Date().toISOString(),
        capturedBy: "webRequest",
        module: "product-listing-export",
        regionCode: REGION_CODE,
        pageUrl: tabUrl,
        method: details.method || "POST",
        url: details.url,
        requestBody
      }
    });
    return;
  }

  if (Object.keys(requestBody).length === 0) return;
  if (!looksLikeProductListingRequest(details.url, tabUrl, requestBody)) return;

  const captured = {
    capturedAt: new Date().toISOString(),
    capturedBy: "webRequest",
    module: "product-listing",
    regionCode: REGION_CODE,
    pageUrl: tabUrl,
    method: details.method || "POST",
    url: details.url,
    requestBody
  };

  chrome.storage.local.set({ [PRODUCT_LISTING_CAPTURE_KEY]: captured });
}

function looksLikeNewLifecyclePage(url = "") {
  const value = String(url || "").toLowerCase();
  return value.includes("/newon/product-select") ||
    value.includes("product-select") ||
    value.includes("/newon/");
}

function looksLikeNewLifecycleRequest(url = "", tabUrl = "", requestBody = {}) {
  const value = String(url || "").toLowerCase();
  if (!looksLikeNewLifecyclePage(tabUrl)) return false;
  if (!value.includes("/api/") && !value.includes("/mms/") && !value.includes("/newon/")) return false;
  if (/(\/count|\/common\/|\/notification|feedback|notread|unread|message|chat|robot|drogon-api\/mms\/robin|\/robin\?)/i.test(value)) return false;

  const hasPageField = ["pageNum", "pageNo", "pageNumber", "page_number", "page", "current", "offset"].some((key) => hasOwn(requestBody, key));
  const hasPageSizeField = ["pageSize", "page_size", "limit", "size"].some((key) => hasOwn(requestBody, key));
  const hasStatusField = Object.keys(requestBody || {}).some((key) => /(status|state|stage|link|site|station|flow|process|tab)/i.test(key));
  const requestText = `${value} ${JSON.stringify(requestBody || {}).slice(0, 2000)}`;
  const hasProductLifecycleSignal = /(newon|life|cycle|product|goods|skc|sku|spu|select|site|station|listing)/i.test(requestText);
  const hasListActionSignal = /(list|query|search|page|select)/i.test(requestText);
  return (hasPageField && hasPageSizeField && (hasStatusField || hasProductLifecycleSignal)) ||
    (hasProductLifecycleSignal && hasListActionSignal && !/(batch|export|download|upload|image|pic|log|track)/i.test(value));
}

function scoreNewLifecycleRequest(url = "", requestBody = {}) {
  const value = String(url || "").toLowerCase();
  const bodyText = JSON.stringify(requestBody || {}).toLowerCase().slice(0, 4000);
  const hasPageField = ["pageNum", "pageNo", "pageNumber", "page_number", "page", "current", "offset"].some((key) => hasOwn(requestBody, key));
  const hasPageSizeField = ["pageSize", "page_size", "limit", "size"].some((key) => hasOwn(requestBody, key));
  const hasStatusField = Object.keys(requestBody || {}).some((key) => /(status|state|stage|link|site|station|flow|process|tab)/i.test(key));
  const hasProductLifecycleSignal = /(newon|life|cycle|product|goods|skc|sku|spu|select|site|station|listing)/i.test(`${value} ${bodyText}`);
  let score = 0;

  if (hasPageField) score += 40;
  if (hasPageSizeField) score += 40;
  if (hasStatusField) score += 30;
  if (hasProductLifecycleSignal) score += 35;
  if (/(list|page|query|search|select)/i.test(value)) score += 20;
  if (/(product|goods|skc|sku|newon)/i.test(value)) score += 12;
  if (/(product|goods|skc|sku|spu|status|state|site|station)/i.test(bodyText)) score += 8;
  if (/(batch|export|download|upload|image|pic|log|track|count|common|notification|feedback|notread|unread|message|chat|robot|drogon-api\/mms\/robin|\/robin\?)/i.test(value)) score -= 120;
  if (!hasPageField && !hasPageSizeField && !hasStatusField) score -= 20;

  return score;
}

function rememberNewLifecycleRequest(details, tabUrl) {
  const parsedBody = parseWebRequestBody(details.requestBody);
  const queryBody = parseUrlQueryObject(details.url);
  const requestBody = parsedBody && typeof parsedBody === "object"
    ? { ...queryBody, ...parsedBody }
    : queryBody;
  const requestMode = details.method === "GET"
    ? "query_params"
    : details.requestBody?.formData
      ? "form_data"
      : "plain_json";
  if (!requestBody || typeof requestBody !== "object") return;
  if (Object.keys(requestBody).length === 0 && !looksLikeNewLifecyclePage(tabUrl)) return;

  if (looksLikeNewLifecyclePage(tabUrl)) {
    const recent = {
      capturedAt: new Date().toISOString(),
      method: details.method || "GET",
      requestMode,
      pageUrl: tabUrl,
      url: details.url,
      requestBody,
      requestKeys: Object.keys(requestBody)
    };
    chrome.storage.local.get({ [NEW_LIFECYCLE_RECENT_KEY]: [] }, (data) => {
      const items = Array.isArray(data[NEW_LIFECYCLE_RECENT_KEY])
        ? data[NEW_LIFECYCLE_RECENT_KEY]
        : [];
      chrome.storage.local.set({
        [NEW_LIFECYCLE_RECENT_KEY]: [recent, ...items].slice(0, 50)
      });
    });
  }

  if (!looksLikeNewLifecycleRequest(details.url, tabUrl, requestBody)) return;

  const captured = {
    capturedAt: new Date().toISOString(),
    capturedBy: "webRequest",
    module: "new-lifecycle",
    score: scoreNewLifecycleRequest(details.url, requestBody),
    regionCode: REGION_CODE,
    pageUrl: tabUrl,
    method: details.method || "POST",
    requestMode,
    url: details.url,
    requestBody
  };

  chrome.storage.local.get({ [NEW_LIFECYCLE_CAPTURE_KEY]: null }, (data) => {
    const previous = data[NEW_LIFECYCLE_CAPTURE_KEY];
    const previousScore = Number(previous?.score ?? scoreNewLifecycleRequest(previous?.url || "", previous?.requestBody || {}));
    if (previous && previousScore > captured.score) return;
    chrome.storage.local.set({ [NEW_LIFECYCLE_CAPTURE_KEY]: captured });
  });
}

function looksLikeAdPromotionPage(url = "") {
  return url.startsWith(`${AD_PROMOTION_HOST}/data-report`) ||
    url.startsWith(`${AD_PROMOTION_HOST}/goods-report`) ||
    url.startsWith(`${AD_PROMOTION_HOST}/`);
}

function looksLikeAdPromotionRequest(url = "") {
  const value = url.toLowerCase();
  if (!value.startsWith(`${AD_PROMOTION_HOST}/`)) return false;
  if (!value.includes("/api/")) return false;
  if (value.includes("/common/")) return false;
  if (value.includes("/tracking/")) return false;
  if (value.includes("/message_box/")) return false;
  if (value.includes("/notification")) return false;
  if (value.includes("/count")) return false;
  return true;
}

function isAdPromotionAdsReportRequest(url = "") {
  return String(url || "").toLowerCase().includes("/api/v1/coconut/ad/ads_report");
}

function adPromotionReportScope(pageUrl = "", requestBody = {}, requestUrl = "") {
  const url = String(pageUrl || "").toLowerCase();
  if (isAdPromotionAdsReportRequest(requestUrl)) return "GOODS_REPORT";
  if (url.includes("/goods-report")) return "GOODS_REPORT";
  if (hasOwn(requestBody, "goods_id") || hasOwn(requestBody, "goodsId")) return "GOODS_REPORT";
  if (Array.isArray(requestBody.goods_ids) || Array.isArray(requestBody.goodsIds)) return "GOODS_REPORT";
  if (url.includes("/data-report")) return "STORE_REPORT";
  return "STORE_REPORT";
}

function adPromotionReportSubtype(pageUrl = "", requestBody = {}, requestUrl = "") {
  if (!isAdPromotionAdsReportRequest(requestUrl)) return adPromotionReportScope(pageUrl, requestBody, requestUrl);

  const columnsType = Number(requestBody?.columns_type ?? requestBody?.columnsType);
  if (columnsType === 21) return "GOODS_GLOBAL_PROMOTION";
  if (columnsType === 14) return "GOODS_BID_PROMOTION";

  const url = String(pageUrl || "").toLowerCase();
  if (url.includes("bid") || url.includes("roas")) return "GOODS_BID_PROMOTION";

  return Number.isFinite(columnsType)
    ? `GOODS_REPORT_COLUMNS_${columnsType}`
    : "GOODS_REPORT_UNKNOWN";
}

function rememberAdPromotionRequest(details, tabUrl) {
  if (!looksLikeAdPromotionRequest(details.url)) return;
  if (tabUrl && !looksLikeAdPromotionPage(tabUrl)) return;

  const requestBody = parseWebRequestBody(details.requestBody);
  if (!requestBody || typeof requestBody !== "object") return;
  const reportScope = adPromotionReportScope(tabUrl, requestBody, details.url);
  const reportSubtype = adPromotionReportSubtype(tabUrl, requestBody, details.url);

  const captured = {
    capturedAt: new Date().toISOString(),
    capturedBy: "webRequest",
    module: "ad-promotion",
    reportScope,
    reportSubtype,
    pageUrl: tabUrl,
    url: details.url,
    requestBody
  };

  const changes = { [AD_PROMOTION_CAPTURE_KEY]: captured };
  if (reportScope === "GOODS_REPORT") {
    changes[AD_PROMOTION_GOODS_CAPTURE_KEY] = captured;
    if (reportSubtype === "GOODS_GLOBAL_PROMOTION") {
      changes[AD_PROMOTION_GOODS_GLOBAL_CAPTURE_KEY] = captured;
    } else if (reportSubtype === "GOODS_BID_PROMOTION" || reportSubtype.startsWith("GOODS_REPORT_COLUMNS_")) {
      changes[AD_PROMOTION_GOODS_BID_CAPTURE_KEY] = captured;
    }
  } else if (reportScope === "STORE_REPORT") {
    changes[AD_PROMOTION_STORE_CAPTURE_KEY] = captured;
  }
  chrome.storage.local.set(changes);
}

function getProductTrafficSiteId(regionCode) {
  return regionCode === "US" ? 6 : -1;
}

function cleanIdList(values = []) {
  if (!Array.isArray(values)) return [];
  return values
    .map((value) => String(value ?? "").trim())
    .filter(Boolean);
}

async function resolveTrafficSpuMappings(spuIds) {
  const cleanSpuIds = cleanIdList(spuIds);
  if (cleanSpuIds.length === 0) return [];

  const lookup = await sendToLocal("/lookup/sales-management-goods-id", {
    spu_ids: cleanSpuIds
  });

  if (lookup.missing?.length > 0) {
    throw new Error(
      `无法从销售管理数据中找到这些 SPU ID 对应的隐藏 goodsId：${lookup.missing.join(", ")}。请先采集销售管理全量快照。`
    );
  }

  return lookup.mappings ?? [];
}

async function collectSalesManagement(options = {}) {
  const tab = await getActiveTab();
  const mallId = await getMallIdFromTab(tab.id);
  const pageSize = Number(options.pageSize || 40);
  const maxPages = options.collectAll ? 999 : Number(options.maxPages || 1);
  const statDate = options.statDate || options.startDate || isoDate();
  const batchId = crypto.randomUUID();
  const ingested = [];

  for (let pageNo = 1; pageNo <= maxPages; pageNo += 1) {
    const requestBody = {
      pageNo,
      pageSize,
      isLack: 0,
      priceAdjustRecentDays: 7
    };

    const responseBody = await temuPost(SALES_MANAGEMENT_URL, requestBody, mallId);
    const ingestResult = await sendToLocal("/ingest/sales-management", {
      batch_id: batchId,
      api_url: SALES_MANAGEMENT_URL,
      region_code: REGION_CODE,
      mall_id: mallId,
      stat_date: statDate,
      request_body: requestBody,
      response_body: responseBody
    });
    ingested.push({ pageNo, ingestResult });

    const total = getTotalCount(responseBody);
    if (!total || pageNo * pageSize >= total) break;
    await sleep(350);
  }

  return {
    ok: true,
    module: "sales-management",
    batch_id: batchId,
    mallId,
    pages: ingested.length,
    ingested
  };
}

async function getNewLifecycleCapturedRequest() {
  const data = await chrome.storage.local.get({
    [NEW_LIFECYCLE_CAPTURE_KEY]: null,
    [NEW_LIFECYCLE_RECENT_KEY]: []
  });
  const captured = data[NEW_LIFECYCLE_CAPTURE_KEY];
  const recent_requests = Array.isArray(data[NEW_LIFECYCLE_RECENT_KEY])
    ? data[NEW_LIFECYCLE_RECENT_KEY]
    : [];
  const recentCandidates = recent_requests
    .map((request) => ({
      ...request,
      capturedBy: "webRequest",
      module: "new-lifecycle",
      regionCode: REGION_CODE,
      requestBody: request.requestBody ?? {},
      score: scoreNewLifecycleRequest(request.url, request.requestBody ?? {})
    }))
    .filter((request) => looksLikeNewLifecycleRequest(request.url, request.pageUrl, request.requestBody))
    .sort((a, b) => Number(b.score || 0) - Number(a.score || 0));
  const bestRecent = recentCandidates[0] || null;
  const validCaptured = captured && looksLikeNewLifecycleRequest(captured.url, captured.pageUrl, captured.requestBody || {})
    ? captured
    : null;
  const capturedScore = Number(validCaptured?.score ?? scoreNewLifecycleRequest(validCaptured?.url || "", validCaptured?.requestBody || {}));
  const selected = bestRecent && (!validCaptured || Number(bestRecent.score || 0) > capturedScore)
    ? bestRecent
    : validCaptured;

  if (!selected) {
    return {
      ok: false,
      module: "new-lifecycle",
      request: null,
      recent_requests
    };
  }

  const encryptedPayload = isEncryptedPayloadRequest(selected.requestBody);
  return {
    ok: true,
    module: "new-lifecycle",
    request: {
      ...selected,
      request_mode: encryptedPayload ? "encrypted_payload" : (selected.requestMode || selected.request_mode || "plain_json"),
      auto_paging_supported: !encryptedPayload
    },
    recent_requests
  };
}

async function collectNewLifecycle(options = {}) {
  const tab = await getActiveTab();
  const mallId = await getMallIdFromTab(tab.id);
  const captured = await getNewLifecycleCapturedRequest();
  const reportRequest = captured.request;
  const statDate = options.statDate || options.startDate || isoDate();
  const batchId = crypto.randomUUID();

  const collectPageDomSnapshot = async (fallbackReason) => {
    const pageCapture = await captureNewLifecyclePageRows();
    const ingestResult = await sendToLocal("/ingest/new-lifecycle", {
      batch_id: batchId,
      api_url: pageCapture.page_url,
      region_code: REGION_CODE,
      mall_id: mallId,
      stat_date: statDate,
      request_mode: "page_dom_table",
      auto_paging_supported: false,
      captured_request_at: reportRequest?.capturedAt || null,
      captured_page_url: pageCapture.page_url,
      requested_granularity: "CURRENT_STATUS_SNAPSHOT",
      page_no: 1,
      page_size: pageCapture.visible_row_count,
      page_fields_applied: [],
      request_body: {
        source: "new_lifecycle_page_dom",
        fallback_reason: fallbackReason,
        captured_api_url: reportRequest?.url || null,
        captured_request_mode: reportRequest?.request_mode || null,
        page_total_count: pageCapture.page_total_count,
        visible_row_count: pageCapture.visible_row_count
      },
      response_body: pageCapture
    });

    return {
      ok: true,
      module: "new-lifecycle",
      batch_id: batchId,
      mallId,
      region_code: REGION_CODE,
      stat_date: statDate,
      request_mode: "page_dom_table",
      fallback_reason: fallbackReason,
      captured_request_at: reportRequest?.capturedAt || null,
      api_url: pageCapture.page_url,
      pages: 1,
      ingested: [{
        pageNo: 1,
        rowCount: pageCapture.visible_row_count,
        page_total_count: pageCapture.page_total_count,
        is_complete: pageCapture.is_complete,
        incomplete_reason: pageCapture.incomplete_reason,
        ingestResult
      }],
      failed: []
    };
  };

  if (!reportRequest) {
    return collectPageDomSnapshot("no_replayable_request_captured");
  }
  if (reportRequest.request_mode === "encrypted_payload") {
    return collectPageDomSnapshot("encrypted_request_captured");
  }

  const method = String(reportRequest.method || "POST").toUpperCase();
  const pageSize = Number(
    options.newLifecyclePageSize ||
    options.pageSize ||
    reportRequest.requestBody?.pageSize ||
    reportRequest.requestBody?.page_size ||
    reportRequest.requestBody?.size ||
    reportRequest.requestBody?.limit ||
    50
  );
  const maxPages = options.collectAll ? 999 : Number(options.maxPages || 1);
  const ingested = [];
  const failed = [];

  for (let pageNo = 1; pageNo <= maxPages; pageNo += 1) {
    let pagedBody = { body: reportRequest.requestBody || {}, appliedFields: [] };
    try {
      pagedBody = applyProductListingPaging(reportRequest.requestBody, pageNo, pageSize);
      const responseBody = await temuRequestWithBusinessRetry(reportRequest.url, pagedBody.body, mallId, {
        method,
        requestMode: reportRequest.request_mode
      });
      const rows = getResponseListRows(responseBody);
      const total = getTotalCount(responseBody);
      if (pageNo === 1 && rows.length === 0 && !total && !hasListLikeRows(responseBody)) {
        throw new Error("捕获到的上新生命周期接口没有列表行，请切换链接状态后重新捕获。");
      }
      const ingestResult = await sendToLocal("/ingest/new-lifecycle", {
        batch_id: batchId,
        api_url: reportRequest.url,
        region_code: REGION_CODE,
        mall_id: mallId,
        stat_date: statDate,
        request_mode: reportRequest.request_mode,
        auto_paging_supported: true,
        captured_request_at: reportRequest.capturedAt,
        captured_page_url: reportRequest.pageUrl,
        requested_granularity: "SNAPSHOT",
        page_no: pageNo,
        page_size: pageSize,
        page_fields_applied: pagedBody.appliedFields,
        request_body: pagedBody.body,
        response_body: responseBody
      });

      ingested.push({ pageNo, rowCount: rows.length, ingestResult });
      if (total && pageNo * pageSize >= total) break;
      if (!total && rows.length < pageSize) break;
      await sleep(350);
    } catch (error) {
      failed.push({
        pageNo,
        apiUrl: reportRequest.url,
        requestKeys: Object.keys(pagedBody.body || {}),
        requestBodySample: JSON.stringify(pagedBody.body || {}).slice(0, 1200),
        error: error.message
      });
      break;
    }
  }

  if (ingested.length === 0 && failed.length > 0) {
    throw new Error(
      `上新生命周期采集失败：${failed
        .map((item) => `第 ${item.pageNo} 页 ${item.error}`)
        .join("; ")}`
    );
  }

  return {
    ok: failed.length === 0,
    module: "new-lifecycle",
    batch_id: batchId,
    mallId,
    region_code: REGION_CODE,
    stat_date: statDate,
    captured_request_at: reportRequest.capturedAt,
    api_url: reportRequest.url,
    pages: ingested.length,
    ingested,
    failed
  };
}

async function collectActivityData(options = {}) {
  const tab = await getActiveTab();
  const mallId = await getMallIdFromTab(tab.id);
  const startDate = options.startDate || isoDate();
  const endDate = options.endDate || startDate;
  const pageSize = Number(options.pageSize || 500);
  const maxPages = options.collectAll ? 999 : Number(options.maxPages || 1);
  const batchId = crypto.randomUUID();
  const ingested = [];
  const failed = [];
  const selectedRegions = selectedRegionCodes(options);
  const useDailyRange = options.dailyRange !== false;
  const statDates = useDailyRange ? dateRange(startDate, endDate) : [startDate];

  for (const statDate of statDates) {
    for (const regionCode of selectedRegions) {
      const baseUrl = REGIONS[regionCode];
      const apiUrl = `${baseUrl}/api/activity/data/goods/detail`;

      for (let pageNum = 1; pageNum <= maxPages; pageNum += 1) {
        const requestBody = {
          pageNum,
          pageSize,
          statStartDate: statDate,
          statEndDate: useDailyRange ? statDate : endDate
        };

        try {
          const responseBody = await temuPost(apiUrl, requestBody, mallId);
          const ingestResult = await sendToLocal("/ingest/activity-data", {
            batch_id: batchId,
            api_url: apiUrl,
            region_code: regionCode,
            mall_id: mallId,
            stat_date: useDailyRange
              ? statDate
              : startDate === endDate
                ? startDate
                : `${startDate}_${endDate}`,
            request_body: requestBody,
            response_body: responseBody
          });
          ingested.push({ statDate, regionCode, pageNum, ingestResult });

          const total = getTotalCount(responseBody);
          if (!total || pageNum * pageSize >= total) break;
          await sleep(350);
        } catch (error) {
          failed.push({
            statDate,
            regionCode,
            pageNum,
            apiUrl,
            error: error.message
          });
          break;
        }
      }
    }
  }

  if (ingested.length === 0 && failed.length > 0) {
    throw new Error(
      `活动数据全部区域采集失败：${failed
        .map((item) => `${item.regionCode} 第${item.pageNum}页 ${item.error}`)
        .join("; ")}`
    );
  }

  return {
    ok: failed.length === 0,
    module: "activity-data",
    batch_id: batchId,
    mallId,
    regions: selectedRegions,
    daily_range_used: useDailyRange,
    stat_dates: statDates,
    batches: ingested.length,
    ingested,
    failed
  };
}

async function collectProductTrafficList(options = {}) {
  const tab = await getActiveTab();
  const mallId = await getMallIdFromTab(tab.id);
  const statDate = options.startDate || options.statDate || isoDate();
  const pageSize = Number(options.pageSize || 30);
  const maxPages = options.collectAll ? 999 : Number(options.maxPages || 1);
  const batchId = crypto.randomUUID();
  const selectedRegions = selectedRegionCodes(options);
  const spuIds = cleanIdList(options.spuIds ?? options.goodsIds);
  const spuMappings = await resolveTrafficSpuMappings(spuIds);
  const goodsIds = spuMappings.map((mapping) => mapping.goods_id);
  const ingested = [];
  const failed = [];

  for (const regionCode of selectedRegions) {
    const baseUrl = REGIONS[regionCode];
    const apiUrl = `${baseUrl}${PRODUCT_TRAFFIC_LIST_PATH}`;

    for (let pageNum = 1; pageNum <= maxPages; pageNum += 1) {
      const requestBody = {
        pageNum,
        pageSize,
        timeDimension: 2
      };
      if (goodsIds.length > 0) requestBody.goodsIdList = goodsIds;

      try {
        const responseBody = await temuPostWithBusinessRetry(apiUrl, requestBody, mallId);
        const ingestResult = await sendToLocal("/ingest/product-traffic", {
          batch_id: batchId,
          api_url: apiUrl,
          region_code: regionCode,
          mall_id: mallId,
          stat_date: statDate,
          source_spu_ids: spuMappings.map((mapping) => mapping.spu_id),
          source_goods_ids: goodsIds,
          request_body: requestBody,
          response_body: responseBody
        });
        ingested.push({ regionCode, pageNum, ingestResult });

        const total = getTotalCount(responseBody);
        if (!total || pageNum * pageSize >= total) break;
        await sleep(350);
      } catch (error) {
        failed.push({ regionCode, pageNum, apiUrl, error: error.message });
        break;
      }
    }
  }

  if (ingested.length === 0 && failed.length > 0) {
    throw new Error(
      `商品流量列表全部区域采集失败：${failed
        .map((item) => `${item.regionCode} 第${item.pageNum}页 ${item.error}`)
        .join("; ")}`
    );
  }

  return {
    ok: failed.length === 0,
    module: "product-traffic",
    batch_id: batchId,
    mallId,
    regions: selectedRegions,
    stat_date: statDate,
    spu_ids: spuIds,
    resolved_mappings: spuMappings,
    pages: ingested.length,
    ingested,
    failed
  };
}

async function collectProductTrafficDetail(options = {}) {
  const tab = await getActiveTab();
  const mallId = await getMallIdFromTab(tab.id);
  const statDate = options.startDate || options.statDate || isoDate();
  const pageSize = Number(options.pageSize || 40);
  const maxPages = options.collectAll === false ? Number(options.maxPages || 1) : 999;
  const batchId = crypto.randomUUID();
  const selectedRegions = selectedRegionCodes(options);
  const spuIds = cleanIdList(options.spuIds ?? options.goodsIds);
  const spuMappings = await resolveTrafficSpuMappings(spuIds);
  const ingested = [];
  const failed = [];

  if (spuMappings.length === 0) {
    throw new Error("商品流量明细需要先填写至少一个 SPU ID。");
  }

  for (const mapping of spuMappings) {
    const goodsId = mapping.goods_id;
    for (const regionCode of selectedRegions) {
      const baseUrl = REGIONS[regionCode];
      const apiUrl = `${baseUrl}${PRODUCT_TRAFFIC_DETAIL_PATH}`;

      for (let pageNum = 1; pageNum <= maxPages; pageNum += 1) {
        const requestBody = {
          pageNum,
          pageSize,
          siteId: getProductTrafficSiteId(regionCode),
          goodsId,
          statTimeDimension: 1
        };

        try {
          const responseBody = await temuPostWithBusinessRetry(apiUrl, requestBody, mallId);
          const ingestResult = await sendToLocal("/ingest/product-traffic-link", {
            batch_id: batchId,
            api_url: apiUrl,
            region_code: regionCode,
            mall_id: mallId,
            stat_date: statDate,
            source_spu_id: mapping.spu_id,
            source_goods_id: mapping.goods_id,
            source_product_skc_id: mapping.product_skc_id,
            request_body: requestBody,
            response_body: responseBody
          });
          ingested.push({ spuId: mapping.spu_id, goodsId, regionCode, pageNum, ingestResult });

          const total = getTotalCount(responseBody);
          if (!total || pageNum * pageSize >= total) break;
          await sleep(350);
        } catch (error) {
          failed.push({ spuId: mapping.spu_id, goodsId, regionCode, pageNum, apiUrl, error: error.message });
          break;
        }
      }
    }
  }

  if (ingested.length === 0 && failed.length > 0) {
    throw new Error(
      `商品流量明细全部区域采集失败：${failed
        .map((item) => `${item.spuId}/${item.regionCode} 第${item.pageNum}页 ${item.error}`)
        .join("; ")}`
    );
  }

  return {
    ok: failed.length === 0,
    module: "product-traffic-link",
    batch_id: batchId,
    mallId,
    regions: selectedRegions,
    stat_date: statDate,
    spu_ids: spuIds,
    resolved_mappings: spuMappings,
    pages: ingested.length,
    ingested,
    failed
  };
}

async function getProductListingCapturedRequest() {
  const data = await chrome.storage.local.get({
    [PRODUCT_LISTING_CAPTURE_KEY]: null,
    [PRODUCT_LISTING_EXPORT_CAPTURE_KEY]: null
  });
  const captured = data[PRODUCT_LISTING_CAPTURE_KEY];
  const exportCaptured = data[PRODUCT_LISTING_EXPORT_CAPTURE_KEY];
  const decorate = (request) => {
    if (!request) return null;
    const encryptedPayload = isEncryptedPayloadRequest(request.requestBody);
    return {
      ...request,
      request_mode: encryptedPayload ? "encrypted_payload" : "plain_json",
      auto_paging_supported: !encryptedPayload
    };
  };
  if (!captured) {
    return {
      ok: Boolean(exportCaptured),
      module: "product-listing",
      request: null,
      export_request: decorate(exportCaptured)
    };
  }
  return {
    ok: true,
    module: "product-listing",
    request: decorate(captured),
    export_request: decorate(exportCaptured)
  };
}

async function findProductListingTab() {
  const activeTab = await getActiveTab();
  if (activeTab?.id && looksLikeProductListingPage(activeTab.url || "")) return activeTab;

  const tabs = await chrome.tabs.query({
    url: [
      "https://agentseller.temu.com/*",
      "https://seller.kuajingmaihuo.com/*"
    ]
  });
  return tabs
    .filter((tab) => tab.id && looksLikeProductListingPage(tab.url || ""))
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0] || null;
}

async function scrapeProductListingPageTable() {
  const normalizeText = (value) => String(value || "").replace(/\s+/g, " ").trim();
  const toRow = (headers, cells) => {
    const row = {};
    cells.forEach((cell, index) => {
      const key = headers[index] || `col_${index + 1}`;
      if (key) row[key] = cell;
    });
    return row;
  };
  const sleepInPage = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const getPageTotalCount = () => {
    const pageText = normalizeText(document.body?.innerText || "");
    const totalMatch =
      pageText.match(/\u5168\u90e8\s*(\d+)/) ||
      pageText.match(/\u5171\u6709\s*(\d+)\s*(?:\u6761|\u9879|\u4e2a)/) ||
      pageText.match(/共\s*(\d+)\s*(?:条|项|个)/) ||
      pageText.match(/总计\s*(\d+)\s*(?:条|项|个)/) ||
      pageText.match(/(\d+)\s*(?:条|项|个)\s*\/?\s*页?/);
    return totalMatch ? Number(totalMatch[1]) : null;
  };

  const readCurrentTable = () => {
    const tableCandidates = [...document.querySelectorAll("table")]
      .map((table, tableIndex) => {
        const headers = [...table.querySelectorAll("thead th")]
          .map((cell) => normalizeText(cell.innerText || cell.textContent))
          .filter(Boolean);
        const rows = [...table.querySelectorAll("tbody tr")]
          .map((tr) => [...tr.querySelectorAll("td")]
            .map((cell) => normalizeText(cell.innerText || cell.textContent)))
          .filter((cells) => cells.some(Boolean));
        return {
          tableIndex,
          headers,
          rows,
          rowCount: rows.length,
          columnCount: Math.max(headers.length, ...rows.map((row) => row.length), 0)
        };
      })
      .filter((table) => table.rowCount > 0 && table.columnCount > 1)
      .sort((a, b) => {
        const aHeader = a.headers.join(" ");
        const bHeader = b.headers.join(" ");
        const aScore = /商品|SPU|SKU|SKC|货号|价格|库存|状态/.test(aHeader) ? 10000 : 0;
        const bScore = /商品|SPU|SKU|SKC|货号|价格|库存|状态/.test(bHeader) ? 10000 : 0;
        return (bScore + b.rowCount * b.columnCount) - (aScore + a.rowCount * a.columnCount);
      });

    let selected = tableCandidates[0] || null;

    if (!selected) {
      const roleRows = [...document.querySelectorAll('[role="row"]')]
        .map((row) => [...row.querySelectorAll('[role="cell"], [role="gridcell"], [role="columnheader"]')]
          .map((cell) => normalizeText(cell.innerText || cell.textContent)))
        .filter((cells) => cells.length > 1 && cells.some(Boolean));
      if (roleRows.length > 1) {
        const first = roleRows[0];
        const hasHeader = first.some((cell) => /商品|SPU|SKU|SKC|货号|价格|库存|状态/.test(cell));
        selected = {
          tableIndex: -1,
          headers: hasHeader ? first : [],
          rows: hasHeader ? roleRows.slice(1) : roleRows,
          rowCount: hasHeader ? roleRows.length - 1 : roleRows.length,
          columnCount: Math.max(...roleRows.map((row) => row.length), 0)
        };
      }
    }

    return {
      headers: selected?.headers || [],
      rows: selected?.rows || [],
      columnCount: selected?.columnCount || 0
    };
  };

  const isDisabled = (element) => {
    if (!element) return true;
    const disabledNode = element.closest("[disabled], [aria-disabled='true']");
    const classText = String(element.className || "");
    const parentClassText = String(element.parentElement?.className || "");
    return Boolean(disabledNode || /disabled|disable/.test(classText) || /disabled|disable/.test(parentClassText));
  };

  const clickableElement = (element) => {
    if (!element) return null;
    return element.closest("button, a, li, [role='button'], [tabindex]") || element;
  };

  const describeElement = (element) => {
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return {
      tag: element.tagName,
      text: normalizeText([element.innerText, element.textContent].filter(Boolean).join(" ")).slice(0, 80),
      className: String(element.className || "").slice(0, 160),
      ariaLabel: element.getAttribute("aria-label") || "",
      title: element.getAttribute("title") || "",
      role: element.getAttribute("role") || "",
      ariaCurrent: element.getAttribute("aria-current") || "",
      rect: {
        top: Math.round(rect.top),
        left: Math.round(rect.left),
        width: Math.round(rect.width),
        height: Math.round(rect.height)
      }
    };
  };

  const dispatchClick = (element) => {
    if (!element) return;
    element.scrollIntoView({ block: "center", inline: "center" });
    const options = { bubbles: true, cancelable: true, view: window };
    element.dispatchEvent(new MouseEvent("mouseover", options));
    element.dispatchEvent(new MouseEvent("mousedown", options));
    element.dispatchEvent(new MouseEvent("mouseup", options));
    element.dispatchEvent(new MouseEvent("click", options));
  };

  const findVisibleTextOption = (expectedText) => {
    const expected = String(expectedText);
    return [...document.querySelectorAll("li, div, span, button, [role='option'], [role='menuitem']")]
      .filter((element) => isVisible(element) && !isDisabled(element))
      .map((element) => ({ element: clickableElement(element), text: normalizeText(element.innerText || element.textContent) }))
      .filter(({ element, text }, index, list) => {
        if (!element || !isVisible(element) || isDisabled(element)) return false;
        if (list.findIndex((item) => item.element === element) !== index) return false;
        return text === expected || text === `${expected} ${expected}`;
      })
      .sort((a, b) => {
        const ar = a.element.getBoundingClientRect();
        const br = b.element.getBoundingClientRect();
        return (br.top - ar.top) || (ar.left - br.left);
      })[0]?.element || null;
  };

  const setPageSize100 = async () => {
    const result = { attempted: false, changed: false, already_100: false, control: null, option: null };
    const sizeControls = [...document.querySelectorAll("button, li, a, span, div, [role='button'], [tabindex]")]
      .map(clickableElement)
      .filter((element, index, list) => {
        if (!element || list.indexOf(element) !== index || !isVisible(element) || isDisabled(element)) return false;
        const rect = element.getBoundingClientRect();
        const text = normalizeText(element.innerText || element.textContent);
        const classText = [
          element.className,
          element.parentElement?.className,
          element.closest("[class*='sizeSelect'], [class*='SizeSelect'], [class*='PGT_sizeSelect'], [class*='ST_outerWrapper']")?.className
        ].filter(Boolean).join(" ");
        const looksLikeSizeControl = /sizeSelect|PGT_sizeSelect|ST_outerWrapper|ST_head/i.test(String(classText || ""));
        return looksLikeSizeControl &&
          /^(10|20|40|50|100)(?:\s+\1)?$/.test(text) &&
          rect.top > window.innerHeight * 0.35 &&
          rect.width <= 120 &&
          rect.height <= 80;
      })
      .sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top);

    const current100 = sizeControls.find((element) => normalizeText(element.innerText || element.textContent).startsWith("100"));
    if (current100) {
      result.already_100 = true;
      result.control = describeElement(current100);
      return result;
    }

    const control = sizeControls[0] || null;
    if (!control) return result;

    result.attempted = true;
    result.control = describeElement(control);
    const before = tableSignature();
    dispatchClick(control);
    await sleepInPage(350);

    const option = findVisibleTextOption("100");
    if (!option) return result;

    result.option = describeElement(option);
    dispatchClick(option);
    await sleepInPage(900);

    for (let attempt = 0; attempt < 20; attempt += 1) {
      const next100 = [...document.querySelectorAll("[class*='sizeSelect'], [class*='PGT_sizeSelect'], [class*='ST_head'], [class*='ST_outerWrapper']")]
        .find((element) => isVisible(element) && normalizeText(element.innerText || element.textContent).startsWith("100"));
      const current = readCurrentTable();
      if (next100 || current.rows.length > 50 || (before && tableSignature() !== before)) {
        result.changed = true;
        break;
      }
      await sleepInPage(250);
    }

    return result;
  };

  const elementLooksVisible = (element) => {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    const style = window.getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };

  const findPaginationRoot = () => {
    const roots = [
      ...document.querySelectorAll("[class*='pagination'], [class*='Pagination'], [class*='pager'], [class*='Pager']")
    ].filter(elementLooksVisible);
    return roots.length > 0 ? roots[roots.length - 1] : document.body;
  };

  const findNextControl = () => {
    const root = findPaginationRoot();
    const nextByClass = [
      ...root.querySelectorAll("[class*='next'], [class*='Next'], [aria-label*='Next'], [title*='Next']")
    ].map(clickableElement).find((element) => element && elementLooksVisible(element) && !isDisabled(element));
    if (nextByClass) return nextByClass;

    const paginationCandidates = [...root.querySelectorAll("button, li, a, span, div, [role='button'], [tabindex]")]
      .map(clickableElement)
      .filter((element, index, list) => element && list.indexOf(element) === index && elementLooksVisible(element) && !isDisabled(element));

    const nextByText = paginationCandidates.find((element) => {
      const text = normalizeText([
        element.innerText,
        element.textContent,
        element.getAttribute("aria-label"),
        element.getAttribute("title")
      ].filter(Boolean).join(" "));
      return /Next Page|Next|>|›|»|\u4e0b\u4e00\u9875|\u4e0b\u4e00/.test(text);
    });
    if (nextByText) return nextByText;

    const activePage = paginationCandidates.find((element) => {
      const text = normalizeText(element.innerText || element.textContent);
      const classText = String(element.className || "");
      return /^\d+$/.test(text) && (element.getAttribute("aria-current") === "page" || /active|current|selected/.test(classText));
    });
    const currentPage = Number(normalizeText(activePage?.innerText || activePage?.textContent));
    if (Number.isFinite(currentPage) && currentPage > 0) {
      const nextPage = paginationCandidates.find((element) => normalizeText(element.innerText || element.textContent) === String(currentPage + 1));
      if (nextPage) return nextPage;
    }

    const bottomNumberCandidates = [...document.querySelectorAll("button, li, a, span, div, [role='button'], [tabindex]")]
      .map(clickableElement)
      .filter((element, index, list) => {
        if (!element || list.indexOf(element) !== index || isDisabled(element) || !elementLooksVisible(element)) return false;
        const rect = element.getBoundingClientRect();
        const value = elementPageNumber(element);
        return Number.isFinite(value) &&
          value >= 1 &&
          value <= 200 &&
          rect.top > window.innerHeight * 0.55 &&
          rect.width <= 90 &&
          rect.height <= 60;
      })
      .sort((a, b) => Number(normalizeText(a.innerText || a.textContent)) - Number(normalizeText(b.innerText || b.textContent)));

    const activeBottomPage = bottomNumberCandidates.find((element) => {
      const classText = String(element.className || "");
      const parentClassText = String(element.parentElement?.className || "");
      return element.getAttribute("aria-current") === "page" ||
        /active|current|selected/.test(classText) ||
        /active|current|selected/.test(parentClassText);
    });
    const currentBottomPage = Number(normalizeText(activeBottomPage?.innerText || activeBottomPage?.textContent)) || 1;
    const nextBottomPage = bottomNumberCandidates.find((element) => {
      return Number(normalizeText(element.innerText || element.textContent)) === currentBottomPage + 1;
    });
    if (nextBottomPage) return nextBottomPage;

    const selectors = [
      ".ant-pagination-next:not(.ant-pagination-disabled) button",
      ".ant-pagination-next:not(.ant-pagination-disabled)",
      ".arco-pagination-item-next:not(.arco-pagination-item-disabled)",
      ".semi-page-next:not(.semi-page-disabled)",
      "li[title='下一页']:not(.ant-pagination-disabled)",
      "button[aria-label*='下一']:not([disabled])",
      "button[aria-label*='Next']:not([disabled])",
      "[aria-label*='下一页']",
      "[aria-label*='Next Page']"
    ];
    for (const selector of selectors) {
      const element = document.querySelector(selector);
      if (element && !isDisabled(element)) return element;
    }

    const candidates = [...document.querySelectorAll("button, li, a, [role='button']")];
    return candidates.find((element) => {
      if (isDisabled(element)) return false;
      const text = normalizeText([
        element.innerText,
        element.textContent,
        element.getAttribute("aria-label"),
        element.getAttribute("title")
      ].filter(Boolean).join(" "));
      return /下一页|下一|Next Page|Next|›|»|>/.test(text);
    }) || null;
  };

  const tableSignature = () => {
    const current = readCurrentTable();
    return current.rows.slice(0, 3).map((row) => row.join("|")).join("\n");
  };

  const findTableScrollContainers = () => {
    const candidates = [
      ...document.querySelectorAll(
        ".ant-table-body, .ant-table-content, .arco-table-body, .semi-table-body, [class*='table'][class*='body'], [class*='Table'][class*='body'], [class*='virtual'], [class*='Virtual']"
      )
    ];

    return candidates
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        const style = window.getComputedStyle(element);
        const hasRows = Boolean(element.querySelector("table tbody tr, [role='row']"));
        return rect.width > 300 &&
          rect.height > 100 &&
          rect.height < window.innerHeight * 0.95 &&
          hasRows &&
          element.scrollHeight > element.clientHeight + 20 &&
          style.display !== "none" &&
          style.visibility !== "hidden";
      })
      .sort((a, b) => {
        const aHasTable = a.querySelector("table, [role='row']");
        const bHasTable = b.querySelector("table, [role='row']");
        return (bHasTable ? 100000 : 0) + b.scrollHeight - ((aHasTable ? 100000 : 0) + a.scrollHeight);
      });
  };

  const readCurrentPageRows = async () => {
    const scrollContainers = findTableScrollContainers();
    const scrollTarget = scrollContainers[0] || null;
    const originalTop = scrollTarget?.scrollTop ?? 0;
    const localSeen = new Set();
    const rows = [];
    let bestHeaders = [];
    let bestColumnCount = 0;
    let stableTurns = 0;
    let lastTop = -1;
    let noNewTurns = 0;

    const collectVisible = () => {
      const current = readCurrentTable();
      if (current.headers.length > bestHeaders.length) bestHeaders = current.headers;
      bestColumnCount = Math.max(bestColumnCount, current.columnCount);
      for (const cells of current.rows) {
        const key = cells.join("\u001f");
        if (!localSeen.has(key)) {
          localSeen.add(key);
          rows.push(cells);
        }
      }
    };

    if (!scrollTarget) {
      collectVisible();
      return {
        headers: bestHeaders,
        rows,
        columnCount: bestColumnCount,
        scroll_container_count: 0
      };
    }

    scrollTarget.scrollTop = 0;
    await sleepInPage(250);
    collectVisible();

    for (let turn = 0; turn < 35; turn += 1) {
      const maxTop = scrollTarget.scrollHeight - scrollTarget.clientHeight;
      if (maxTop <= 0) break;
      const nextTop = Math.min(maxTop, scrollTarget.scrollTop + Math.max(120, Math.floor(scrollTarget.clientHeight * 0.75)));
      if (nextTop === lastTop || nextTop === scrollTarget.scrollTop) stableTurns += 1;
      else stableTurns = 0;
      lastTop = nextTop;
      scrollTarget.scrollTop = nextTop;
      await sleepInPage(180);
      const beforeCount = rows.length;
      collectVisible();
      noNewTurns = rows.length === beforeCount ? noNewTurns + 1 : 0;
      if (rows.length === beforeCount && scrollTarget.scrollTop >= maxTop - 2) stableTurns += 1;
      if (stableTurns >= 3 || noNewTurns >= 8) break;
    }

    scrollTarget.scrollTop = originalTop;
    return {
      headers: bestHeaders,
      rows,
      columnCount: bestColumnCount,
      scroll_container_count: scrollContainers.length
    };
  };

  const waitForTableChange = async (previousSignature) => {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await sleepInPage(200);
      const currentSignature = tableSignature();
      if (currentSignature && currentSignature !== previousSignature) return true;
    }
    return false;
  };

  const seen = new Set();
  const allRows = [];
  const pageSizes = [];
  let headers = [];
  let columnCount = 0;
  let incompleteReason = null;
  const pageTotalCount = getPageTotalCount();
  const maxPageTurns = pageTotalCount ? Math.min(15, Math.ceil(pageTotalCount / 50)) : 5;
  let noNewPageTurns = 0;

  for (let pageIndex = 1; pageIndex <= maxPageTurns; pageIndex += 1) {
    const current = await readCurrentPageRows();
    if (current.headers.length > headers.length) headers = current.headers;
    columnCount = Math.max(columnCount, current.columnCount);
    pageSizes.push(current.rows.length);

    const beforeAllRows = allRows.length;
    for (const cells of current.rows) {
      const key = cells.join("\u001f");
      if (!seen.has(key)) {
        seen.add(key);
        allRows.push({
          cells,
          values: toRow(headers, cells)
        });
      }
    }
    noNewPageTurns = allRows.length === beforeAllRows ? noNewPageTurns + 1 : 0;
    if (noNewPageTurns >= 2) {
      incompleteReason = "no_new_rows_after_page_turn";
      break;
    }

    if (pageTotalCount && allRows.length >= pageTotalCount) break;

    const nextControl = findNextControl();
    if (!nextControl) {
      incompleteReason = pageTotalCount && allRows.length < pageTotalCount
        ? "next_control_not_found"
        : null;
      break;
    }

    const before = tableSignature();
    nextControl.scrollIntoView({ block: "center", inline: "center" });
    nextControl.click();
    const changed = await waitForTableChange(before);
    if (!changed) {
      incompleteReason = "next_page_click_no_table_change";
      break;
    }
  }

  return {
    ok: allRows.length > 0,
    module: "product-listing",
    capture_mode: "page_dom_table",
    region_code: "GLOBAL_NO_REGION",
    page_url: location.href,
    page_title: document.title,
    page_total_count: Number.isFinite(pageTotalCount) ? pageTotalCount : null,
    visible_row_count: allRows.length,
    captured_page_count: pageSizes.length,
    page_row_counts: pageSizes,
    is_complete: !pageTotalCount || allRows.length >= pageTotalCount,
    incomplete_reason: incompleteReason,
    column_count: columnCount,
    headers,
    rows: allRows,
    captured_at: new Date().toISOString()
  };
}

async function captureProductListingPageRows() {
  const tab = await findProductListingTab();
  if (!tab?.id) {
    throw new Error("未找到商品列表页面标签页，请先打开商品列表页并完成筛选查询。");
  }

  const [result] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: scrapeProductListingPageTable
  });

  const pageCapture = result?.result;
  if (!pageCapture?.ok) {
    throw new Error("商品列表页面没有读取到可保存的表格行，请确认筛选结果已加载完成。");
  }
  return pageCapture;
}

async function scrapeNewLifecyclePageTable() {
  const normalizeText = (value) => String(value || "").replace(/\s+/g, " ").trim();
  const sleepInPage = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const targetStatus = "已发布到站点";
  const statusLabels = ["全部", "未发布", "待寄样", "审版中", "价格申报中", "待创建首单", "已创建首单", "已发布到站点", "已下架/终止"];
  const toRow = (headers, cells) => {
    const row = {};
    cells.forEach((cell, index) => {
      const key = headers[index] || `col_${index + 1}`;
      if (key) row[key] = cell;
    });
    return row;
  };

  const getStatusCounts = () => {
    const text = normalizeText(document.body?.innerText || "");
    const counts = {};
    for (const label of statusLabels) {
      const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const match = new RegExp(`${escaped}\\s*(\\d+)`).exec(text);
      if (match) counts[label] = Number(match[1]);
    }
    return counts;
  };

  const readCurrentTable = () => {
    const tableCandidates = [...document.querySelectorAll("table")]
      .map((table, tableIndex) => {
        const headers = [...table.querySelectorAll("thead th")]
          .map((cell) => normalizeText(cell.innerText || cell.textContent))
          .filter(Boolean);
        const rows = [...table.querySelectorAll("tbody tr")]
          .map((tr) => [...tr.querySelectorAll("td")]
            .map((cell) => normalizeText(cell.innerText || cell.textContent)))
          .filter((cells) => cells.some(Boolean));
        return {
          tableIndex,
          headers,
          rows,
          rowCount: rows.length,
          columnCount: Math.max(headers.length, ...rows.map((row) => row.length), 0)
        };
      })
      .filter((table) => table.rowCount > 0 && table.columnCount > 1)
      .sort((a, b) => {
        const aText = `${a.headers.join(" ")} ${a.rows.slice(0, 3).map((row) => row.join(" ")).join(" ")}`;
        const bText = `${b.headers.join(" ")} ${b.rows.slice(0, 3).map((row) => row.join(" ")).join(" ")}`;
        const aScore = /SPU|SKU|SKC|状态|站点|申报价格|创建时间|加入站点/.test(aText) ? 100000 : 0;
        const bScore = /SPU|SKU|SKC|状态|站点|申报价格|创建时间|加入站点/.test(bText) ? 100000 : 0;
        return (bScore + b.rowCount * b.columnCount) - (aScore + a.rowCount * a.columnCount);
      });

    let selected = tableCandidates[0] || null;
    if (!selected) {
      const roleRows = [...document.querySelectorAll('[role="row"]')]
        .map((row) => [...row.querySelectorAll('[role="cell"], [role="gridcell"], [role="columnheader"]')]
          .map((cell) => normalizeText(cell.innerText || cell.textContent)))
        .filter((cells) => cells.length > 1 && cells.some(Boolean));
      if (roleRows.length > 1) {
        const first = roleRows[0];
        const hasHeader = first.some((cell) => /商品|SPU|SKU|SKC|状态|站点|时间/.test(cell));
        selected = {
          tableIndex: -1,
          headers: hasHeader ? first : [],
          rows: hasHeader ? roleRows.slice(1) : roleRows,
          rowCount: hasHeader ? roleRows.length - 1 : roleRows.length,
          columnCount: Math.max(...roleRows.map((row) => row.length), 0)
        };
      }
    }

    return {
      headers: selected?.headers || [],
      rows: selected?.rows || [],
      columnCount: selected?.columnCount || 0
    };
  };

  const isVisible = (element) => {
    if (!element) return false;
    if (element === document.scrollingElement || element === document.documentElement || element === document.body) return true;
    const rect = element.getBoundingClientRect();
    const style = window.getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
  };

  const findScrollTargets = () => {
    const allScrollable = [...document.querySelectorAll("body *")]
      .filter((element) => {
        const style = window.getComputedStyle(element);
        const overflowText = `${style.overflow} ${style.overflowY} ${style.overflowX}`;
        const rect = element.getBoundingClientRect();
        return /(auto|scroll)/i.test(overflowText) &&
          rect.width > 260 &&
          rect.height > 80 &&
          element.scrollHeight > element.clientHeight + 20 &&
          isVisible(element);
      });
    const candidates = [
      ...document.querySelectorAll(
        ".ant-table-body, .ant-table-content, .arco-table-body, .semi-table-body, [class*='table'][class*='body'], [class*='Table'][class*='body'], [class*='virtual'], [class*='Virtual']"
      ),
      ...allScrollable,
      document.scrollingElement
    ].filter(Boolean);

    return candidates
      .filter((element, index, list) => {
        if (list.indexOf(element) !== index || !isVisible(element)) return false;
        const text = element === document.scrollingElement
          ? normalizeText(document.body?.innerText || "")
          : normalizeText(element.innerText || element.textContent);
        const hasLifecycleText = /SPU|SKU|SKC|状态|站点|申报价格|加入站点|创建时间/.test(text);
        return hasLifecycleText && element.scrollHeight > element.clientHeight + 20;
      })
      .sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));
  };

  const lifecycleStatusPattern = /(?:寄样信息：\S+\s*)?状态：\s*(未发布|待寄样|审版中|价格申报中|待创建首单|已创建首单|已发布到站点|已下架\/终止)/;
  const rowStableKey = (cells) => {
    const text = cells.join(" ");
    const spuMatch = /SPU：\s*(\d+)/.exec(text);
    if (spuMatch) return `spu:${spuMatch[1]}`;
    const skcMatch = /^\s*(\d{8,})\s+/.exec(text);
    if (skcMatch) return `skc:${skcMatch[1]}`;
    return cells.join("\u001f");
  };

  const collectCurrentPageRows = async () => {
    const localSeen = new Set();
    const pageRows = [];
    let pageHeaders = [];
    let pageColumnCount = 0;
    const scrollTargets = findScrollTargets();
    const scrollProgress = [];

    const collectVisible = () => {
      const current = readCurrentTable();
      if (current.headers.length > pageHeaders.length) pageHeaders = current.headers;
      pageColumnCount = Math.max(pageColumnCount, current.columnCount);
      for (const cells of current.rows) {
        const key = rowStableKey(cells);
        if (!localSeen.has(key)) {
          localSeen.add(key);
          pageRows.push({ cells, values: toRow(pageHeaders, cells) });
        }
      }
    };

    collectVisible();

    for (const target of scrollTargets) {
      const originalTop = target.scrollTop;
      target.scrollTop = 0;
      await sleepInPage(250);
      collectVisible();

      let stableTurns = 0;
      let previousTop = -1;
      let previousCount = pageRows.length;
      for (let turn = 0; turn < 160; turn += 1) {
        const maxTop = Math.max(0, target.scrollHeight - target.clientHeight);
        const step = Math.max(60, Math.floor(target.clientHeight * 0.28));
        const nextTop = Math.min(maxTop, target.scrollTop + step);
        target.scrollTop = nextTop;
        target.dispatchEvent(new Event("scroll", { bubbles: true }));
        await sleepInPage(260);
        collectVisible();

        if (pageRows.length === previousCount && Math.abs(target.scrollTop - previousTop) < 2) stableTurns += 1;
        else stableTurns = 0;
        previousTop = target.scrollTop;
        previousCount = pageRows.length;
        if (target.scrollTop >= maxTop - 2 && stableTurns >= 2) break;
        if (maxTop <= 0) break;
      }

      scrollProgress.push({
        tag: target.tagName,
        className: String(target.className || "").slice(0, 120),
        scrollTop: target.scrollTop,
        scrollHeight: target.scrollHeight,
        clientHeight: target.clientHeight,
        rows_after_scroll: pageRows.length
      });
      target.scrollTop = originalTop;
    }

    return {
      headers: pageHeaders,
      rows: pageRows,
      columnCount: pageColumnCount,
      scroll_target_count: scrollTargets.length,
      scroll_progress: scrollProgress
    };
  };

  const isDisabled = (element) => {
    if (!element) return true;
    const disabledNode = element.closest("[disabled], [aria-disabled='true']");
    const classText = String(element.className || "");
    const parentClassText = String(element.parentElement?.className || "");
    return Boolean(disabledNode || /disabled|disable/.test(classText) || /disabled|disable/.test(parentClassText));
  };

  const clickableElement = (element) => {
    if (!element) return null;
    return element.closest("button, a, li, [role='button'], [tabindex]") || element;
  };

  const clickTargetStatusTab = async () => {
    const candidates = [...document.querySelectorAll("button, a, li, span, div, [role='button'], [tabindex]")]
      .map((element) => ({ element, clickable: clickableElement(element), text: normalizeText(element.innerText || element.textContent) }))
      .filter(({ element, clickable, text }, index, list) => {
        if (!clickable || !isVisible(clickable) || isDisabled(clickable)) return false;
        if (list.findIndex((item) => item.clickable === clickable) !== index) return false;
        const rect = clickable.getBoundingClientRect();
        return rect.top >= 0 &&
          rect.top < Math.max(420, window.innerHeight * 0.5) &&
          new RegExp(`^${targetStatus}\\s*\\d+`).test(text);
      })
      .sort((a, b) => a.clickable.getBoundingClientRect().top - b.clickable.getBoundingClientRect().top);

    const target = candidates[0]?.clickable || null;
    if (!target) return false;

    const before = tableSignature();
    target.scrollIntoView({ block: "center", inline: "center" });
    target.click();
    await sleepInPage(500);
    await waitForTableChange(before);
    return true;
  };

  const describeElement = (element) => {
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return {
      tag: element.tagName,
      text: normalizeText([element.innerText, element.textContent].filter(Boolean).join(" ")).slice(0, 80),
      className: String(element.className || "").slice(0, 160),
      ariaLabel: element.getAttribute("aria-label") || "",
      title: element.getAttribute("title") || "",
      role: element.getAttribute("role") || "",
      ariaCurrent: element.getAttribute("aria-current") || "",
      rect: {
        top: Math.round(rect.top),
        left: Math.round(rect.left),
        width: Math.round(rect.width),
        height: Math.round(rect.height)
      }
    };
  };

  const dispatchClick = (element) => {
    if (!element) return;
    element.scrollIntoView({ block: "center", inline: "center" });
    const options = { bubbles: true, cancelable: true, view: window };
    element.dispatchEvent(new MouseEvent("mouseover", options));
    element.dispatchEvent(new MouseEvent("mousedown", options));
    element.dispatchEvent(new MouseEvent("mouseup", options));
    element.dispatchEvent(new MouseEvent("click", options));
  };

  const findVisibleTextOption = (expectedText) => {
    const expected = String(expectedText);
    return [...document.querySelectorAll("li, div, span, button, [role='option'], [role='menuitem']")]
      .filter((element) => isVisible(element) && !isDisabled(element))
      .map((element) => ({ element: clickableElement(element), text: normalizeText(element.innerText || element.textContent) }))
      .filter(({ element, text }, index, list) => {
        if (!element || !isVisible(element) || isDisabled(element)) return false;
        if (list.findIndex((item) => item.element === element) !== index) return false;
        return text === expected || text === `${expected} ${expected}`;
      })
      .sort((a, b) => {
        const ar = a.element.getBoundingClientRect();
        const br = b.element.getBoundingClientRect();
        return (br.top - ar.top) || (ar.left - br.left);
      })[0]?.element || null;
  };

  const setPageSize100 = async () => {
    const result = { attempted: false, changed: false, already_100: false, control: null, option: null };
    const sizeControls = [...document.querySelectorAll("button, li, a, span, div, [role='button'], [tabindex]")]
      .map(clickableElement)
      .filter((element, index, list) => {
        if (!element || list.indexOf(element) !== index || !isVisible(element) || isDisabled(element)) return false;
        const rect = element.getBoundingClientRect();
        const text = normalizeText(element.innerText || element.textContent);
        const classText = [
          element.className,
          element.parentElement?.className,
          element.closest("[class*='sizeSelect'], [class*='SizeSelect'], [class*='PGT_sizeSelect'], [class*='ST_outerWrapper']")?.className
        ].filter(Boolean).join(" ");
        const looksLikeSizeControl = /sizeSelect|PGT_sizeSelect|ST_outerWrapper|ST_head/i.test(String(classText || ""));
        return looksLikeSizeControl &&
          /^(10|20|40|50|100)(?:\s+\1)?$/.test(text) &&
          rect.top > window.innerHeight * 0.35 &&
          rect.width <= 120 &&
          rect.height <= 80;
      })
      .sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top);

    const current100 = sizeControls.find((element) => normalizeText(element.innerText || element.textContent).startsWith("100"));
    if (current100) {
      result.already_100 = true;
      result.control = describeElement(current100);
      return result;
    }

    const control = sizeControls[0] || null;
    if (!control) return result;

    result.attempted = true;
    result.control = describeElement(control);
    const before = tableSignature();
    dispatchClick(control);
    await sleepInPage(350);

    const option = findVisibleTextOption("100");
    if (!option) return result;

    result.option = describeElement(option);
    dispatchClick(option);
    await sleepInPage(900);

    for (let attempt = 0; attempt < 20; attempt += 1) {
      const next100 = [...document.querySelectorAll("[class*='sizeSelect'], [class*='PGT_sizeSelect'], [class*='ST_head'], [class*='ST_outerWrapper']")]
        .find((element) => isVisible(element) && normalizeText(element.innerText || element.textContent).startsWith("100"));
      const current = readCurrentTable();
      if (next100 || current.rows.length > 50 || (before && tableSignature() !== before)) {
        result.changed = true;
        break;
      }
      await sleepInPage(250);
    }

    return result;
  };

  const setJoinedSiteFilter = async () => {
    const result = { attempted: false, changed: false, already_selected: false, control: null, option: null };
    const topJoined = [...document.querySelectorAll("button, li, a, span, div, [role='button'], [tabindex]")]
      .map(clickableElement)
      .filter((element, index, list) => {
        if (!element || list.indexOf(element) !== index || !isVisible(element) || isDisabled(element)) return false;
        const rect = element.getBoundingClientRect();
        const text = normalizeText(element.innerText || element.textContent);
        return rect.top >= 0 && rect.top < Math.max(520, window.innerHeight * 0.5) && text === "已加入站点";
      })[0] || null;
    if (topJoined) {
      result.already_selected = true;
      result.control = describeElement(topJoined);
      return result;
    }

    const label = [...document.querySelectorAll("label, span, div")]
      .filter((element) => isVisible(element))
      .map((element) => ({ element, text: normalizeText(element.innerText || element.textContent), rect: element.getBoundingClientRect() }))
      .filter(({ text, rect }) => text.includes("商品站点信息") && rect.top >= 0 && rect.top < Math.max(520, window.innerHeight * 0.5))
      .sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left)[0];
    if (!label) return result;

    const controls = [...document.querySelectorAll("button, li, a, span, div, [role='button'], [tabindex]")]
      .map(clickableElement)
      .filter((element, index, list) => {
        if (!element || list.indexOf(element) !== index || !isVisible(element) || isDisabled(element)) return false;
        const rect = element.getBoundingClientRect();
        const text = normalizeText(element.innerText || element.textContent);
        const classText = [
          element.className,
          element.parentElement?.className,
          element.closest("[class*='Select'], [class*='select'], [class*='ST_']")?.className
        ].filter(Boolean).join(" ");
        return /Select|select|ST_/i.test(String(classText || "")) &&
          rect.top >= label.rect.top - 24 &&
          rect.top <= label.rect.top + 52 &&
          rect.left > label.rect.left &&
          rect.left < label.rect.left + 900 &&
          text &&
          text !== "SKU";
      })
      .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);

    const control = controls.find((element) => !/请选择站点|站点/.test(normalizeText(element.innerText || element.textContent))) || controls[0] || null;
    if (!control) return result;

    result.attempted = true;
    result.control = describeElement(control);
    dispatchClick(control);
    await sleepInPage(350);

    const option = findVisibleTextOption("已加入站点");
    if (!option) return result;

    result.option = describeElement(option);
    dispatchClick(option);
    await sleepInPage(600);
    result.changed = true;
    return result;
  };

  const findPaginationRoot = () => {
    const roots = [
      ...document.querySelectorAll("[class*='pagination'], [class*='Pagination'], [class*='pager'], [class*='Pager']")
    ].filter(isVisible);
    return roots.length > 0 ? roots[roots.length - 1] : document.body;
  };

  const textOfElement = (element) => normalizeText([
    element?.innerText,
    element?.textContent,
    element?.getAttribute?.("aria-label"),
    element?.getAttribute?.("title")
  ].filter(Boolean).join(" "));

  const elementPageNumber = (element) => {
    const text = normalizeText(element?.innerText || element?.textContent || "");
    let value = null;
    if (/^\d+$/.test(text)) {
      value = Number(text);
    } else {
      const duplicatedNumber = /^(\d+)(?:\s+\1)+$/.exec(text);
      if (duplicatedNumber) value = Number(duplicatedNumber[1]);
    }
    return Number.isFinite(value) ? value : null;
  };

  const isActivePageControl = (element) => {
    if (!element) return false;
    const classText = String(element.className || "");
    const parentClassText = String(element.parentElement?.className || "");
    const style = window.getComputedStyle(element);
    const background = style.backgroundColor || "";
    return element.getAttribute("aria-current") === "page" ||
      /active|current|selected|checked/.test(`${classText} ${parentClassText}`) ||
      /(rgb\(22,\s*119,\s*255\)|rgb\(24,\s*144,\s*255\)|rgb\(64,\s*128,\s*255\))/.test(background);
  };

  const findNextControl = () => {
    const root = findPaginationRoot();
    const nextByClass = [
      ...root.querySelectorAll("[class*='next'], [class*='Next'], [aria-label*='Next'], [title*='Next']")
    ].map(clickableElement).find((element) => element && isVisible(element) && !isDisabled(element));

    const candidates = [...root.querySelectorAll("button, li, a, span, div, [role='button'], [tabindex]")]
      .map(clickableElement)
      .filter((element, index, list) => element && list.indexOf(element) === index && isVisible(element) && !isDisabled(element));

    const nextByText = candidates.find((element) => {
      const text = normalizeText([
        element.innerText,
        element.textContent,
        element.getAttribute("aria-label"),
        element.getAttribute("title")
      ].filter(Boolean).join(" "));
      return /下一页|下一|Next Page|Next|>|›|»/.test(text);
    });
    const textNextControl = nextByText;

    const activePage = candidates.find((element) => {
      return Number.isFinite(elementPageNumber(element)) && isActivePageControl(element);
    });
    const currentPage = elementPageNumber(activePage) || 1;
    const nextPage = candidates.find((element) => elementPageNumber(element) === currentPage + 1);
    if (nextPage) return { element: nextPage, reason: "next_page_number", root: describeElement(root), candidates: candidates.slice(0, 24).map(describeElement) };
    if (nextByClass) return { element: nextByClass, reason: "next_by_class", root: describeElement(root), candidates: candidates.slice(0, 24).map(describeElement) };
    if (textNextControl) return { element: textNextControl, reason: "next_by_text", root: describeElement(root), candidates: candidates.slice(0, 24).map(describeElement) };

    const bottomNumberCandidates = [...document.querySelectorAll("button, li, a, span, div, [role='button'], [tabindex]")]
      .map(clickableElement)
      .filter((element, index, list) => {
        if (!element || list.indexOf(element) !== index || isDisabled(element) || !isVisible(element)) return false;
        const rect = element.getBoundingClientRect();
        const value = elementPageNumber(element);
        const classText = [
          element.className,
          element.parentElement?.className,
          element.closest("[class*='pager'], [class*='Pager'], [class*='pagination'], [class*='Pagination'], [class*='PGT_']")?.className
        ].filter(Boolean).join(" ");
        const looksLikePager = /pager|pagination|PGT_|pageItem|pagerItem/i.test(String(classText || ""));
        return looksLikePager &&
          Number.isFinite(value) &&
          value >= 1 &&
          value <= 200 &&
          rect.top > window.innerHeight * 0.45 &&
          rect.width <= 100 &&
          rect.height <= 70;
      })
      .sort((a, b) => elementPageNumber(a) - elementPageNumber(b));

    const activeBottomPage = bottomNumberCandidates.find(isActivePageControl);
    const currentBottomPage = elementPageNumber(activeBottomPage) || currentPage;
    const nextBottomPage = bottomNumberCandidates.find((element) => elementPageNumber(element) === currentBottomPage + 1);
    return {
      element: nextBottomPage || null,
      reason: nextBottomPage ? "bottom_next_page_number" : "not_found",
      root: describeElement(root),
      candidates: bottomNumberCandidates.slice(0, 24).map(describeElement)
    };
  };

  const tableSignature = () => {
    const current = readCurrentTable();
    const spuKeys = current.rows
      .map((row) => /SPU：\s*(\d+)/.exec(row.join(" "))?.[1])
      .filter(Boolean);
    if (spuKeys.length > 0) return spuKeys.slice(0, 8).join("|");
    return current.rows.slice(0, 3).map((row) => rowStableKey(row)).join("\n");
  };

  const waitForTableChange = async (previousSignature) => {
    for (let attempt = 0; attempt < 35; attempt += 1) {
      await sleepInPage(250);
      const nextSignature = tableSignature();
      if (nextSignature && nextSignature !== previousSignature) return true;
    }
    return false;
  };

  const statusFromRows = (targetRows) => {
    return targetRows
      .map((row) => lifecycleStatusPattern.exec(row.cells.join(" "))?.[1])
      .filter(Boolean)
      .reduce((acc, status) => {
        acc[status] = (acc[status] || 0) + 1;
        return acc;
      }, {});
  };

  const setupActions = {};
  setupActions.status_tab_clicked = await clickTargetStatusTab();
  setupActions.joined_site_filter = await setJoinedSiteFilter();
  setupActions.page_size_100 = await setPageSize100();
  const counts = getStatusCounts();
  const seen = new Set();
  const rows = [];
  let headers = [];
  let columnCount = 0;
  const pageRowCounts = [];
  const scrollProgress = [];
  const paginationAttempts = [];
  let scrollTargetCount = 0;
  let incompleteReason = null;
  let selectedStatus = targetStatus;
  let pageTotalCount = Number.isFinite(counts[targetStatus]) ? counts[targetStatus] : null;
  let capturedPageCount = 0;
  const maxPageTurns = Math.max(1, Math.ceil(Math.max(...Object.values(counts), 1) / 10) + 5);

  for (let pageIndex = 1; pageIndex <= Math.min(maxPageTurns, 200); pageIndex += 1) {
    const currentPage = await collectCurrentPageRows();
    capturedPageCount = pageIndex;
    if (currentPage.headers.length > headers.length) headers = currentPage.headers;
    columnCount = Math.max(columnCount, currentPage.columnCount);
    scrollTargetCount = Math.max(scrollTargetCount, currentPage.scroll_target_count);
    scrollProgress.push({
      page_index: pageIndex,
      row_count: currentPage.rows.length,
      scroll_target_count: currentPage.scroll_target_count,
      scroll_progress: currentPage.scroll_progress
    });
    pageRowCounts.push(currentPage.rows.length);

    for (const row of currentPage.rows) {
      const key = rowStableKey(row.cells);
      if (!seen.has(key)) {
        seen.add(key);
        rows.push(row);
      }
    }

    const statusCounts = statusFromRows(rows);
    const mainRowCount = Number(statusCounts[targetStatus] || 0);
    if (pageTotalCount && mainRowCount >= pageTotalCount) break;

    const nextCandidate = findNextControl();
    const nextControl = nextCandidate?.element || nextCandidate;
    if (!nextControl) {
      paginationAttempts.push({
        page_index: pageIndex,
        reason: nextCandidate?.reason || "not_found",
        root: nextCandidate?.root || null,
        candidates: nextCandidate?.candidates || []
      });
      incompleteReason = pageTotalCount && mainRowCount < pageTotalCount ? "next_control_not_found" : null;
      break;
    }

    const before = tableSignature();
    dispatchClick(nextControl);
    const changed = await waitForTableChange(before);
    paginationAttempts.push({
      page_index: pageIndex,
      reason: nextCandidate?.reason || "legacy_element",
      clicked: describeElement(nextControl),
      changed,
      before_signature: before,
      after_signature: tableSignature(),
      root: nextCandidate?.root || null,
      candidates: nextCandidate?.candidates || []
    });
    if (!changed) {
      incompleteReason = pageTotalCount && mainRowCount < pageTotalCount ? "next_page_click_no_table_change" : null;
      break;
    }
  }

  const filteredRows = rows.filter((row) => lifecycleStatusPattern.exec(row.cells.join(" "))?.[1] === targetStatus);
  const finalStatusCounts = statusFromRows(filteredRows);
  const mainRowCount = Number(finalStatusCounts[targetStatus] || 0);

  return {
    ok: rows.length > 0,
    module: "new-lifecycle",
    capture_mode: "page_dom_table",
    region_code: "GLOBAL_NO_REGION",
    page_url: location.href,
    page_title: document.title,
    page_path: location.pathname,
    setup_actions: setupActions,
    status_counts: counts,
    captured_status_counts: finalStatusCounts,
    selected_status: selectedStatus,
    page_total_count: Number.isFinite(pageTotalCount) ? pageTotalCount : null,
    visible_row_count: filteredRows.length,
    main_row_count: mainRowCount,
    captured_page_count: capturedPageCount,
    page_row_counts: pageRowCounts,
    is_complete: !pageTotalCount || mainRowCount >= pageTotalCount,
    incomplete_reason: pageTotalCount && mainRowCount < pageTotalCount ? (incompleteReason || "pagination_incomplete") : null,
    column_count: columnCount,
    headers,
    rows: filteredRows,
    scroll_target_count: scrollTargetCount,
    scroll_progress: scrollProgress,
    pagination_attempts: paginationAttempts,
    captured_at: new Date().toISOString()
  };
}

async function findNewLifecycleTab() {
  const activeTab = await getActiveTab();
  if (activeTab?.id && looksLikeNewLifecyclePage(activeTab.url || "")) return activeTab;

  const tabs = await chrome.tabs.query({
    url: [
      "https://agentseller.temu.com/*",
      "https://seller.kuajingmaihuo.com/*"
    ]
  });
  return tabs
    .filter((tab) => tab.id && looksLikeNewLifecyclePage(tab.url || ""))
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0] || null;
}

async function captureNewLifecyclePageRows() {
  const tab = await findNewLifecycleTab();
  if (!tab?.id) {
    throw new Error("未找到上新生命周期页面标签页，请先打开上新生命周期页并选择链接状态。");
  }

  const [result] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: scrapeNewLifecyclePageTable
  });

  const pageCapture = result?.result;
  if (!pageCapture?.ok) {
    throw new Error("上新生命周期页面没有读取到可保存的表格行，请确认当前链接状态的数据已加载完成。");
  }

  return {
    ...pageCapture,
    module: "new-lifecycle",
    page_path: new URL(pageCapture.page_url).pathname
  };
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

function filenameFromContentDisposition(value) {
  const header = String(value || "");
  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (utf8Match) return decodeURIComponent(utf8Match[1]);
  const plainMatch = /filename="?([^";]+)"?/i.exec(header);
  return plainMatch ? plainMatch[1] : null;
}

function searchDownloads(query = {}) {
  return new Promise((resolve, reject) => {
    if (!chrome.downloads?.search) {
      reject(new Error("Chrome downloads permission is unavailable. Reload the extension after manifest update."));
      return;
    }
    chrome.downloads.search(query, (items) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(items || []);
    });
  });
}

async function findLatestProductListingDownload() {
  const items = await searchDownloads({
    limit: 20,
    orderBy: ["-startTime"]
  });
  const productListingName = "\u5546\u54c1\u57fa\u7840\u4fe1\u606f";
  return items.find((item) => {
    const filename = String(item.filename || "");
    const lowerFilename = filename.toLowerCase();
    return item.state === "complete" &&
      item.exists !== false &&
      lowerFilename.endsWith(".xlsx") &&
      filename.includes(productListingName);
  }) || null;
}

async function waitForProductListingDownload(startedAfterMs, timeoutMs = 600000) {
  const productListingName = "\u5546\u54c1\u57fa\u7840\u4fe1\u606f";
  const deadline = Date.now() + timeoutMs;
  const minStartedAt = startedAfterMs - 5000;

  while (Date.now() < deadline) {
    const items = await searchDownloads({
      limit: 30,
      orderBy: ["-startTime"]
    });
    const matchingItems = items.filter((item) => {
      const filename = String(item.filename || "");
      const startTime = Date.parse(item.startTime || "");
      return filename.includes(productListingName) &&
        Number.isFinite(startTime) &&
        startTime >= minStartedAt;
    });

    const interrupted = matchingItems.find((item) => item.state === "interrupted");
    if (interrupted) {
      throw new Error(`\u5546\u54c1\u5217\u8868\u4e0b\u8f7d\u5931\u8d25: ${interrupted.error || "download interrupted"}`);
    }

    const completed = matchingItems.find((item) =>
      item.state === "complete" &&
      item.exists !== false &&
      String(item.filename || "").toLowerCase().endsWith(".xlsx")
    );
    if (completed) return completed;

    await sleep(1000);
  }

  throw new Error("\u5df2\u70b9\u51fb\u5546\u54c1\u5217\u8868\u5bfc\u51fa\uff0c\u4f46\u5728 10 \u5206\u949f\u5185\u6ca1\u6709\u68c0\u6d4b\u5230\u201c\u5546\u54c1\u57fa\u7840\u4fe1\u606f.xlsx\u201d\u4e0b\u8f7d\u5b8c\u6210\u3002\u5982\u679c\u9875\u9762\u8fd8\u5361\u5728 0%\uff0c\u8bf7\u5148\u7b49\u9875\u9762\u5bfc\u51fa\u7ed3\u675f\u6216\u70b9\u53d6\u6d88\u540e\u91cd\u8bd5\u3002");
}

async function triggerProductListingDownloadInPage() {
  const sleepInPage = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const normalizeText = (value) => String(value || "").replace(/\s+/g, " ").trim();
  const downloadText = "\u4e0b\u8f7d\u67e5\u8be2\u7ed3\u679c";
  const exportText = "\u5bfc\u51fa";
  try {

  const isVisible = (element) => {
    if (!element || !(element instanceof Element)) return false;
    const style = window.getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.display !== "none" &&
      style.visibility !== "hidden" &&
      Number(style.opacity || "1") > 0 &&
      rect.width > 0 &&
      rect.height > 0;
  };

  const clickableFor = (element) => element?.closest?.("button,a,[role='button']") || element;

  const findTextElement = (text, root = document) => {
    const selector = "button,a,[role='button'],span,div";
    const candidates = [...root.querySelectorAll(selector)]
      .filter(isVisible)
      .map((element) => {
        const elementText = normalizeText(element.innerText || element.textContent);
        return { element, elementText };
      })
      .filter(({ elementText }) => elementText && elementText.includes(text) && elementText.length <= 120);

    const exact = candidates.find(({ elementText }) => elementText === text);
    if (exact) return clickableFor(exact.element);

    const buttonLike = candidates.find(({ element }) => {
      const clickable = clickableFor(element);
      return clickable?.matches?.("button,a,[role='button']");
    });
    return buttonLike ? clickableFor(buttonLike.element) : clickableFor(candidates[0]?.element);
  };

  const waitFor = async (getter, timeoutMs, label) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const value = getter();
      if (value) return value;
      await sleepInPage(200);
    }
    throw new Error(`Timeout waiting for ${label}.`);
  };

  const clickElement = async (element) => {
    element.scrollIntoView({ block: "center", inline: "center" });
    await sleepInPage(100);
    element.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, cancelable: true, view: window }));
    element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
    element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
    element.click();
  };

  const findDialogRoot = () => {
    const roots = [
      ...document.querySelectorAll("[role='dialog'], .modal, .ant-modal, .semi-modal, .PP_popover, .popup, .dialog"),
      ...document.querySelectorAll("div")
    ];
    const candidates = roots
      .filter(isVisible)
      .map((element) => ({ element, text: normalizeText(element.innerText || element.textContent) }))
      .filter(({ text }) =>
        (text.includes(downloadText) || text.includes("\u5171\u67e5\u8be2\u5230")) &&
        text.includes(exportText)
      )
      .sort((a, b) => a.text.length - b.text.length);
    return candidates[0]?.element || null;
  };

  const downloadButton = await waitFor(() => findTextElement(downloadText), 8000, downloadText);
  const downloadButtonText = normalizeText(downloadButton.innerText || downloadButton.textContent);
  await clickElement(downloadButton);

  const dialogRoot = await waitFor(findDialogRoot, 10000, "product listing download dialog");
  const checkboxes = [...dialogRoot.querySelectorAll("input[type='checkbox']")];
  let checkedCount = 0;
  for (const checkbox of checkboxes) {
    if (!checkbox.checked) {
      const label = checkbox.closest("label") || dialogRoot.querySelector(`label[for='${CSS.escape(checkbox.id || "")}']`);
      await clickElement(label || checkbox);
      await sleepInPage(50);
    }
    if (checkbox.checked) checkedCount += 1;
  }

  const findExportButton = () => {
    const buttons = [...dialogRoot.querySelectorAll("button,[role='button']")].filter(isVisible);
    const exactButton = buttons.find((button) => normalizeText(button.innerText || button.textContent) === exportText);
    if (exactButton) return exactButton;
    const containsButton = buttons.find((button) => normalizeText(button.innerText || button.textContent).includes(exportText));
    if (containsButton) return containsButton;
    return findTextElement(exportText, dialogRoot);
  };

  const exportButton = await waitFor(findExportButton, 10000, exportText);
  const exportButtonText = normalizeText(exportButton.innerText || exportButton.textContent);
  await clickElement(exportButton);
  await sleepInPage(1000);

  const pageTextAfterExport = normalizeText(document.body?.innerText || "");
  const exportLoadingVisible = pageTextAfterExport.includes("\u4e0b\u8f7d\u4e2d") ||
    pageTextAfterExport.includes("\u8bf7\u7a0d\u540e") ||
    /(?:^|\s)\d+%\s/.test(pageTextAfterExport);

  return {
    ok: true,
    download_button_text: downloadButtonText,
    export_button_text: exportButtonText,
    checkbox_count: checkboxes.length,
    checked_count: checkedCount,
    export_loading_visible: exportLoadingVisible
  };
  } catch (error) {
    const bodyText = normalizeText(document.body?.innerText || "");
    const visibleButtons = [...document.querySelectorAll("button,[role='button'],a")]
      .filter((element) => {
        const style = window.getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return style.display !== "none" &&
          style.visibility !== "hidden" &&
          rect.width > 0 &&
          rect.height > 0;
      })
      .map((element) => normalizeText(element.innerText || element.textContent))
      .filter(Boolean)
      .slice(0, 30);

    return {
      ok: false,
      error: error?.message || String(error),
      page_url: location.href,
      page_title: document.title,
      has_download_text: bodyText.includes(downloadText),
      has_export_text: bodyText.includes(exportText),
      visible_buttons: visibleButtons,
      body_text_sample: bodyText.slice(0, 600)
    };
  }
}

async function triggerProductListingDownloadFromPage() {
  const tab = await findProductListingTab();
  if (!tab?.id) {
    throw new Error("\u672a\u627e\u5230\u5546\u54c1\u5217\u8868\u9875\u9762\u6807\u7b7e\u9875\uff0c\u8bf7\u5148\u6253\u5f00 Temu \u5546\u54c1\u5217\u8868\u9875\u3002");
  }

  const [result] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: triggerProductListingDownloadInPage
  });
  const pageResult = result?.result;
  if (!pageResult?.ok) {
    throw new Error(pageResult?.error || "\u5546\u54c1\u5217\u8868\u9875\u9762\u81ea\u52a8\u4e0b\u8f7d\u6ca1\u6709\u6210\u529f\u6267\u884c\u3002");
  }
  return { ...pageResult, tabId: tab.id, pageUrl: tab.url || null };
}

async function collectProductListingDownloadedFile(downloadItem, options = {}, mallId = null) {
  const batchId = options.batchId || crypto.randomUUID();
  const ingestResult = await sendToLocal("/ingest/product-listing-export-file", {
    batch_id: batchId,
    region_code: REGION_CODE,
    mall_id: mallId,
    stat_date: options.statDate || options.startDate || isoDate(),
    requested_granularity: "DOWNLOAD_EXPORT_FILE",
    download_id: downloadItem.id,
    file_path: downloadItem.filename,
    filename: downloadItem.filename?.split(/[\\/]/).pop() || null,
    url: downloadItem.url || null,
    final_url: downloadItem.finalUrl || null,
    mime: downloadItem.mime || null,
    start_time: downloadItem.startTime || null,
    end_time: downloadItem.endTime || null,
    file_size: downloadItem.fileSize || null
  });

  return {
    ok: true,
    module: "product-listing-export-file",
    batch_id: batchId,
    download_id: downloadItem.id,
    file_path: downloadItem.filename,
    ingestResult
  };
}

async function collectProductListingExport(exportRequest, options = {}, mallId = null) {
  const batchId = options.batchId || crypto.randomUUID();
  const method = String(exportRequest.method || "POST").toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD";
  const headers = {
    mallId: mallId || ""
  };
  if (hasBody) headers["content-type"] = "application/json";
  const response = await fetch(exportRequest.url, {
    method,
    headers,
    body: hasBody ? JSON.stringify(exportRequest.requestBody || {}) : undefined,
    credentials: "include"
  });
  const contentType = response.headers.get("content-type") || "";
  const contentDisposition = response.headers.get("content-disposition") || "";
  const arrayBuffer = await response.arrayBuffer();
  if (!response.ok) {
    const text = new TextDecoder("utf-8").decode(arrayBuffer);
    throw new Error(`商品列表下载接口返回 ${response.status}: ${text.slice(0, 500)}`);
  }

  const ingestResult = await sendToLocal("/ingest/product-listing-export", {
    batch_id: batchId,
    api_url: exportRequest.url,
    region_code: REGION_CODE,
    mall_id: mallId,
    stat_date: options.statDate || options.startDate || isoDate(),
    request_mode: exportRequest.request_mode,
    request_method: method,
    captured_request_at: exportRequest.capturedAt,
    captured_page_url: exportRequest.pageUrl,
    requested_granularity: "DOWNLOAD_EXPORT",
    request_body: exportRequest.requestBody,
    content_type: contentType,
    content_disposition: contentDisposition,
    filename: filenameFromContentDisposition(contentDisposition),
    content_base64: arrayBufferToBase64(arrayBuffer)
  });

  return {
    ok: true,
    module: "product-listing-export",
    batch_id: batchId,
    api_url: exportRequest.url,
    captured_request_at: exportRequest.capturedAt,
    ingestResult
  };
}

function applyProductListingPaging(baseBody, pageNo, pageSize) {
  const body = { ...baseBody };
  const appliedFields = [];

  const pagePairs = [
    ["pageNum", pageNo],
    ["pageNo", pageNo],
    ["pageNumber", pageNo],
    ["page_number", pageNo],
    ["page", pageNo],
    ["current", pageNo]
  ];
  const sizePairs = [
    ["pageSize", pageSize],
    ["page_size", pageSize],
    ["size", pageSize],
    ["limit", pageSize]
  ];

  let pageApplied = false;
  for (const [key, value] of pagePairs) {
    if (hasOwn(body, key)) {
      body[key] = value;
      appliedFields.push(key);
      pageApplied = true;
    }
  }
  if (!pageApplied) {
    body.pageNum = pageNo;
    appliedFields.push("pageNum");
  }

  let sizeApplied = false;
  for (const [key, value] of sizePairs) {
    if (hasOwn(body, key)) {
      body[key] = value;
      appliedFields.push(key);
      sizeApplied = true;
    }
  }
  if (!sizeApplied) {
    body.pageSize = pageSize;
    appliedFields.push("pageSize");
  }

  if (hasOwn(body, "offset")) {
    body.offset = (pageNo - 1) * pageSize;
    appliedFields.push("offset");
  }

  return { body, appliedFields };
}

async function collectProductListing(options = {}) {
  const tab = await getActiveTab();
  const mallId = await getMallIdFromTab(tab.id);
  const statDate = options.statDate || options.startDate || isoDate();
  const batchId = crypto.randomUUID();
  {
    const autoDownloadStartedAt = Date.now();
    try {
      const autoDownloadResult = await triggerProductListingDownloadFromPage();
      const downloadedFile = await waitForProductListingDownload(autoDownloadStartedAt);
      const result = await collectProductListingDownloadedFile(downloadedFile, { ...options, batchId }, mallId);
      return {
        ...result,
        auto_download_used: true,
        auto_download_result: autoDownloadResult
      };
    } catch (error) {
      throw new Error(`\u5546\u54c1\u5217\u8868\u81ea\u52a8\u4e0b\u8f7d\u5e76\u4fdd\u5b58\u5931\u8d25\uff1a${error.message}`);
    }
  }
  const captured = await getProductListingCapturedRequest();
  const reportRequest = captured.request;
  const exportRequest = captured.export_request;
  const ingested = [];
  const failed = [];

  let autoDownloadResult = null;
  let autoDownloadError = null;
  const autoDownloadStartedAt = Date.now();
  try {
    autoDownloadResult = await triggerProductListingDownloadFromPage();
    const downloadedFile = await waitForProductListingDownload(autoDownloadStartedAt);
    const result = await collectProductListingDownloadedFile(downloadedFile, { ...options, batchId }, mallId);
    return {
      ...result,
      auto_download_used: true,
      auto_download_result: autoDownloadResult
    };
  } catch (error) {
    autoDownloadError = error;
  }

  const downloadedFile = !autoDownloadError ? await findLatestProductListingDownload() : null;
  if (downloadedFile) {
    const result = await collectProductListingDownloadedFile(downloadedFile, { ...options, batchId }, mallId);
    return {
      ...result,
      auto_download_used: false,
      auto_download_error: autoDownloadError?.message || null
    };
  }

  const downloadOnlyMessage = captured.request?.request_mode === "encrypted_payload"
    ? "\u5546\u54c1\u5217\u8868\u5f53\u524d\u6355\u83b7\u5230\u7684\u662f\u52a0\u5bc6\u5217\u8868\u63a5\u53e3\uff0c\u5df2\u5173\u95ed\u9875\u9762\u6eda\u52a8\u515c\u5e95\u3002\u8bf7\u5148\u624b\u52a8\u5b8c\u6210\u201c\u4e0b\u8f7d\u67e5\u8be2\u7ed3\u679c -> \u5bfc\u51fa\u201d\uff0c\u786e\u8ba4 Chrome \u5df2\u4e0b\u8f7d\u201c\u5546\u54c1\u57fa\u7840\u4fe1\u606f.xlsx\u201d\uff0c\u518d\u70b9\u63d2\u4ef6\u5546\u54c1\u5217\u8868\u4fdd\u5b58\u6309\u94ae\u3002"
    : "\u672a\u627e\u5230\u6700\u8fd1\u5b8c\u6210\u7684\u201c\u5546\u54c1\u57fa\u7840\u4fe1\u606f.xlsx\u201d\u4e0b\u8f7d\u6587\u4ef6\u3002\u8bf7\u5148\u624b\u52a8\u5b8c\u6210\u201c\u4e0b\u8f7d\u67e5\u8be2\u7ed3\u679c -> \u5bfc\u51fa\u201d\uff0c\u518d\u70b9\u63d2\u4ef6\u5546\u54c1\u5217\u8868\u4fdd\u5b58\u6309\u94ae\u3002";
  throw new Error(`${autoDownloadError ? `\u81ea\u52a8\u4e0b\u8f7d\u5931\u8d25\uff1a${autoDownloadError.message}\u3002` : ""}${downloadOnlyMessage}`);

  if (!reportRequest) {
    throw new Error("未捕获到商品列表接口。请先打开商品列表页面，选择筛选条件并点击页面查询。");
  }
  if (reportRequest.request_mode === "encrypted_payload") {
    const pageCapture = await captureProductListingPageRows();
    const ingestResult = await sendToLocal("/ingest/product-listing", {
      batch_id: batchId,
      api_url: reportRequest.url,
      region_code: REGION_CODE,
      mall_id: mallId,
      stat_date: statDate,
      request_mode: "page_dom_table",
      auto_paging_supported: true,
      captured_request_at: reportRequest.capturedAt,
      captured_page_url: reportRequest.pageUrl,
      requested_granularity: "PAGE_RENDERED_SNAPSHOT",
      request_body: reportRequest.requestBody,
      response_body: pageCapture
    });

    return {
      ok: true,
      module: "product-listing",
      batch_id: batchId,
      mallId,
      region_code: REGION_CODE,
      stat_date: statDate,
      fallback_used: "page_dom_table",
      captured_request_at: reportRequest.capturedAt,
      api_url: reportRequest.url,
      pages: pageCapture.captured_page_count ?? 1,
      ingested: [{ pageNo: null, rowCount: pageCapture.visible_row_count, ingestResult }],
      failed: []
    };
  }

  const pageSize = Number(
    options.productListingPageSize ||
    options.pageSize ||
    reportRequest.requestBody?.pageSize ||
    reportRequest.requestBody?.page_size ||
    reportRequest.requestBody?.size ||
    reportRequest.requestBody?.limit ||
    50
  );
  const maxPages = options.collectAll === false ? Number(options.maxPages || 1) : 999;

  for (let pageNo = 1; pageNo <= maxPages; pageNo += 1) {
    try {
      const pagedBody = applyProductListingPaging(reportRequest.requestBody, pageNo, pageSize);
      const responseBody = await temuPostWithBusinessRetry(reportRequest.url, pagedBody.body, mallId);
      const rows = getResponseListRows(responseBody);
      const ingestResult = await sendToLocal("/ingest/product-listing", {
        batch_id: batchId,
        api_url: reportRequest.url,
        region_code: REGION_CODE,
        mall_id: mallId,
        stat_date: statDate,
        request_mode: reportRequest.request_mode,
        auto_paging_supported: true,
        captured_request_at: reportRequest.capturedAt,
        captured_page_url: reportRequest.pageUrl,
        requested_granularity: "SNAPSHOT",
        page_no: pageNo,
        page_size: pageSize,
        page_fields_applied: pagedBody.appliedFields,
        request_body: pagedBody.body,
        response_body: responseBody
      });

      ingested.push({ pageNo, rowCount: rows.length, ingestResult });
      const total = getTotalCount(responseBody);
      if (total && pageNo * pageSize >= total) break;
      if (!total && rows.length < pageSize) break;
      await sleep(350);
    } catch (error) {
      failed.push({ pageNo, apiUrl: reportRequest.url, error: error.message });
      break;
    }
  }

  if (ingested.length === 0 && failed.length > 0) {
    throw new Error(
      `商品列表采集失败：${failed
        .map((item) => `第${item.pageNo}页 ${item.error}`)
        .join("; ")}`
    );
  }

  return {
    ok: failed.length === 0,
    module: "product-listing",
    batch_id: batchId,
    mallId,
    region_code: REGION_CODE,
    stat_date: statDate,
    captured_request_at: reportRequest.capturedAt,
    api_url: reportRequest.url,
    pages: ingested.length,
    ingested,
    failed
  };
}

async function getStoreTrafficCapturedRequests(options = {}) {
  const selectedRegions = selectedRegionCodes(options);
  const data = await chrome.storage.local.get({ [STORE_TRAFFIC_CAPTURE_KEY]: {} });
  const store = data[STORE_TRAFFIC_CAPTURE_KEY] ?? {};
  const requests = {};
  const missing = [];

  for (const regionCode of selectedRegions) {
    if (store[regionCode]) {
      requests[regionCode] = decorateStoreTrafficRequest(store[regionCode]);
    } else {
      missing.push(regionCode);
    }
  }

  return {
    ok: missing.length === 0,
    module: "store-traffic",
    regions: selectedRegions,
    requests,
    missing
  };
}

function getPageNumberField(requestBody) {
  if (Object.prototype.hasOwnProperty.call(requestBody, "pageNum")) return "pageNum";
  if (Object.prototype.hasOwnProperty.call(requestBody, "pageNo")) return "pageNo";
  return "pageNum";
}

function isEncryptedPayloadRequest(requestBody) {
  return Boolean(
    requestBody &&
    typeof requestBody === "object" &&
    typeof requestBody.data === "string" &&
    typeof requestBody.sign === "string" &&
    (typeof requestBody.timestamp === "string" || typeof requestBody.timestamp === "number")
  );
}

function decorateStoreTrafficRequest(capturedRequest) {
  const encryptedPayload = isEncryptedPayloadRequest(capturedRequest?.requestBody);
  return {
    ...capturedRequest,
    request_mode: encryptedPayload ? "encrypted_payload" : "plain_json",
    date_override_supported: !encryptedPayload,
    auto_paging_supported: !encryptedPayload
  };
}

function storeTrafficPagePrefix(regionCode) {
  return `${REGIONS[regionCode]}/main/mall-flux-analysis-full`;
}

async function findStoreTrafficTab(regionCode) {
  const prefix = storeTrafficPagePrefix(regionCode);
  const tabs = await chrome.tabs.query({ url: `${prefix}*` });
  return tabs
    .filter((tab) => tab.id && tab.url?.startsWith(prefix))
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0] || null;
}

async function scrapeStoreTrafficPageTable(regionCode) {
  const normalizeText = (value) => String(value || "").replace(/\s+/g, " ").trim();
  const storeTrafficDailyHeaders = [
    "日期",
    "总浏览量",
    "总访客数",
    "总支付买家数",
    "总支付转化率",
    "总支付件数",
    "商品浏览量",
    "商品访客数",
    "商详支付买家数",
    "商详支付转化率",
    "店铺页浏览量",
    "店铺页面访客数",
    "店铺页支付买家数",
    "店铺页支付转化率"
  ];
  const toRow = (headers, cells) => {
    const row = {};
    cells.forEach((cell, index) => {
      const key = headers[index] || `col_${index + 1}`;
      if (key) row[key] = cell;
    });
    return row;
  };

  const sleepInPage = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const getPageTotalCount = () => {
    const pageText = normalizeText(document.body?.innerText || "");
    const totalMatch =
      pageText.match(/共\s*(\d+)\s*条/) ||
      pageText.match(/总计\s*(\d+)\s*条/) ||
      pageText.match(/(\d+)\s*条/);
    return totalMatch ? Number(totalMatch[1]) : null;
  };

  const readCurrentTable = () => {
    const tableCandidates = [...document.querySelectorAll("table")]
      .map((table, tableIndex) => {
        const headers = [...table.querySelectorAll("thead th")]
          .map((cell) => normalizeText(cell.innerText || cell.textContent))
          .filter(Boolean);
        const rows = [...table.querySelectorAll("tbody tr")]
          .map((tr) => [...tr.querySelectorAll("td")]
            .map((cell) => normalizeText(cell.innerText || cell.textContent)))
          .filter((cells) => cells.some(Boolean));
        return {
          tableIndex,
          headers,
          rows,
          rowCount: rows.length,
          columnCount: Math.max(headers.length, ...rows.map((row) => row.length), 0)
        };
      })
      .filter((table) => table.rowCount > 0 && table.columnCount > 1)
      .sort((a, b) => (b.rowCount * b.columnCount) - (a.rowCount * a.columnCount));

    let selected = tableCandidates[0] || null;

    if (!selected) {
      const roleRows = [...document.querySelectorAll('[role="row"]')]
        .map((row) => [...row.querySelectorAll('[role="cell"], [role="gridcell"], [role="columnheader"]')]
          .map((cell) => normalizeText(cell.innerText || cell.textContent)))
        .filter((cells) => cells.length > 1 && cells.some(Boolean));
      if (roleRows.length > 1) {
        const first = roleRows[0];
        const hasHeader = first.some((cell) => /商品|日期|访客|浏览|支付|转化|流量|曝光|点击|成交|销售/.test(cell));
        selected = {
          tableIndex: -1,
          headers: hasHeader ? first : [],
          rows: hasHeader ? roleRows.slice(1) : roleRows,
          rowCount: hasHeader ? roleRows.length - 1 : roleRows.length,
          columnCount: Math.max(...roleRows.map((row) => row.length), 0)
        };
      }
    }

    return {
      headers: selected?.headers || [],
      rows: selected?.rows || [],
      columnCount: selected?.columnCount || 0
    };
  };

  const isDisabled = (element) => {
    if (!element) return true;
    const disabledNode = element.closest("[disabled], [aria-disabled='true']");
    const classText = String(element.className || "");
    const parentClassText = String(element.parentElement?.className || "");
    return Boolean(
      disabledNode ||
      /disabled|disable/.test(classText) ||
      /disabled|disable/.test(parentClassText)
    );
  };

  const findNextControl = () => {
    const selectors = [
      ".ant-pagination-next:not(.ant-pagination-disabled) button",
      ".ant-pagination-next:not(.ant-pagination-disabled)",
      ".arco-pagination-item-next:not(.arco-pagination-item-disabled)",
      ".semi-page-next:not(.semi-page-disabled)",
      "li[title='下一页']:not(.ant-pagination-disabled)",
      "button[aria-label*='下一']:not([disabled])",
      "button[aria-label*='Next']:not([disabled])",
      "[aria-label*='下一页']",
      "[aria-label*='Next Page']"
    ];

    for (const selector of selectors) {
      const element = document.querySelector(selector);
      if (element && !isDisabled(element)) return element;
    }

    const candidates = [...document.querySelectorAll("button, li, a, [role='button']")];
    return candidates.find((element) => {
      if (isDisabled(element)) return false;
      const text = normalizeText([
        element.innerText,
        element.textContent,
        element.getAttribute("aria-label"),
        element.getAttribute("title")
      ].filter(Boolean).join(" "));
      return /下一页|下一|Next Page|Next|›|»|>/.test(text);
    }) || null;
  };

  const tableSignature = () => {
    const current = readCurrentTable();
    return current.rows.slice(0, 3).map((row) => row.join("|")).join("\n");
  };

  const waitForTableChange = async (previousSignature) => {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await sleepInPage(200);
      const currentSignature = tableSignature();
      if (currentSignature && currentSignature !== previousSignature) return true;
    }
    return false;
  };

  const seen = new Set();
  const allRows = [];
  const pageSizes = [];
  let headers = [];
  let columnCount = 0;
  let incompleteReason = null;
  const pageTotalCount = getPageTotalCount();
  const maxPageTurns = pageTotalCount ? Math.ceil(pageTotalCount / 1) : 20;

  for (let pageIndex = 1; pageIndex <= Math.min(maxPageTurns, 50); pageIndex += 1) {
    const current = readCurrentTable();
    if (current.headers.length > headers.length) headers = current.headers;
    columnCount = Math.max(columnCount, current.columnCount);
    pageSizes.push(current.rows.length);

    for (const cells of current.rows) {
      const activeHeaders = headers.length === cells.length
        ? headers
        : cells.length === storeTrafficDailyHeaders.length
          ? storeTrafficDailyHeaders
          : headers;
      const key = cells.join("\u001f");
      if (!seen.has(key)) {
        seen.add(key);
        allRows.push({
          cells,
          values: toRow(activeHeaders, cells)
        });
      }
    }

    if (pageTotalCount && allRows.length >= pageTotalCount) break;

    const nextControl = findNextControl();
    if (!nextControl) {
      incompleteReason = pageTotalCount && allRows.length < pageTotalCount
        ? "next_control_not_found"
        : null;
      break;
    }

    const before = tableSignature();
    nextControl.scrollIntoView({ block: "center", inline: "center" });
    nextControl.click();
    const changed = await waitForTableChange(before);
    if (!changed) {
      incompleteReason = "next_page_click_no_table_change";
      break;
    }
  }

  const finalHeaders = headers.length === columnCount
    ? headers
    : columnCount === storeTrafficDailyHeaders.length
      ? storeTrafficDailyHeaders
      : headers;
  const finalRows = finalHeaders === headers
    ? allRows
    : allRows.map((row) => ({
        ...row,
        values: toRow(finalHeaders, row.cells)
      }));

  return {
    ok: allRows.length > 0,
    module: "store-traffic",
    capture_mode: "page_dom_table",
    region_code: regionCode,
    page_url: location.href,
    page_title: document.title,
    page_total_count: Number.isFinite(pageTotalCount) ? pageTotalCount : null,
    visible_row_count: allRows.length,
    captured_page_count: pageSizes.length,
    page_row_counts: pageSizes,
    is_complete: !pageTotalCount || allRows.length >= pageTotalCount,
    incomplete_reason: incompleteReason,
    column_count: columnCount,
    headers: finalHeaders,
    rows: finalRows,
    captured_at: new Date().toISOString()
  };
}

async function captureStoreTrafficPageRows(regionCode) {
  const tab = await findStoreTrafficTab(regionCode);
  if (!tab?.id) {
    throw new Error(`未找到 ${regionCode} 店铺流量页面标签页，请先打开对应区域页面并完成筛选查询。`);
  }

  const [result] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: scrapeStoreTrafficPageTable,
    args: [regionCode]
  });

  const pageCapture = result?.result;
  if (!pageCapture?.ok) {
    throw new Error(`${regionCode} 页面没有读取到可保存的店铺流量表格行，请确认筛选结果已加载完成。`);
  }
  return pageCapture;
}

async function findAdPromotionTab() {
  const activeTab = await getActiveTab();
  if (activeTab.url?.startsWith(`${AD_PROMOTION_HOST}/`)) return activeTab;

  const tabs = await chrome.tabs.query({ url: `${AD_PROMOTION_HOST}/*` });
  return tabs
    .filter((tab) => tab.id && tab.url?.startsWith(`${AD_PROMOTION_HOST}/`))
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0] || null;
}

async function scrapeAdPromotionPageTable() {
  const normalizeText = (value) => String(value || "").replace(/\s+/g, " ").trim();
  const sleepInPage = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const toRow = (headers, cells) => {
    const row = {};
    cells.forEach((cell, index) => {
      const key = headers[index] || `col_${index + 1}`;
      if (key) row[key] = cell;
    });
    return row;
  };

  const getPageTotalCount = () => {
    const pageText = normalizeText(document.body?.innerText || "");
    const totalMatch =
      pageText.match(/共\s*(\d+)\s*条/) ||
      pageText.match(/总计\s*(\d+)\s*条/) ||
      pageText.match(/(\d+)\s*条/);
    return totalMatch ? Number(totalMatch[1]) : null;
  };

  const readCurrentTable = () => {
    const tableCandidates = [...document.querySelectorAll("table")]
      .map((table, tableIndex) => {
        const headers = [...table.querySelectorAll("thead th")]
          .map((cell) => normalizeText(cell.innerText || cell.textContent))
          .filter(Boolean);
        const rows = [...table.querySelectorAll("tbody tr")]
          .map((tr) => [...tr.querySelectorAll("td")]
            .map((cell) => normalizeText(cell.innerText || cell.textContent)))
          .filter((cells) => cells.some(Boolean));
        return {
          tableIndex,
          headers,
          rows,
          rowCount: rows.length,
          columnCount: Math.max(headers.length, ...rows.map((row) => row.length), 0)
        };
      })
      .filter((table) => table.rowCount > 0 && table.columnCount > 1)
      .sort((a, b) => (b.rowCount * b.columnCount) - (a.rowCount * a.columnCount));

    let selected = tableCandidates[0] || null;

    if (!selected) {
      const roleRows = [...document.querySelectorAll('[role="row"]')]
        .map((row) => [...row.querySelectorAll('[role="cell"], [role="gridcell"], [role="columnheader"]')]
          .map((cell) => normalizeText(cell.innerText || cell.textContent)))
        .filter((cells) => cells.length > 1 && cells.some(Boolean));
      if (roleRows.length > 1) {
        const first = roleRows[0];
        const hasHeader = first.some((cell) => /日期|商品|推广|花费|曝光|点击|转化|ROAS|订单|销售|加购/.test(cell));
        selected = {
          tableIndex: -1,
          headers: hasHeader ? first : [],
          rows: hasHeader ? roleRows.slice(1) : roleRows,
          rowCount: hasHeader ? roleRows.length - 1 : roleRows.length,
          columnCount: Math.max(...roleRows.map((row) => row.length), 0)
        };
      }
    }

    return {
      headers: selected?.headers || [],
      rows: selected?.rows || [],
      columnCount: selected?.columnCount || 0
    };
  };

  const isDisabled = (element) => {
    if (!element) return true;
    const disabledNode = element.closest("[disabled], [aria-disabled='true']");
    const classText = String(element.className || "");
    const parentClassText = String(element.parentElement?.className || "");
    return Boolean(
      disabledNode ||
      /disabled|disable/.test(classText) ||
      /disabled|disable/.test(parentClassText)
    );
  };

  const findNextControl = () => {
    const selectors = [
      ".ant-pagination-next:not(.ant-pagination-disabled) button",
      ".ant-pagination-next:not(.ant-pagination-disabled)",
      ".arco-pagination-item-next:not(.arco-pagination-item-disabled)",
      ".semi-page-next:not(.semi-page-disabled)",
      "li[title='下一页']:not(.ant-pagination-disabled)",
      "button[aria-label*='下一']:not([disabled])",
      "button[aria-label*='Next']:not([disabled])",
      "[aria-label*='下一页']",
      "[aria-label*='Next Page']"
    ];

    for (const selector of selectors) {
      const element = document.querySelector(selector);
      if (element && !isDisabled(element)) return element;
    }

    const candidates = [...document.querySelectorAll("button, li, a, [role='button']")];
    return candidates.find((element) => {
      if (isDisabled(element)) return false;
      const text = normalizeText([
        element.innerText,
        element.textContent,
        element.getAttribute("aria-label"),
        element.getAttribute("title")
      ].filter(Boolean).join(" "));
      return /下一页|下一|Next Page|Next|›|»|>/.test(text);
    }) || null;
  };

  const tableSignature = () => {
    const current = readCurrentTable();
    return current.rows.slice(0, 3).map((row) => row.join("|")).join("\n");
  };

  const waitForTableChange = async (previousSignature) => {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await sleepInPage(200);
      const currentSignature = tableSignature();
      if (currentSignature && currentSignature !== previousSignature) return true;
    }
    return false;
  };

  const pageTotalCount = getPageTotalCount();
  const seen = new Set();
  const allRows = [];
  const pageSizes = [];
  let headers = [];
  let columnCount = 0;
  let incompleteReason = null;
  const maxPageTurns = pageTotalCount ? Math.ceil(pageTotalCount / 1) : 20;

  for (let pageIndex = 1; pageIndex <= Math.min(maxPageTurns, 50); pageIndex += 1) {
    const current = readCurrentTable();
    if (current.headers.length > headers.length) headers = current.headers;
    columnCount = Math.max(columnCount, current.columnCount);
    pageSizes.push(current.rows.length);

    for (const cells of current.rows) {
      const key = cells.join("\u001f");
      if (!seen.has(key)) {
        seen.add(key);
        allRows.push({
          cells,
          values: toRow(headers, cells)
        });
      }
    }

    if (pageTotalCount && allRows.length >= pageTotalCount) break;

    const nextControl = findNextControl();
    if (!nextControl) {
      incompleteReason = pageTotalCount && allRows.length < pageTotalCount
        ? "next_control_not_found"
        : null;
      break;
    }

    const before = tableSignature();
    nextControl.scrollIntoView({ block: "center", inline: "center" });
    nextControl.click();
    const changed = await waitForTableChange(before);
    if (!changed) {
      incompleteReason = "next_page_click_no_table_change";
      break;
    }
  }

  const url = new URL(location.href);

  return {
    ok: allRows.length > 0,
    module: "ad-promotion",
    capture_mode: "page_dom_table",
    region_code: "GLOBAL_NO_REGION",
    page_url: location.href,
    page_title: document.title,
    page_path: location.pathname,
    goods_id: url.searchParams.get("goods_id") || null,
    page_total_count: Number.isFinite(pageTotalCount) ? pageTotalCount : null,
    visible_row_count: allRows.length,
    captured_page_count: pageSizes.length,
    page_row_counts: pageSizes,
    is_complete: !pageTotalCount || allRows.length >= pageTotalCount,
    incomplete_reason: incompleteReason,
    column_count: columnCount,
    headers,
    rows: allRows,
    captured_at: new Date().toISOString()
  };
}

async function captureAdPromotionPageRows() {
  throw new Error("推广页面明文采集已禁用。");
  const tab = await findAdPromotionTab();
  if (!tab?.id) {
    throw new Error("未找到 ads.temu.com 推广页面，请先打开 data-report.html 或 goods-report.html 并完成筛选查询。");
  }

  const [result] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: scrapeAdPromotionPageTable
  });

  const pageCapture = result?.result;
  if (!pageCapture?.ok) {
    throw new Error("推广页面没有读取到可保存的表格行，请确认筛选结果已加载完成。");
  }
  return pageCapture;
}

async function getAdPromotionCapturedRequest() {
  const data = await chrome.storage.local.get({
    [AD_PROMOTION_CAPTURE_KEY]: null,
    [AD_PROMOTION_STORE_CAPTURE_KEY]: null,
    [AD_PROMOTION_GOODS_CAPTURE_KEY]: null,
    [AD_PROMOTION_GOODS_GLOBAL_CAPTURE_KEY]: null,
    [AD_PROMOTION_GOODS_BID_CAPTURE_KEY]: null
  });
  const captured = data[AD_PROMOTION_CAPTURE_KEY];
  const storeCaptured = data[AD_PROMOTION_STORE_CAPTURE_KEY];
  const goodsCaptured = data[AD_PROMOTION_GOODS_CAPTURE_KEY];
  const goodsGlobalCaptured = data[AD_PROMOTION_GOODS_GLOBAL_CAPTURE_KEY];
  const goodsBidCaptured = data[AD_PROMOTION_GOODS_BID_CAPTURE_KEY];
  const decorate = (request) => {
    if (!request) return null;
    const isEncrypted = isEncryptedPayloadRequest(request.requestBody);
    const reportScope = adPromotionReportScope(request.pageUrl, request.requestBody, request.url);
    const reportSubtype = adPromotionReportSubtype(request.pageUrl, request.requestBody, request.url);
    const isPagedAdsReport = isAdPromotionAdsReportRequest(request.url);
    return {
      ...request,
      reportScope,
      reportSubtype,
      request_mode: isEncrypted ? "encrypted_payload" : "plain_json",
      date_override_supported: !isEncrypted,
      auto_paging_supported: !isEncrypted && isPagedAdsReport
    };
  };
  const latestRequest = decorate(captured);
  return {
    ok: Boolean(captured),
    module: "ad-promotion",
    request: latestRequest,
    store_report_request: decorate(storeCaptured),
    goods_report_request: decorate(goodsCaptured),
    goods_global_report_request: decorate(goodsGlobalCaptured),
    goods_bid_report_request: decorate(goodsBidCaptured)
  };
}

function defaultAdPromotionStoreReportRequest() {
  return {
    capturedAt: null,
    capturedBy: "built_in_template",
    module: "ad-promotion",
    reportScope: "STORE_REPORT",
    pageUrl: null,
    url: AD_PROMOTION_REPORT_URL,
    requestBody: {
      asc_order: true,
      columns_type: 19,
      end_ts: 0,
      last_end_ts: 0,
      last_start_ts: 0,
      need_query_last_cycle: true,
      query_type: 0,
      site_id: -1,
      sort_type: 0,
      source: 0,
      start_ts: 0,
      time_type: 24
    },
    request_mode: "plain_json",
    date_override_supported: true,
    auto_paging_supported: false
  };
}

function selectAdPromotionStoreReportRequest(captured) {
  if (captured?.store_report_request?.url?.includes("/reports/queryReports")) {
    return captured.store_report_request;
  }
  if (
    captured?.request?.url?.includes("/reports/queryReports") &&
    captured.request.reportScope !== "GOODS_REPORT"
  ) {
    return captured.request;
  }
  return defaultAdPromotionStoreReportRequest();
}

function selectAdPromotionGoodsReportRequest(captured, expectedSubtype = null) {
  const candidates = [
    captured?.goods_global_report_request,
    captured?.goods_bid_report_request,
    captured?.goods_report_request,
    captured?.request,
    captured?.store_report_request
  ].filter((request) =>
    request?.reportScope === "GOODS_REPORT" &&
    isAdPromotionAdsReportRequest(request.url)
  );

  if (!expectedSubtype) return candidates[0] ?? null;

  const exact = candidates.find((request) => request.reportSubtype === expectedSubtype);
  if (exact) return exact;

  if (expectedSubtype === "GOODS_BID_PROMOTION") {
    const likelyBid = candidates.find((request) => request.reportSubtype !== "GOODS_GLOBAL_PROMOTION");
    return likelyBid ? { ...likelyBid, requestedReportSubtype: expectedSubtype } : null;
  }

  return null;
}

async function collectAdPromotion(options = {}) {
  const mallId = await getMallIdFromTab((await getActiveTab()).id);
  const startDate = options.startDate || options.statDate || isoDate();
  const endDate = options.endDate || startDate;
  const statDate = startDate === endDate ? startDate : `${startDate}_${endDate}`;
  const batchId = crypto.randomUUID();
  const captured = await getAdPromotionCapturedRequest();

  if (!captured.request) {
    throw new Error("未捕获到推广报表接口。请先打开 ads.temu.com 推广报表页，选好筛选条件并点击页面查询。");
  }

  try {
    const requestBody = captured.request.date_override_supported
      ? applyAdPromotionDateOptions(captured.request.requestBody, startDate, endDate)
      : {
          body: captured.request.requestBody,
          appliedFields: []
        };
    const responseBody = await temuPostWithBusinessRetry(
      captured.request.url,
      requestBody.body,
      mallId
    );
    const isAdReportQuery = captured.request.url.includes("/reports/queryReports");
    if (!isAdReportQuery && !hasListLikeRows(responseBody)) {
      throw new Error(`捕获到的推广接口没有报表行：${captured.request.url}`);
    }
    const ingestResult = await sendToLocal("/ingest/ad-promotion", {
      batch_id: batchId,
      api_url: captured.request.url,
      region_code: REGION_CODE,
      mall_id: mallId,
      stat_date: statDate,
      request_mode: captured.request.request_mode,
      date_override_supported: captured.request.date_override_supported,
      auto_paging_supported: captured.request.auto_paging_supported,
      captured_request_at: captured.request.capturedAt,
      captured_page_url: captured.request.pageUrl,
      requested_start_date: startDate,
      requested_end_date: endDate,
      requested_granularity: captured.request.request_mode === "encrypted_payload"
        ? "CAPTURED_PAGE_QUERY"
        : "PAGE_REQUEST",
      date_fields_applied: requestBody.appliedFields,
      request_body: requestBody.body,
      response_body: responseBody
    });

    return {
      ok: true,
      module: "ad-promotion",
      batch_id: batchId,
      mallId,
      region_code: REGION_CODE,
      request_mode: captured.request.request_mode,
      captured_request_used: true,
      captured_request_at: captured.request.capturedAt,
      api_url: captured.request.url,
      ingestResult
    };
  } catch (error) {
    throw new Error(`推广接口采集失败：${error.message}`);
  }
}

async function collectAdPromotionWithTemplate(options = {}) {
  const mallId = await getMallIdFromTab((await getActiveTab()).id);
  const startDate = options.startDate || options.statDate || isoDate();
  const endDate = options.endDate || startDate;
  const statDate = startDate === endDate ? startDate : `${startDate}_${endDate}`;
  const batchId = crypto.randomUUID();
  const captured = await getAdPromotionCapturedRequest();
  const reportRequest = selectAdPromotionStoreReportRequest(captured);
  const requestBody = reportRequest.date_override_supported
    ? applyAdPromotionDateOptions(reportRequest.requestBody, startDate, endDate)
    : {
        body: reportRequest.requestBody,
        appliedFields: []
      };

  try {
    const responseBody = await temuPostWithBusinessRetry(
      reportRequest.url,
      requestBody.body,
      mallId
    );
    if (!reportRequest.url.includes("/reports/queryReports") && !hasListLikeRows(responseBody)) {
      throw new Error(`Captured ad API response has no report rows: ${reportRequest.url}`);
    }

    const ingestResult = await sendToLocal("/ingest/ad-promotion", {
      batch_id: batchId,
      api_url: reportRequest.url,
      region_code: REGION_CODE,
      mall_id: mallId,
      stat_date: statDate,
      report_scope: "STORE_REPORT",
      request_mode: reportRequest.request_mode,
      date_override_supported: reportRequest.date_override_supported,
      auto_paging_supported: reportRequest.auto_paging_supported,
      captured_request_at: reportRequest.capturedAt,
      captured_page_url: reportRequest.pageUrl,
      requested_start_date: startDate,
      requested_end_date: endDate,
      requested_granularity: reportRequest.request_mode === "encrypted_payload"
        ? "CAPTURED_PAGE_QUERY"
        : "STORE_REPORT_DAILY",
      date_fields_applied: requestBody.appliedFields,
      request_body: requestBody.body,
      response_body: responseBody
    });

    return {
      ok: true,
      module: "ad-promotion",
      batch_id: batchId,
      mallId,
      region_code: REGION_CODE,
      request_mode: reportRequest.request_mode,
      captured_request_used: Boolean(captured.request?.url?.includes("/reports/queryReports")),
      template_request_used: reportRequest.capturedBy === "built_in_template",
      captured_request_at: reportRequest.capturedAt,
      api_url: reportRequest.url,
      ingestResult
    };
  } catch (error) {
    throw new Error(`推广接口采集失败：${error.message}`);
  }
}

function applyAdPromotionGoodsOptions(baseBody, mapping) {
  const body = { ...baseBody };
  const appliedFields = [];
  const goodsId = Number.isFinite(Number(mapping.goods_id))
    ? Number(mapping.goods_id)
    : mapping.goods_id;

  if (hasOwn(body, "goods_id") || !hasOwn(body, "goodsId")) {
    body.goods_id = goodsId;
    appliedFields.push("goods_id");
  }
  if (hasOwn(body, "goodsId")) {
    body.goodsId = goodsId;
    appliedFields.push("goodsId");
  }
  if (Array.isArray(body.goods_ids)) {
    body.goods_ids = [goodsId];
    appliedFields.push("goods_ids");
  }
  if (Array.isArray(body.goodsIds)) {
    body.goodsIds = [goodsId];
    appliedFields.push("goodsIds");
  }
  if (hasOwn(body, "query_type")) {
    body.query_type = 1;
    appliedFields.push("query_type");
  }

  return {
    body,
    appliedFields
  };
}

async function collectAdPromotionGoodsReportDaily(options = {}) {
  const mallId = await getMallIdFromTab((await getActiveTab()).id);
  const startDate = options.startDate || options.statDate || isoDate();
  const endDate = options.endDate || startDate;
  const statDates = dateRange(startDate, endDate);
  const statDateRange = startDate === endDate ? startDate : `${startDate}_${endDate}`;
  const batchId = crypto.randomUUID();
  const spuIds = cleanIdList(options.spuIds ?? options.goodsIds);
  const expectedSubtype = options.reportSubtype ?? null;
  const captured = await getAdPromotionCapturedRequest();
  const reportRequest = selectAdPromotionGoodsReportRequest(captured, expectedSubtype);
  const reportSubtype = reportRequest?.requestedReportSubtype ?? reportRequest?.reportSubtype ?? expectedSubtype ?? "GOODS_REPORT";
  const ingested = [];
  const failed = [];

  if (!reportRequest) {
    throw new Error("No matching captured ad/ads_report request. Open the matching promotion goods tab, query once, then collect again.");
  }

  const isListReport = isAdPromotionAdsReportRequest(reportRequest.url) ||
    hasOwn(reportRequest.requestBody ?? {}, "page_number") ||
    hasOwn(reportRequest.requestBody ?? {}, "pageNumber");

  if (!isListReport) {
    throw new Error("Captured promotion request is not ad/ads_report. Query the promotion goods list page first.");
  }

  const pageSize = Number(
    options.pageSize ||
    reportRequest.requestBody?.page_size ||
    reportRequest.requestBody?.pageSize ||
    10
  );
  const maxPages = options.collectAll === false ? Number(options.maxPages || 1) : 999;

  for (const currentDate of statDates) {
    for (let pageNumber = 1; pageNumber <= maxPages; pageNumber += 1) {
      try {
        const datedBody = reportRequest.date_override_supported
          ? applyAdPromotionDateOptions(reportRequest.requestBody, currentDate, currentDate)
          : {
              body: { ...reportRequest.requestBody },
              appliedFields: []
            };
        const requestBody = { ...datedBody.body };
        if (hasOwn(requestBody, "page_number")) requestBody.page_number = pageNumber;
        if (hasOwn(requestBody, "pageNumber")) requestBody.pageNumber = pageNumber;
        if (hasOwn(requestBody, "page_size")) requestBody.page_size = pageSize;
        if (hasOwn(requestBody, "pageSize")) requestBody.pageSize = pageSize;

        const responseBody = await temuPostWithBusinessRetry(
          reportRequest.url,
          requestBody,
          mallId
        );

        const ingestResult = await sendToLocal("/ingest/ad-promotion", {
          batch_id: batchId,
          api_url: reportRequest.url,
          region_code: REGION_CODE,
          mall_id: mallId,
          stat_date: currentDate,
          report_scope: "GOODS_REPORT",
          report_subtype: reportSubtype,
          request_mode: reportRequest.request_mode,
          date_override_supported: reportRequest.date_override_supported,
          auto_paging_supported: true,
          captured_request_at: reportRequest.capturedAt,
          captured_page_url: reportRequest.pageUrl,
          requested_start_date: currentDate,
          requested_end_date: currentDate,
          requested_granularity: "GOODS_REPORT_LINK_DAILY",
          date_fields_applied: datedBody.appliedFields,
          request_body: requestBody,
          response_body: responseBody
        });

        ingested.push({ statDate: currentDate, pageNumber, ingestResult });
        const rows = getAdPromotionAdsDetailRows(responseBody);
        if (rows.length < pageSize) break;
        await sleep(350);
      } catch (error) {
        const hint = error.message.includes("2000000")
          ? `${error.message} (promotion list request params were rejected; recapture ad/ads_report from the page query and retry)`
          : error.message;
        failed.push({ statDate: currentDate, pageNumber, error: hint });
        break;
      }
    }
  }

  if (ingested.length === 0 && failed.length > 0) {
    throw new Error(
      `Promotion goods daily collection failed: ${failed
        .map((item) => `${item.statDate || ""} page ${item.pageNumber || "-"} ${item.error}`)
        .join("; ")}`
    );
  }

  return {
    ok: failed.length === 0,
    module: "ad-promotion-goods-report",
    batch_id: batchId,
    mallId,
    region_code: REGION_CODE,
    stat_date: statDateRange,
    stat_dates: statDates,
    spu_ids: spuIds,
    report_subtype: reportSubtype,
    captured_report_subtype: reportRequest.reportSubtype ?? null,
    captured_request_used: Boolean(
      isAdPromotionAdsReportRequest(captured.goods_report_request?.url) ||
      (
        captured.request?.reportScope === "GOODS_REPORT" &&
        isAdPromotionAdsReportRequest(captured.request?.url)
      )
    ),
    template_request_used: false,
    captured_request_at: reportRequest.capturedAt,
    api_url: reportRequest.url,
    daily_mode: true,
    ingested,
    failed
  };
}

async function collectAdPromotionGoodsReport(options = {}) {
  const mallId = await getMallIdFromTab((await getActiveTab()).id);
  const startDate = options.startDate || options.statDate || isoDate();
  const endDate = options.endDate || startDate;
  const statDate = startDate === endDate ? startDate : `${startDate}_${endDate}`;
  const batchId = crypto.randomUUID();
  const spuIds = cleanIdList(options.spuIds ?? options.goodsIds);
  const captured = await getAdPromotionCapturedRequest();
  const reportRequest = selectAdPromotionGoodsReportRequest(captured);
  const ingested = [];
  const failed = [];
  if (!reportRequest) {
    throw new Error("未捕获到推广商品数据列表接口 ad/ads_report。请先在 ads.temu.com 的商品数据报表/商品数据列表页筛选日期并点击查询，然后再回到插件采集。");
  }
  const isListReport = isAdPromotionAdsReportRequest(reportRequest.url) ||
    hasOwn(reportRequest.requestBody ?? {}, "page_number") ||
    hasOwn(reportRequest.requestBody ?? {}, "pageNumber");

  if (isListReport) {
    const pageSize = Number(
      options.pageSize ||
      reportRequest.requestBody?.page_size ||
      reportRequest.requestBody?.pageSize ||
      10
    );
    const maxPages = options.collectAll === false ? Number(options.maxPages || 1) : 999;

    for (let pageNumber = 1; pageNumber <= maxPages; pageNumber += 1) {
      try {
        const datedBody = reportRequest.date_override_supported
          ? applyAdPromotionDateOptions(reportRequest.requestBody, startDate, endDate)
          : {
              body: { ...reportRequest.requestBody },
              appliedFields: []
            };
        const requestBody = { ...datedBody.body };
        if (hasOwn(requestBody, "page_number")) requestBody.page_number = pageNumber;
        if (hasOwn(requestBody, "pageNumber")) requestBody.pageNumber = pageNumber;
        if (hasOwn(requestBody, "page_size")) requestBody.page_size = pageSize;
        if (hasOwn(requestBody, "pageSize")) requestBody.pageSize = pageSize;

        const responseBody = await temuPostWithBusinessRetry(
          reportRequest.url,
          requestBody,
          mallId
        );

        const ingestResult = await sendToLocal("/ingest/ad-promotion", {
          batch_id: batchId,
          api_url: reportRequest.url,
          region_code: REGION_CODE,
          mall_id: mallId,
          stat_date: statDate,
          report_scope: "GOODS_REPORT",
          request_mode: reportRequest.request_mode,
          date_override_supported: reportRequest.date_override_supported,
          auto_paging_supported: true,
          captured_request_at: reportRequest.capturedAt,
          captured_page_url: reportRequest.pageUrl,
          requested_start_date: startDate,
          requested_end_date: endDate,
          requested_granularity: "GOODS_REPORT_LIST",
          date_fields_applied: datedBody.appliedFields,
          request_body: requestBody,
          response_body: responseBody
        });

        ingested.push({ pageNumber, ingestResult });
        const total = getTotalCount(responseBody);
        if (!total || pageNumber * pageSize >= total) break;
        await sleep(350);
      } catch (error) {
        const hint = error.message.includes("2000000")
          ? `${error.message}（通常是推广列表请求参数不被接受；请保留页面原始筛选条件重新点击页面查询，确认捕获到 ad/ads_report 后再采集）`
          : error.message;
        failed.push({ pageNumber, error: hint });
        break;
      }
    }
  } else {
    const spuMappings = await resolveTrafficSpuMappings(spuIds);
    if (spuMappings.length === 0) {
      throw new Error("推广单商品数据报表需要先填写至少一个 SPU ID。");
    }

    for (const mapping of spuMappings) {
      try {
        const datedBody = reportRequest.date_override_supported
          ? applyAdPromotionDateOptions(reportRequest.requestBody, startDate, endDate)
          : {
              body: reportRequest.requestBody,
              appliedFields: []
            };
        const goodsBody = applyAdPromotionGoodsOptions(datedBody.body, mapping);
        const responseBody = await temuPostWithBusinessRetry(
          reportRequest.url,
          goodsBody.body,
          mallId
        );

        const ingestResult = await sendToLocal("/ingest/ad-promotion", {
          batch_id: batchId,
          api_url: reportRequest.url,
          region_code: REGION_CODE,
          mall_id: mallId,
          stat_date: statDate,
          report_scope: "GOODS_REPORT",
          source_spu_id: mapping.spu_id,
          source_goods_id: mapping.goods_id,
          source_product_skc_id: mapping.product_skc_id,
          request_mode: reportRequest.request_mode,
          date_override_supported: reportRequest.date_override_supported,
          auto_paging_supported: reportRequest.auto_paging_supported,
          captured_request_at: reportRequest.capturedAt,
          captured_page_url: reportRequest.pageUrl,
          requested_start_date: startDate,
          requested_end_date: endDate,
          requested_granularity: reportRequest.request_mode === "encrypted_payload"
            ? "CAPTURED_PAGE_QUERY"
            : "GOODS_REPORT_DAILY",
          date_fields_applied: [...datedBody.appliedFields, ...goodsBody.appliedFields],
          request_body: goodsBody.body,
          response_body: responseBody
        });

        ingested.push({
          spuId: mapping.spu_id,
          goodsId: mapping.goods_id,
          ingestResult
        });
        await sleep(350);
      } catch (error) {
        failed.push({
          spuId: mapping.spu_id,
          goodsId: mapping.goods_id,
          error: error.message
        });
      }
    }
  }

  if (ingested.length === 0 && failed.length > 0) {
    throw new Error(
      `推广商品数据报表全部采集失败：${failed
        .map((item) => item.pageNumber ? `第${item.pageNumber}页 ${item.error}` : `${item.spuId}/${item.goodsId} ${item.error}`)
        .join("; ")}`
    );
  }

  return {
    ok: failed.length === 0,
    module: "ad-promotion-goods-report",
    batch_id: batchId,
    mallId,
    region_code: REGION_CODE,
    stat_date: statDate,
    spu_ids: spuIds,
    captured_request_used: Boolean(
      isAdPromotionAdsReportRequest(captured.goods_report_request?.url) ||
      (
        captured.request?.reportScope === "GOODS_REPORT" &&
        isAdPromotionAdsReportRequest(captured.request?.url)
      )
    ),
    template_request_used: reportRequest.capturedBy === "built_in_template",
    captured_request_at: reportRequest.capturedAt,
    api_url: reportRequest.url,
    ingested,
    failed
  };
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function applyFirstExistingPair(body, pairs, startDate, endDate, appliedFields) {
  for (const [startKey, endKey] of pairs) {
    if (hasOwn(body, startKey) || hasOwn(body, endKey)) {
      body[startKey] = startDate;
      body[endKey] = endDate;
      appliedFields.push(startKey, endKey);
      return true;
    }
  }
  return false;
}

function forceDailyGranularity(body, appliedFields) {
  const numericDailyFields = [
    "timeDimension",
    "statTimeDimension",
    "dateDimension",
    "statDateDimension",
    "timeType",
    "dateType",
    "dimensionType"
  ];
  const stringDailyFields = [
    "granularity",
    "timeGranularity",
    "dateGranularity",
    "statGranularity"
  ];

  for (const key of numericDailyFields) {
    if (hasOwn(body, key)) {
      body[key] = 1;
      appliedFields.push(key);
    }
  }

  for (const key of stringDailyFields) {
    if (hasOwn(body, key)) {
      body[key] = "DAY";
      appliedFields.push(key);
    }
  }
}

function chinaDateParts(dateKey) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) throw new Error(`Invalid date: ${dateKey}`);
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3])
  };
}

function chinaDayStartMs(dateKey) {
  const { year, month, day } = chinaDateParts(dateKey);
  return Date.UTC(year, month - 1, day) - 8 * 60 * 60 * 1000;
}

function chinaDayEndMs(dateKey) {
  return chinaDayStartMs(nextDateKey(dateKey)) - 1;
}

function chinaTodayKey(now = new Date()) {
  return new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function applyAdPromotionDateOptions(baseBody, startDate, endDate) {
  const body = { ...baseBody };
  const appliedFields = [];
  const startTs = chinaDayStartMs(startDate);
  const selectedEndTs = endDate === chinaTodayKey()
    ? Date.now()
    : chinaDayEndMs(endDate);
  const endTs = Math.max(selectedEndTs, startTs);
  const dayMs = 24 * 60 * 60 * 1000;
  const dayCount = Math.max(1, Math.round((chinaDayStartMs(endDate) - startTs) / dayMs) + 1);
  const comparisonOffset = dayCount * dayMs;

  if (hasOwn(body, "start_time") || hasOwn(body, "end_time")) {
    body.start_time = startTs;
    body.end_time = endTs;
    appliedFields.push("start_time", "end_time");
  }
  if (hasOwn(body, "startTime") || hasOwn(body, "endTime")) {
    body.startTime = startTs;
    body.endTime = endTs;
    appliedFields.push("startTime", "endTime");
  }
  if (hasOwn(body, "start_ts") || hasOwn(body, "end_ts") || (!hasOwn(body, "start_time") && !hasOwn(body, "startTime"))) {
    body.start_ts = startTs;
    body.end_ts = endTs;
    appliedFields.push("start_ts", "end_ts");
  }
  if (hasOwn(body, "last_start_ts") || hasOwn(body, "last_end_ts")) {
    body.last_start_ts = startTs - comparisonOffset;
    body.last_end_ts = endTs - comparisonOffset;
    appliedFields.push("last_start_ts", "last_end_ts");
  }
  if (hasOwn(body, "time_type")) {
    body.time_type = 24;
    appliedFields.push("time_type");
  }
  if (hasOwn(body, "page_number")) {
    body.page_number = 1;
    appliedFields.push("page_number");
  }
  if (hasOwn(body, "pageNumber")) {
    body.pageNumber = 1;
    appliedFields.push("pageNumber");
  }

  return {
    body,
    appliedFields
  };
}

function applyStoreTrafficDateOptions(baseBody, startDate, endDate) {
  const body = { ...baseBody };
  const appliedFields = [];

  applyFirstExistingPair(
    body,
    [
      ["statStartDate", "statEndDate"],
      ["startDate", "endDate"],
      ["beginDate", "endDate"],
      ["fromDate", "toDate"],
      ["dateStart", "dateEnd"],
      ["startStatDate", "endStatDate"],
      ["queryStartDate", "queryEndDate"]
    ],
    startDate,
    endDate,
    appliedFields
  );

  if (hasOwn(body, "statDate")) {
    body.statDate = startDate;
    appliedFields.push("statDate");
  }
  if (hasOwn(body, "date")) {
    body.date = startDate;
    appliedFields.push("date");
  }

  forceDailyGranularity(body, appliedFields);

  return {
    body,
    appliedFields: [...new Set(appliedFields)]
  };
}

async function collectStoreTraffic(options = {}) {
  const tab = await getActiveTab();
  const mallId = await getMallIdFromTab(tab.id);
  const startDate = options.startDate || options.statDate || isoDate();
  const endDate = options.endDate || startDate;
  assertMaxDateSpan(startDate, endDate, 60, "店铺流量");
  const statDate = startDate === endDate ? startDate : `${startDate}_${endDate}`;
  const pageSize = Number(options.pageSize || 40);
  const maxPages = options.collectAll === false ? Number(options.maxPages || 1) : 999;
  const batchId = crypto.randomUUID();
  const selectedRegions = selectedRegionCodes(options);
  const captured = await getStoreTrafficCapturedRequests({ regions: selectedRegions });
  const ingested = [];
  const failed = [];

  for (const regionCode of selectedRegions) {
    const capturedRequest = captured.requests[regionCode];
    if (!capturedRequest) {
      try {
        const pageCapture = await captureStoreTrafficPageRows(regionCode);
        const ingestResult = await sendToLocal("/ingest/store-traffic", {
          batch_id: batchId,
          api_url: pageCapture.page_url,
          region_code: regionCode,
          mall_id: mallId,
          stat_date: statDate,
          request_mode: "page_dom_table",
          date_override_supported: false,
          auto_paging_supported: false,
          captured_request_at: null,
          captured_page_url: pageCapture.page_url,
          requested_start_date: startDate,
          requested_end_date: endDate,
          date_fields_applied: [],
          requested_granularity: "PAGE_RENDERED",
          request_body: {
            source: "store_traffic_page_dom",
            page_total_count: pageCapture.page_total_count,
            visible_row_count: pageCapture.visible_row_count
          },
          response_body: pageCapture
        });
        ingested.push({
          regionCode,
          pageNum: 1,
          request_mode: "page_dom_table",
          page_total_count: pageCapture.page_total_count,
          visible_row_count: pageCapture.visible_row_count,
          ingestResult
        });
      } catch (error) {
        failed.push({
          regionCode,
          error: error.message
        });
      }
      continue;
    }

    const apiUrl = capturedRequest.url;
    const baseBody = capturedRequest.requestBody ?? {};
    const encryptedPayload = isEncryptedPayloadRequest(baseBody);

    if (encryptedPayload) {
      try {
        const pageCapture = await captureStoreTrafficPageRows(regionCode);
        const ingestResult = await sendToLocal("/ingest/store-traffic", {
          batch_id: batchId,
          api_url: pageCapture.page_url,
          region_code: regionCode,
          mall_id: mallId,
          stat_date: statDate,
          request_mode: "page_dom_table",
          date_override_supported: false,
          auto_paging_supported: false,
          captured_request_at: capturedRequest.capturedAt,
          captured_page_url: pageCapture.page_url,
          requested_start_date: startDate,
          requested_end_date: endDate,
          date_fields_applied: [],
          requested_granularity: "PAGE_RENDERED",
          request_body: {
            source: "store_traffic_page_dom",
            captured_encrypted_api_url: apiUrl,
            captured_encrypted_request_at: capturedRequest.capturedAt,
            page_total_count: pageCapture.page_total_count,
            visible_row_count: pageCapture.visible_row_count
          },
          response_body: pageCapture
        });
        ingested.push({
          regionCode,
          pageNum: 1,
          request_mode: "page_dom_table",
          page_total_count: pageCapture.page_total_count,
          visible_row_count: pageCapture.visible_row_count,
          ingestResult
        });
      } catch (error) {
        failed.push({ regionCode, pageNum: 1, apiUrl, error: error.message });
      }
      continue;
    }

    const datedBody = encryptedPayload
      ? { body: { ...baseBody }, appliedFields: [] }
      : applyStoreTrafficDateOptions(baseBody, startDate, endDate);
    const pageField = encryptedPayload ? null : getPageNumberField(datedBody.body);
    const regionMaxPages = encryptedPayload ? 1 : maxPages;

    for (let pageNum = 1; pageNum <= regionMaxPages; pageNum += 1) {
      const requestBody = encryptedPayload
        ? { ...datedBody.body }
        : {
            ...datedBody.body,
            [pageField]: pageNum
          };
      if (!encryptedPayload && !requestBody.pageSize) requestBody.pageSize = pageSize;

      try {
        const responseBody = await temuPostWithBusinessRetry(apiUrl, requestBody, mallId);
        const ingestResult = await sendToLocal("/ingest/store-traffic", {
          batch_id: batchId,
          api_url: apiUrl,
          region_code: regionCode,
          mall_id: mallId,
          stat_date: statDate,
          request_mode: encryptedPayload ? "encrypted_payload" : "plain_json",
          date_override_supported: !encryptedPayload,
          auto_paging_supported: !encryptedPayload,
          captured_request_at: capturedRequest.capturedAt,
          captured_page_url: capturedRequest.pageUrl,
          requested_start_date: startDate,
          requested_end_date: endDate,
          date_fields_applied: datedBody.appliedFields,
          requested_granularity: encryptedPayload ? "CAPTURED_PAGE_QUERY" : "DAY",
          request_body: requestBody,
          response_body: responseBody
        });
        ingested.push({
          regionCode,
          pageNum,
          request_mode: encryptedPayload ? "encrypted_payload" : "plain_json",
          date_override_supported: !encryptedPayload,
          auto_paging_supported: !encryptedPayload,
          ingestResult
        });

        if (encryptedPayload) break;
        const total = getTotalCount(responseBody);
        if (!total || pageNum * Number(requestBody.pageSize || pageSize) >= total) break;
        await sleep(350);
      } catch (error) {
        failed.push({ regionCode, pageNum, apiUrl, error: error.message });
        break;
      }
    }
  }

  if (ingested.length === 0 && failed.length > 0) {
    throw new Error(
      `店铺流量全部区域采集失败：${failed
        .map((item) => `${item.regionCode} ${item.pageNum ? `第${item.pageNum}页 ` : ""}${item.error}`)
        .join("; ")}`
    );
  }

  return {
    ok: failed.length === 0,
    module: "store-traffic",
    batch_id: batchId,
    mallId,
    regions: selectedRegions,
    requested_start_date: startDate,
    requested_end_date: endDate,
    requested_granularity: "PAGE_RENDERED_OR_DAY",
    captured_requests: captured.requests,
    pages: ingested.length,
    ingested,
    failed
  };
}

async function healthCheck() {
  const response = await fetch(`${LOCAL_SERVER}/health`);
  return response.json();
}

async function getLatestValidation() {
  const response = await fetch(`${LOCAL_SERVER}/validation/latest`);
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(result?.error || `Local validation lookup failed ${response.status}`);
  }
  return result.summary;
}

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (!["GET", "POST"].includes(details.method) || details.tabId < 0) return;
    chrome.tabs.get(details.tabId, (tab) => {
      if (chrome.runtime.lastError) return;
      const tabUrl = tab?.url || "";
      rememberStoreTrafficRequest(details, tabUrl);
      rememberNewLifecycleRequest(details, tabUrl);
      rememberProductListingRequest(details, tabUrl);
      rememberAdPromotionRequest(details, tabUrl);
    });
  },
  {
    urls: [
      "https://agentseller.temu.com/*",
      "https://agentseller-us.temu.com/*",
      "https://agentseller-eu.temu.com/*",
      "https://seller.kuajingmaihuo.com/*",
      "https://ads.temu.com/*"
    ],
    types: ["xmlhttprequest", "other", "main_frame", "sub_frame"]
  },
  ["requestBody"]
);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const run = async () => {
    if (message?.type === "HEALTH_CHECK") return healthCheck();
    if (message?.type === "GET_LATEST_VALIDATION") return getLatestValidation();
    if (message?.type === "COLLECT_SALES_MANAGEMENT") {
      return collectSalesManagement(message.options);
    }
    if (message?.type === "GET_NEW_LIFECYCLE_CAPTURED_REQUEST") {
      return getNewLifecycleCapturedRequest();
    }
    if (message?.type === "COLLECT_NEW_LIFECYCLE") {
      return collectNewLifecycle(message.options);
    }
    if (message?.type === "COLLECT_ACTIVITY_DATA") {
      return collectActivityData(message.options);
    }
    if (message?.type === "COLLECT_PRODUCT_TRAFFIC_LIST") {
      return collectProductTrafficList(message.options);
    }
    if (message?.type === "COLLECT_PRODUCT_TRAFFIC_DETAIL") {
      return collectProductTrafficDetail(message.options);
    }
    if (message?.type === "GET_PRODUCT_LISTING_CAPTURED_REQUEST") {
      return getProductListingCapturedRequest();
    }
    if (message?.type === "COLLECT_PRODUCT_LISTING") {
      return collectProductListing(message.options);
    }
    if (message?.type === "GET_STORE_TRAFFIC_CAPTURED_REQUESTS") {
      return getStoreTrafficCapturedRequests(message.options);
    }
    if (message?.type === "COLLECT_STORE_TRAFFIC") {
      return collectStoreTraffic(message.options);
    }
    if (message?.type === "COLLECT_AD_PROMOTION") {
      return collectAdPromotionWithTemplate(message.options);
    }
    if (message?.type === "COLLECT_AD_PROMOTION_GOODS_REPORT") {
      return collectAdPromotionGoodsReportDaily(message.options);
    }
    if (message?.type === "GET_AD_PROMOTION_CAPTURED_REQUEST") {
      return getAdPromotionCapturedRequest();
    }
    throw new Error(`Unknown message type: ${message?.type}`);
  };

  run()
    .then((result) => sendResponse({ ok: true, result }))
    .catch((error) => sendResponse({ ok: false, error: error.message }));

  return true;
});
