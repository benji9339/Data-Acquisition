const statusEl = document.querySelector("#status");
const buttons = [...document.querySelectorAll("button")];

function today() {
  return new Date().toISOString().slice(0, 10);
}

function setBusy(isBusy) {
  for (const button of buttons) button.disabled = isBusy;
}

function setStatus(value) {
  statusEl.textContent =
    typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

function commonOptions() {
  const startDate = document.querySelector("#startDate").value || today();
  const endDate = document.querySelector("#endDate").value || startDate;
  const maxPages = Number(document.querySelector("#maxPages").value || 1);
  return {
    startDate,
    endDate,
    statDate: startDate,
    maxPages
  };
}

function selectedActivityRegions() {
  const regions = [];
  if (document.querySelector("#activityRegionGlobal").checked) regions.push("GLOBAL");
  if (document.querySelector("#activityRegionUs").checked) regions.push("US");
  if (document.querySelector("#activityRegionEu").checked) regions.push("EU");
  return regions;
}

function selectedTrafficRegions() {
  const regions = [];
  if (document.querySelector("#trafficRegionGlobal").checked) regions.push("GLOBAL");
  if (document.querySelector("#trafficRegionUs").checked) regions.push("US");
  if (document.querySelector("#trafficRegionEu").checked) regions.push("EU");
  return regions;
}

function selectedStoreRegions() {
  const regions = [];
  if (document.querySelector("#storeRegionGlobal").checked) regions.push("GLOBAL");
  if (document.querySelector("#storeRegionUs").checked) regions.push("US");
  if (document.querySelector("#storeRegionEu").checked) regions.push("EU");
  return regions;
}

function trafficOptions() {
  const startDate = document.querySelector("#startDate").value || today();
  const endDate = document.querySelector("#endDate").value || startDate;
  const maxPages = Number(document.querySelector("#trafficMaxPages").value || 1);
  const spuIds = document
    .querySelector("#trafficSpuIds")
    .value.split(/[\s,，]+/)
    .map((value) => value.trim())
    .filter(Boolean);

  return {
    startDate,
    endDate,
    statDate: startDate,
    maxPages,
    regions: selectedTrafficRegions(),
    spuIds
  };
}

function storeOptions() {
  const startDate = document.querySelector("#startDate").value || today();
  const endDate = document.querySelector("#endDate").value || startDate;
  return {
    startDate,
    endDate,
    statDate: startDate,
    regions: selectedStoreRegions(),
    collectAll: true
  };
}

function productListingOptions() {
  const startDate = document.querySelector("#startDate").value || today();
  return {
    statDate: startDate,
    startDate
  };
}

function newLifecycleOptions() {
  const startDate = document.querySelector("#startDate").value || today();
  return {
    statDate: startDate,
    startDate,
    maxPages: Number(document.querySelector("#newLifecycleMaxPages").value || 1)
  };
}

function adPromotionGoodsOptions() {
  const options = commonOptions();
  const spuIds = document
    .querySelector("#adPromotionSpuIds")
    .value.split(/[\s,，]+/)
    .map((value) => value.trim())
    .filter(Boolean);
  return {
    ...options,
    spuIds
  };
}

async function sendMessage(type, options = {}) {
  setBusy(true);
  setStatus("正在执行...");
  try {
    const response = await chrome.runtime.sendMessage({ type, options });
    if (!response?.ok) throw new Error(response?.error || "插件后台无响应");
    setStatus(response.result);
  } catch (error) {
    setStatus(`失败：${error.message}`);
  } finally {
    setBusy(false);
  }
}

document.querySelector("#startDate").value = today();
document.querySelector("#endDate").value = today();

document.querySelector("#healthBtn").addEventListener("click", () => {
  sendMessage("HEALTH_CHECK");
});

document.querySelector("#validationBtn").addEventListener("click", () => {
  sendMessage("GET_LATEST_VALIDATION");
});

document.querySelector("#salesBtn").addEventListener("click", () => {
  sendMessage("COLLECT_SALES_MANAGEMENT", commonOptions());
});

document.querySelector("#salesAllBtn").addEventListener("click", () => {
  sendMessage("COLLECT_SALES_MANAGEMENT", {
    ...commonOptions(),
    collectAll: true
  });
});

document.querySelector("#productListingCollectBtn").addEventListener("click", () => {
  sendMessage("COLLECT_PRODUCT_LISTING", {
    ...productListingOptions(),
    collectAll: true
  });
});

document.querySelector("#newLifecycleCapturedBtn").addEventListener("click", () => {
  sendMessage("GET_NEW_LIFECYCLE_CAPTURED_REQUEST");
});

document.querySelector("#newLifecycleCollectBtn").addEventListener("click", () => {
  sendMessage("COLLECT_NEW_LIFECYCLE", {
    ...newLifecycleOptions(),
    collectAll: true
  });
});

document.querySelector("#activityRangeBtn").addEventListener("click", () => {
  sendMessage("COLLECT_ACTIVITY_DATA", {
    ...commonOptions(),
    regions: selectedActivityRegions(),
    collectAll: true,
    dailyRange: false
  });
});

document.querySelector("#activityDailyBtn").addEventListener("click", () => {
  sendMessage("COLLECT_ACTIVITY_DATA", {
    ...commonOptions(),
    regions: selectedActivityRegions(),
    collectAll: true,
    dailyRange: true
  });
});

document.querySelector("#productTrafficListBtn").addEventListener("click", () => {
  sendMessage("COLLECT_PRODUCT_TRAFFIC_LIST", trafficOptions());
});

document.querySelector("#productTrafficDetailBtn").addEventListener("click", () => {
  sendMessage("COLLECT_PRODUCT_TRAFFIC_DETAIL", {
    ...trafficOptions(),
    collectAll: true
  });
});

document.querySelector("#storeTrafficCapturedBtn").addEventListener("click", () => {
  sendMessage("GET_STORE_TRAFFIC_CAPTURED_REQUESTS", storeOptions());
});

document.querySelector("#storeTrafficCollectBtn").addEventListener("click", () => {
  sendMessage("COLLECT_STORE_TRAFFIC", storeOptions());
});

document.querySelector("#adPromotionCapturedBtn").addEventListener("click", () => {
  sendMessage("GET_AD_PROMOTION_CAPTURED_REQUEST");
});

document.querySelector("#adPromotionCollectBtn").addEventListener("click", () => {
  sendMessage("COLLECT_AD_PROMOTION", commonOptions());
});

document.querySelector("#adPromotionGoodsCollectBtn").addEventListener("click", () => {
  sendMessage("COLLECT_AD_PROMOTION_GOODS_REPORT", {
    ...adPromotionGoodsOptions(),
    reportSubtype: "GOODS_GLOBAL_PROMOTION"
  });
});

document.querySelector("#adPromotionGoodsBidCollectBtn").addEventListener("click", () => {
  sendMessage("COLLECT_AD_PROMOTION_GOODS_REPORT", {
    ...adPromotionGoodsOptions(),
    reportSubtype: "GOODS_BID_PROMOTION"
  });
});
