/**
 * HelloFresh Upcoming Meals Sync
 * Uses HELLOFRESH_REFRESH_TOKEN in Script Properties to obtain a fresh Bearer token
 * (and automatically saves the rotated refresh_token back to Script Properties),
 * fetches up to the next 4 active ("RUNNING") delivery weeks,
 * reads the selected meals from /gw/my-deliveries/menu, checks them against the
 * HelloFresh tab in the Google Sheet, and inserts any new unique meals at the top
 * with a temporary delivery-week cell note on Column B.
 */
const HELLOFRESH_BASE_GW_URL = "https://www.hellofresh.com/gw";
const HELLOFRESH_DEFAULT_SUBSCRIPTION_ID = ""; // Set HELLOFRESH_SUBSCRIPTION_ID in Script Properties

function syncHelloFreshUpcomingMeals() {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const syncResult = fetchHelloFreshMealsAndDeliveries();
    const upcomingMeals = syncResult.upcomingMeals;
    const deliveredHistoryEntries = syncResult.deliveredHistoryEntries;
    Logger.log("Upcoming meals on HelloFresh account: " + JSON.stringify(upcomingMeals));

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = getSheetForTab(ss, "HelloFresh");
    if (!sheet) {
      throw new Error("HelloFresh sheet tab not found.");
    }

    // Record only delivered meals (including repeat orders) into the History tab
    let historyLogged = 0;
    if (deliveredHistoryEntries && deliveredHistoryEntries.length > 0 && typeof appendDeliveredHistoryEntries === "function") {
      historyLogged = appendDeliveredHistoryEntries(ss, deliveredHistoryEntries);
      Logger.log("Logged " + historyLogged + " delivered HelloFresh meal(s) to History.");
    }

    if (!upcomingMeals || upcomingMeals.length === 0) {
      Logger.log("No upcoming selected meals found on HelloFresh.");
      return { synced: 0, historyLogged: historyLogged, addedMeals: [], upcomingMeals: [] };
    }

    const lastRow = sheet.getLastRow();
    const existingMealNamesNormalized = new Set();
    const existingRecipeIds = new Set();
    const unratedRowByKey = {};

    if (lastRow >= 1) {
      const allCols = sheet.getRange(1, 1, lastRow, 5).getDisplayValues();
      const colBRichText = sheet.getRange(1, 2, lastRow, 1).getRichTextValues();
      const colBNotes = sheet.getRange(1, 2, lastRow, 1).getNotes();
      for (let i = 0; i < allCols.length; i++) {
        const rawCell = allCols[i][1];
        const normFull = normalizeMealName(rawCell);
        let baseTitle = "";
        if (normFull && normFull !== "meal" && normFull !== "meals") {
          existingMealNamesNormalized.add(normFull);
          // Also index the base title before " with " or " in a " so both short and full titles match
          baseTitle = normalizeMealName(String(rawCell).split(/\s+(?:with|in\s+a|plus)\s+/i)[0]);
          if (baseTitle) {
            existingMealNamesNormalized.add(baseTitle);
          }
        }
        const linkUrl = colBRichText[i][0] ? colBRichText[i][0].getLinkUrl() : null;
        let recipeId = "";
        if (linkUrl) {
          const idMatch = String(linkUrl).match(/-([a-f0-9]{24})(?:[/?#]|$)/i);
          if (idMatch && idMatch[1]) {
            recipeId = idMatch[1].toLowerCase();
            existingRecipeIds.add(recipeId);
          }
        }

        if (i >= 1 && normFull && normFull !== "meal" && normFull !== "meals" && !isRowRatedOrComplete(allCols[i])) {
          const rowInfo = {
            row: i + 1,
            note: (colBNotes[i][0] || "").trim()
          };
          if (recipeId && !unratedRowByKey["id:" + recipeId]) {
            unratedRowByKey["id:" + recipeId] = rowInfo;
          }
          if (!unratedRowByKey["name:" + normFull]) {
            unratedRowByKey["name:" + normFull] = rowInfo;
          }
          if (baseTitle && !unratedRowByKey["name:" + baseTitle]) {
            unratedRowByKey["name:" + baseTitle] = rowInfo;
          }
        }
      }
    }

    const imageUrlCol = typeof findOrCreateImageUrlColumn === "function"
      ? findOrCreateImageUrlColumn(sheet)
      : -1;

    // Deduplicate upcoming meals, backfill unrated cell notes & Image URLs, and collect new unique meals
    const newUniqueMeals = [];
    for (const item of upcomingMeals) {
      const cleanName = (item.name || "").replace(/\s+/g, " ").trim();
      const fullName = (item.fullName || cleanName).replace(/\s+/g, " ").trim();
      const normShort = normalizeMealName(cleanName);
      const normFull = normalizeMealName(fullName);
      const recipeId = (item.id || "").toLowerCase();

      if (!normShort) continue;
      if (
        existingMealNamesNormalized.has(normShort) ||
        existingMealNamesNormalized.has(normFull) ||
        (recipeId && existingRecipeIds.has(recipeId))
      ) {
        const unratedEntry =
          (recipeId && unratedRowByKey["id:" + recipeId]) ||
          unratedRowByKey["name:" + normFull] ||
          unratedRowByKey["name:" + normShort];
        const desiredNote = buildHelloFreshTempCellNote(item.deliveryWeekNote, item.imageUrl);
        if (unratedEntry && desiredNote && unratedEntry.note !== desiredNote) {
          sheet.getRange(unratedEntry.row, 2).setNote(desiredNote);
          unratedEntry.note = desiredNote;
        }
        if (unratedEntry && imageUrlCol > 0 && item.imageUrl) {
          const existingImg = String(sheet.getRange(unratedEntry.row, imageUrlCol).getDisplayValue() || "").trim();
          if (!existingImg) {
            sheet.getRange(unratedEntry.row, imageUrlCol).setValue(item.imageUrl);
          }
        }
        continue;
      }

      existingMealNamesNormalized.add(normShort);
      existingMealNamesNormalized.add(normFull);
      if (recipeId) existingRecipeIds.add(recipeId);
      newUniqueMeals.push(item);
    }

    if (newUniqueMeals.length === 0) {
      Logger.log("All upcoming HelloFresh meals are already on the sheet.");
      return { synced: 0, historyLogged: historyLogged, addedMeals: [], upcomingMeals: upcomingMeals };
    }

    const topMealRow = findFirstMealRow(sheet);
    const maxCols = Math.max(sheet.getLastColumn(), 5);

    // Insert in reverse order at topMealRow so the top-to-bottom order matches the delivery menu
    for (let i = newUniqueMeals.length - 1; i >= 0; i--) {
      const mealItem = newUniqueMeals[i];
      sheet.insertRowBefore(topMealRow);

      // Copy formatting and Column E (Average) formula from the existing meal row (now at topMealRow + 1)
      if (sheet.getLastRow() >= topMealRow + 1) {
        const templateRowRange = sheet.getRange(topMealRow + 1, 1, 1, maxCols);
        const targetRowRange = sheet.getRange(topMealRow, 1, 1, maxCols);
        templateRowRange.copyTo(targetRowRange, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);

        const templateAverageCell = sheet.getRange(topMealRow + 1, 5);
        const templateFormula = templateAverageCell.getFormula();
        if (templateFormula) {
          templateAverageCell.copyTo(
            sheet.getRange(topMealRow, 5),
            SpreadsheetApp.CopyPasteType.PASTE_FORMULA,
            false
          );
          if (/^=\s*ARRAYFORMULA/i.test(templateFormula)) {
            templateAverageCell.clearContent();
          }
        }
      }

      // Clear Date (Col A), Rater1 (Col C), Rater2 (Col D) and write Meal Name + Recipe Link + Temp Week Note in Col B
      sheet.getRange(topMealRow, 1).clearContent();
      const mealCell = sheet.getRange(topMealRow, 2);
      if (mealItem.recipeUrl) {
        const richText = SpreadsheetApp.newRichTextValue()
          .setText(mealItem.name)
          .setLinkUrl(mealItem.recipeUrl)
          .build();
        mealCell.setRichTextValue(richText);
      } else {
        mealCell.setValue(mealItem.name);
      }
      const tempNote = buildHelloFreshTempCellNote(mealItem.deliveryWeekNote, mealItem.imageUrl);
      if (tempNote) {
        mealCell.setNote(tempNote);
      } else {
        mealCell.clearNote();
      }
      sheet.getRange(topMealRow, 3).clearContent();
      sheet.getRange(topMealRow, 4).clearContent();
      if (imageUrlCol > 0 && mealItem.imageUrl) {
        sheet.getRange(topMealRow, imageUrlCol).setValue(mealItem.imageUrl);
      }
    }

    if (typeof invalidateHistoryCache === "function") {
      invalidateHistoryCache();
    }

    const addedNames = newUniqueMeals.map(function (m) {
      return m.name;
    });
    Logger.log(
      "Added " +
        addedNames.length +
        " new HelloFresh meal(s) to top of sheet (row " +
        topMealRow +
        "): " +
        JSON.stringify(addedNames)
    );
    return { synced: addedNames.length, historyLogged: historyLogged, addedMeals: addedNames, upcomingMeals: upcomingMeals };
  } finally {
    lock.releaseLock();
  }
}

function fetchHelloFreshUpcomingMeals() {
  return fetchHelloFreshMealsAndDeliveries().upcomingMeals;
}

function fetchHelloFreshMealsAndDeliveries() {
  const scriptProps = PropertiesService.getScriptProperties();
  const configuredSubId =
    (scriptProps.getProperty("HELLOFRESH_SUBSCRIPTION_ID") ||
      HELLOFRESH_DEFAULT_SUBSCRIPTION_ID ||
      "").trim();
  const accessToken = getHelloFreshAccessToken(scriptProps);

  // 1. Fetch customer's upcoming deliveries to identify up to the next 4 active ("RUNNING") delivery weeks
  const deliveriesUrl =
    HELLOFRESH_BASE_GW_URL + "/api/customers/me/deliveries?country=US&locale=en-US";
  const deliveriesResp = UrlFetchApp.fetch(deliveriesUrl, {
    method: "get",
    muteHttpExceptions: true,
    headers: {
      "User-Agent": BROWSER_USER_AGENT,
      "Authorization": "Bearer " + accessToken,
      "Accept": "application/json"
    }
  });

  if (deliveriesResp.getResponseCode() !== 200) {
    throw new Error(
      "HelloFresh deliveries request failed (HTTP " +
        deliveriesResp.getResponseCode() +
        "): " +
        deliveriesResp.getContentText()
    );
  }

  const deliveriesData = JSON.parse(deliveriesResp.getContentText());
  const items = deliveriesData.items || [];

  // Format today's date as YYYY-MM-DD in script timezone so we only check future deliveries
  const todayStr = Utilities.formatDate(
    new Date(),
    Session.getScriptTimeZone() || "America/New_York",
    "yyyy-MM-dd"
  );

  // Filter for active upcoming deliveries (including locked/confirmed deliveries before arrival) and sort ascending
  const inactiveStates = ["SKIPPED", "CANCELLED", "CANCELED", "PAUSED", "DELIVERED"];
  const futureDeliveries = items
    .filter(function (item) {
      if (configuredSubId && String(item.subscriptionId) !== configuredSubId) return false;
      const state = String(item.state || item.status || "").toUpperCase();
      if (!state || inactiveStates.indexOf(state) !== -1 || item.deliveryBlocked) return false;
      const deliveryDate = String(item.deliveryDate || "").slice(0, 10);
      return deliveryDate >= todayStr;
    })
    .sort(function (a, b) {
      return String(a.deliveryDate || "").localeCompare(String(b.deliveryDate || ""));
    });

  // Grab up to the next 4 upcoming future delivery weeks
  const targetDeliveries = futureDeliveries.slice(0, 4);

  // Also grab recent delivered weeks from /gw/my-deliveries/past-deliveries for History counts
  const deliveredHistoryEntries = [];
  try {
    let subIdForPast = configuredSubId;
    if (!subIdForPast && items.length > 0 && items[0].subscriptionId) {
      subIdForPast = String(items[0].subscriptionId);
    }
    const pastResult = fetchHelloFreshPastDeliveriesPages(accessToken, subIdForPast, 2, null);
    for (let p = 0; p < pastResult.entries.length; p++) {
      deliveredHistoryEntries.push(pastResult.entries[p]);
    }
  } catch (pastErr) {
    Logger.log("Warning: failed to fetch recent HelloFresh past deliveries: " + pastErr.message);
  }

  const selectedMeals = [];
  const seenKeys = new Set();
  let successfulWeeks = 0;
  let lastMenuError = null;

  function fetchMenuSelectionsForDelivery(delivery) {
    const week = delivery.id;
    const effectiveSubId = configuredSubId || String(delivery.subscriptionId || "");
    const deliveryDateIso = String(delivery.deliveryDate || "").slice(0, 10);
    const deliveryWeekNote = formatHelloFreshWeekNote(deliveryDateIso);
    const deliveryOption =
      (delivery.deliveryOption && delivery.deliveryOption.handle) || "US-1-0800-2000";
    const productSku =
      (delivery.product && delivery.product.handle) || "US-CBU-2-2-0";
    const servings =
      (delivery.product &&
        delivery.product.specs &&
        delivery.product.specs.size) ||
      2;

    Logger.log(
      "Checking HelloFresh delivery week=" +
        week +
        " (deliveryDate=" +
        delivery.deliveryDate +
        ", subscription=" +
        effectiveSubId +
        ")"
    );

    const menuParams = {
      "delivery-option": deliveryOption,
      "locale": "en-US",
      "product-sku": productSku,
      "servings": String(servings),
      "subscription": effectiveSubId,
      "week": week,
      "exclude-feedback": "true",
      "country": "US"
    };

    const queryString = Object.keys(menuParams)
      .map(function (k) {
        return encodeURIComponent(k) + "=" + encodeURIComponent(menuParams[k]);
      })
      .join("&");

    const menuUrl = HELLOFRESH_BASE_GW_URL + "/my-deliveries/menu?" + queryString;
    const menuResp = UrlFetchApp.fetch(menuUrl, {
      method: "get",
      muteHttpExceptions: true,
      headers: {
        "User-Agent": BROWSER_USER_AGENT,
        "Authorization": "Bearer " + accessToken,
        "Accept": "application/json",
        "X-Market-API-Version": "3"
      }
    });

    if (menuResp.getResponseCode() !== 200) {
      lastMenuError =
        "HelloFresh menu request failed for week " +
        week +
        " (HTTP " +
        menuResp.getResponseCode() +
        "): " +
        menuResp.getContentText();
      Logger.log("Warning: " + lastMenuError);
      return null;
    }

    const menuData = JSON.parse(menuResp.getContentText());
    const meals = menuData.meals || [];
    const addOnGroups =
      menuData.addOns && Array.isArray(menuData.addOns.groups)
        ? menuData.addOns.groups
        : Array.isArray(menuData.addOns)
        ? [{ addOns: menuData.addOns }]
        : [];

    const allEntries = [].concat(meals);
    for (let g = 0; g < addOnGroups.length; g++) {
      const groupAddOns = (addOnGroups[g] && addOnGroups[g].addOns) || [];
      for (let a = 0; a < groupAddOns.length; a++) {
        allEntries.push(groupAddOns[a]);
      }
    }

    const picked = [];
    for (let i = 0; i < allEntries.length; i++) {
      const entry = allEntries[i];
      const quantity = getHelloFreshSelectedQuantity(entry);
      if (quantity > 0 && entry.recipe && entry.recipe.name) {
        const r = entry.recipe;
        const name = String(r.name).trim();
        const headline = r.headline ? String(r.headline).trim() : "";
        const fullName = headline ? name + " " + headline : name;
        const recipeUrl = buildHelloFreshRecipeUrl(r);
        const normalizedImage = typeof buildHelloFreshCdnImageUrl === "function"
          ? buildHelloFreshCdnImageUrl(r.imagePath || r.image)
          : (r.image || null);
        picked.push({
          id: r.id || "",
          name: name,
          fullName: fullName,
          recipeUrl: recipeUrl,
          imageUrl: normalizedImage,
          quantity: quantity,
          week: week,
          deliveryDate: deliveryDateIso,
          deliveryWeekNote: deliveryWeekNote
        });
      }
    }
    return picked;
  }

  for (let d = 0; d < targetDeliveries.length; d++) {
    const picked = fetchMenuSelectionsForDelivery(targetDeliveries[d]);
    if (!picked) continue;
    successfulWeeks++;
    for (let i = 0; i < picked.length; i++) {
      const item = picked[i];
      const dedupeKey = (item.id ? String(item.id).toLowerCase() : "") || normalizeMealName(item.name);
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
      selectedMeals.push(item);
    }
  }

  if (targetDeliveries.length > 0 && successfulWeeks === 0 && lastMenuError) {
    throw new Error(lastMenuError);
  }

  return {
    upcomingMeals: selectedMeals,
    deliveredHistoryEntries: deliveredHistoryEntries
  };
}

function formatHelloFreshWeekNote(isoDate) {
  const m = String(isoDate || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return "";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const monthIdx = Number(m[2]) - 1;
  const day = Number(m[3]);
  if (monthIdx < 0 || monthIdx > 11 || !day) return "";
  return "Week of " + months[monthIdx] + " " + day + ", " + m[1];
}

function buildHelloFreshTempCellNote(deliveryWeekNote, imageUrl) {
  const lines = [];
  const weekLine = String(deliveryWeekNote || "").trim();
  if (weekLine) lines.push(weekLine);
  const img = String(imageUrl || "").trim();
  if (/^https?:\/\//i.test(img)) {
    lines.push("Image: " + img);
  }
  return lines.join("\n");
}

/**
 * Returns the selected quantity for a main meal or add-on/side/dessert entry.
 * Main meals use selection.quantity; add-ons/extras use selection.oneOffQuantity
 * or selection.preselectedQuantity (unless selection.skipped is true).
 */
function getHelloFreshSelectedQuantity(entry) {
  if (!entry || !entry.selection) return 0;
  const sel = entry.selection;
  if (sel.skipped === true) return 0;
  if (typeof sel.quantity === "number" && sel.quantity > 0) {
    return sel.quantity;
  }
  if (typeof sel.oneOffQuantity === "number" && sel.oneOffQuantity > 0) {
    return sel.oneOffQuantity;
  }
  if (typeof sel.preselectedQuantity === "number" && sel.preselectedQuantity > 0) {
    return sel.preselectedQuantity;
  }
  return 0;
}

function buildHelloFreshRecipeUrl(recipe) {
  if (!recipe) return null;
  if (recipe.websiteURL) {
    const rawUrl = String(recipe.websiteURL).trim();
    if (/^https?:\/\//i.test(rawUrl)) {
      return rawUrl;
    }
    if (rawUrl.startsWith("/")) {
      return "https://www.hellofresh.com" + rawUrl;
    }
  }
  const slug = recipe.slug
    ? String(recipe.slug).trim()
    : String(recipe.name || "")
        .toLowerCase()
        .replace(/['’]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
  if (slug && recipe.id) {
    return "https://www.hellofresh.com/recipes/" + slug + "-" + String(recipe.id).trim();
  }
  return null;
}

/**
 * Exchanges HELLOFRESH_REFRESH_TOKEN in Script Properties for a fresh access_token
 * and saves the rotated refresh_token back to Script Properties.
 */
function getHelloFreshAccessToken(scriptProps) {
  const refreshToken = (scriptProps.getProperty("HELLOFRESH_REFRESH_TOKEN") || "").trim();
  if (!refreshToken) {
    throw new Error(
      "Missing HELLOFRESH_REFRESH_TOKEN in Script Properties."
    );
  }

  const refreshUrl = HELLOFRESH_BASE_GW_URL + "/refresh?locale=en-US&country=US";
  const resp = UrlFetchApp.fetch(refreshUrl, {
    method: "post",
    contentType: "application/json",
    payload: JSON.stringify({ refresh_token: refreshToken }),
    muteHttpExceptions: true,
    headers: {
      "User-Agent": BROWSER_USER_AGENT,
      "Accept": "application/json"
    }
  });

  if (resp.getResponseCode() !== 200) {
    throw new Error(
      "HelloFresh token refresh failed (HTTP " +
        resp.getResponseCode() +
        "): " +
        resp.getContentText()
    );
  }

  const tokenData = JSON.parse(resp.getContentText());
  if (!tokenData.access_token) {
    throw new Error("HelloFresh refresh response did not contain an access_token.");
  }

  // Persist the newly rotated refresh_token so subsequent runs continue working
  if (tokenData.refresh_token && tokenData.refresh_token !== refreshToken) {
    scriptProps.setProperty("HELLOFRESH_REFRESH_TOKEN", tokenData.refresh_token);
  }

  return tokenData.access_token;
}

/**
 * Converts an ISO week string like "2025-W14" into a YYYY-MM-DD date (Monday of that week)
 * when a past-deliveries response omits an explicit deliveryDate.
 */
function isoWeekToDateString(isoWeek) {
  const m = String(isoWeek || "").trim().match(/^(\d{4})-W(\d{1,2})$/i);
  if (!m) return "";
  const year = Number(m[1]);
  const week = Number(m[2]);
  if (!year || week < 1 || week > 53) return "";
  // Jan 4 is always in ISO week 1
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const dayOfWeek = jan4.getUTCDay() || 7; // 1 (Mon) .. 7 (Sun)
  const week1Monday = new Date(jan4.getTime() - (dayOfWeek - 1) * 86400000);
  const target = new Date(week1Monday.getTime() + (week - 1) * 7 * 86400000);
  const y = target.getUTCFullYear();
  const mo = String(target.getUTCMonth() + 1).padStart(2, "0");
  const d = String(target.getUTCDate()).padStart(2, "0");
  return y + "-" + mo + "-" + d;
}

/**
 * Resolves all HelloFresh subscription IDs for the authenticated customer.
 */
function fetchHelloFreshSubscriptionIds(accessToken, configuredSubId) {
  const ids = [];
  if (configuredSubId) ids.push(String(configuredSubId));
  const headers = {
    "User-Agent": BROWSER_USER_AGENT,
    "Authorization": "Bearer " + accessToken,
    "Accept": "application/json"
  };
  try {
    const subResp = UrlFetchApp.fetch(
      HELLOFRESH_BASE_GW_URL + "/api/customers/me/subscriptions?country=US&locale=en-US",
      { method: "get", muteHttpExceptions: true, headers: headers }
    );
    if (subResp.getResponseCode() === 200) {
      const subData = JSON.parse(subResp.getContentText());
      const items = subData.items || (Array.isArray(subData) ? subData : []);
      for (let i = 0; i < items.length; i++) {
        const sid = items[i] && items[i].id ? String(items[i].id) : "";
        if (sid && ids.indexOf(sid) === -1) ids.push(sid);
      }
    }
  } catch (_) {}

  if (ids.length === 0) {
    try {
      const delResp = UrlFetchApp.fetch(
        HELLOFRESH_BASE_GW_URL + "/api/customers/me/deliveries?country=US&locale=en-US",
        { method: "get", muteHttpExceptions: true, headers: headers }
      );
      if (delResp.getResponseCode() === 200) {
        const delData = JSON.parse(delResp.getContentText());
        const items = delData.items || [];
        for (let i = 0; i < items.length; i++) {
          const sid = items[i] && items[i].subscriptionId ? String(items[i].subscriptionId) : "";
          if (sid && ids.indexOf(sid) === -1) ids.push(sid);
        }
      }
    } catch (_) {}
  }
  return ids;
}

/**
 * Walks HelloFresh's /gw/my-deliveries/past-deliveries cursor (nextWeek -> from=...)
 * to collect delivered past weeks, meals, and add-ons.
 */
function fetchHelloFreshPastDeliveriesPages(accessToken, subscriptionId, maxPages, startFromWeek) {
  const pageLimit = Math.max(1, Number(maxPages) || 40);
  const headers = {
    "User-Agent": BROWSER_USER_AGENT,
    "Authorization": "Bearer " + accessToken,
    "Accept": "application/json"
  };
  const todayStr = Utilities.formatDate(
    new Date(),
    Session.getScriptTimeZone() || "America/New_York",
    "yyyy-MM-dd"
  );

  const entries = [];
  const imageByRecipeKey = {};
  const seenCursors = new Set();
  const seenWeekIds = new Set();
  let cursor = startFromWeek ? String(startFromWeek).trim() : "";
  let pagesFetched = 0;
  let weeksFound = 0;
  let nextWeekCursor = null;
  let lastHttpStatus = 0;
  let sampleWeekKeys = null;
  let sampleMealKeys = null;

  for (let p = 0; p < pageLimit; p++) {
    if (cursor && seenCursors.has(cursor)) break;
    if (cursor) seenCursors.add(cursor);

    const params = ["country=US", "locale=en-US"];
    if (subscriptionId) params.push("subscription=" + encodeURIComponent(subscriptionId));
    if (cursor) params.push("from=" + encodeURIComponent(cursor));
    const url = HELLOFRESH_BASE_GW_URL + "/my-deliveries/past-deliveries?" + params.join("&");

    const resp = UrlFetchApp.fetch(url, {
      method: "get",
      muteHttpExceptions: true,
      headers: headers
    });
    lastHttpStatus = resp.getResponseCode();
    if (lastHttpStatus !== 200) {
      Logger.log("HelloFresh past-deliveries HTTP " + lastHttpStatus + ": " + resp.getContentText().slice(0, 300));
      break;
    }

    pagesFetched++;
    const data = JSON.parse(resp.getContentText());
    const weeks = data.weeks || data.items || [];
    if (weeks.length === 0) {
      nextWeekCursor = null;
      break;
    }

    for (let w = 0; w < weeks.length; w++) {
      const wk = weeks[w];
      if (!wk) continue;
      if (!sampleWeekKeys) sampleWeekKeys = Object.keys(wk);

      const weekId = String(wk.week || wk.id || "").trim();
      const subForWeek = String(wk.subscriptionId || subscriptionId || "").trim();
      const weekDedup = subForWeek + "|" + weekId;
      if (weekId && seenWeekIds.has(weekDedup)) continue;
      if (weekId) seenWeekIds.add(weekDedup);

      const state = String(wk.state || wk.status || "").toUpperCase();
      if (state && ["SKIPPED", "CANCELLED", "CANCELED", "PAUSED"].indexOf(state) !== -1) {
        continue;
      }

      const rawDate = String(wk.deliveryDate || wk.date || wk.deliveredAt || "").slice(0, 10);
      const isoDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : isoWeekToDateString(weekId);
      if (isoDate && isoDate > todayStr) continue;

      weeksFound++;
      const deliveryId = "hf:" + (weekId || isoDate);
      const rawMeals = [].concat(wk.meals || [], wk.addons || [], wk.addOns || []);

      for (let m = 0; m < rawMeals.length; m++) {
        const item = rawMeals[m];
        if (!item) continue;
        const rec = item.recipe || item;
        if (!sampleMealKeys) sampleMealKeys = Object.keys(rec);

        const name = String(rec.name || rec.title || item.name || item.title || "").replace(/\s+/g, " ").trim();
        if (!name) continue;
        const recId = String(rec.id || rec.recipeId || item.recipeId || item.id || "").trim();
        const recipeUrl = buildHelloFreshRecipeUrl(rec);
        const recipeKey = typeof buildHistoryRecipeKey === "function"
          ? buildHistoryRecipeKey("HelloFresh", name, recId || recipeUrl)
          : "";
        const img = typeof buildHelloFreshCdnImageUrl === "function"
          ? buildHelloFreshCdnImageUrl(rec.imagePath || rec.image || rec.imageUrl || item.imagePath || item.image || item.imageUrl)
          : (rec.image || rec.imageUrl || null);
        if (img && recipeKey && !imageByRecipeKey[recipeKey]) {
          imageByRecipeKey[recipeKey] = img;
        }
        if (img) {
          imageByRecipeKey["name:" + normalizeMealName(name)] = img;
        }

        entries.push({
          date: isoDate,
          service: "HelloFresh",
          meal: name,
          deliveryId: deliveryId,
          imageUrl: img || "",
          recipeUrl: recipeUrl || "",
          recipeKey: recipeKey
        });
      }
    }

    nextWeekCursor = data.nextWeek ? String(data.nextWeek).trim() : null;
    if (!nextWeekCursor) break;
    cursor = nextWeekCursor;
  }

  return {
    pagesFetched: pagesFetched,
    weeksFound: weeksFound,
    entries: entries,
    imageByRecipeKey: imageByRecipeKey,
    nextWeekCursor: nextWeekCursor,
    lastHttpStatus: lastHttpStatus,
    sampleWeekKeys: sampleWeekKeys,
    sampleMealKeys: sampleMealKeys
  };
}

/**
 * Fetches all past delivered HelloFresh weeks as far back as HelloFresh's
 * /gw/my-deliveries/past-deliveries endpoint provides, across all subscriptions,
 * and logs them into the History tab (replacing synthetic backfill rows within ±14 days).
 */
function importFullHelloFreshHistory(ss, maxPagesPerRun) {
  const spreadsheet = ss || SpreadsheetApp.getActiveSpreadsheet();
  const pageLimit = Math.max(1, Number(maxPagesPerRun) || 50);
  const scriptProps = PropertiesService.getScriptProperties();
  const configuredSubId =
    (scriptProps.getProperty("HELLOFRESH_SUBSCRIPTION_ID") ||
      HELLOFRESH_DEFAULT_SUBSCRIPTION_ID ||
      "").trim();
  const accessToken = getHelloFreshAccessToken(scriptProps);

  const subIds = fetchHelloFreshSubscriptionIds(accessToken, configuredSubId);
  const targetSubs = subIds.length > 0 ? subIds : [""];

  const allEntries = [];
  const allImageByKey = {};
  let totalPages = 0;
  let totalWeeks = 0;
  let remainingCursors = [];
  let lastHttpStatus = 0;
  let sampleWeekKeys = null;
  let sampleMealKeys = null;

  for (let s = 0; s < targetSubs.length; s++) {
    const res = fetchHelloFreshPastDeliveriesPages(accessToken, targetSubs[s], pageLimit, null);
    totalPages += res.pagesFetched;
    totalWeeks += res.weeksFound;
    lastHttpStatus = res.lastHttpStatus;
    if (!sampleWeekKeys && res.sampleWeekKeys) sampleWeekKeys = res.sampleWeekKeys;
    if (!sampleMealKeys && res.sampleMealKeys) sampleMealKeys = res.sampleMealKeys;
    if (res.nextWeekCursor) remainingCursors.push(res.nextWeekCursor);
    for (let i = 0; i < res.entries.length; i++) {
      allEntries.push(res.entries[i]);
    }
    for (const k of Object.keys(res.imageByRecipeKey)) {
      if (!allImageByKey[k]) allImageByKey[k] = res.imageByRecipeKey[k];
    }
  }

  const writeRes = typeof appendDeliveredHistoryEntries === "function"
    ? appendDeliveredHistoryEntries(spreadsheet, allEntries, {
        replaceSyntheticWithinDays: 14,
        returnDetails: true
      })
    : { added: 0, replaced: 0 };

  // Also backfill any still-missing Image URLs on the HelloFresh sheet using past-delivery photos
  let extraImagesFilled = 0;
  try {
    const hfSheet = getSheetForTab(spreadsheet, "HelloFresh");
    if (hfSheet && hfSheet.getLastRow() >= 2 && typeof findOrCreateImageUrlColumn === "function") {
      const imgCol = findOrCreateImageUrlColumn(hfSheet);
      const maxRows = hfSheet.getLastRow() - 1;
      const names = hfSheet.getRange(2, 2, maxRows, 1).getDisplayValues();
      const rich = hfSheet.getRange(2, 2, maxRows, 1).getRichTextValues();
      const imgs = hfSheet.getRange(2, imgCol, maxRows, 1).getDisplayValues();
      let dirty = false;
      for (let i = 0; i < maxRows; i++) {
        if (String(imgs[i][0] || "").trim()) continue;
        const mName = String(names[i][0] || "").trim();
        if (!mName) continue;
        const link = rich[i][0] ? rich[i][0].getLinkUrl() : null;
        const rKey = typeof buildHistoryRecipeKey === "function"
          ? buildHistoryRecipeKey("HelloFresh", mName, link)
          : "";
        const found = allImageByKey[rKey] || allImageByKey["name:" + normalizeMealName(mName)] || null;
        if (found) {
          imgs[i][0] = found;
          dirty = true;
          extraImagesFilled++;
        }
      }
      if (dirty) {
        hfSheet.getRange(2, imgCol, maxRows, 1).setValues(imgs);
      }
    }
  } catch (_) {}

  const dates = allEntries
    .map(function (e) { return e.date; })
    .filter(Boolean)
    .sort();

  return {
    subscriptionsChecked: targetSubs.length,
    pagesFetched: totalPages,
    deliveredWeeksFound: totalWeeks,
    mealsFoundTotal: allEntries.length,
    historyRowsAdded: writeRes.added,
    syntheticRowsReplaced: writeRes.replaced,
    historyMetaUpdated: writeRes.metaUpdated || 0,
    extraImagesFilled: extraImagesFilled,
    remainingCursors: remainingCursors,
    lastHttpStatus: lastHttpStatus,
    oldestDeliveryDate: dates.length > 0 ? dates[0] : null,
    newestDeliveryDate: dates.length > 0 ? dates[dates.length - 1] : null,
    sampleWeekKeys: sampleWeekKeys,
    sampleMealKeys: sampleMealKeys
  };
}
