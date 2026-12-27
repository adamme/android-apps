/**
 * Google Apps Script Backend for Today's Table (HelloFresh + YellowPicnic)
 * Spreadsheet ID: YOUR_SPREADSHEET_ID
 */
const TABS = ["HelloFresh", "YellowPicnic"];
const HISTORY_TAB_NAME = "History";
const HISTORY_CACHE_KEY = "history_payload_v1";

function getSheetForTab(ss, tabName) {
  let sheet = ss.getSheetByName(tabName);
  if (sheet) return sheet;
  // Fallback case-insensitive match (or gid=0 for HelloFresh if renamed)
  const lower = tabName.toLowerCase().replace(/\s+/g, "");
  for (const s of ss.getSheets()) {
    if (s.getName().toLowerCase().replace(/\s+/g, "") === lower) return s;
  }
  if (tabName === "HelloFresh") {
    for (const s of ss.getSheets()) {
      if (s.getSheetId() === 0) return s;
    }
  }
  return null;
}

/**
 * Returns true if the row has already been rated or completed.
 * Any meal that has ANYTHING listed in Column E (Average, index 4) — whether a number
 * (e.g. 8, 9.5) or a "-" hyphen — is treated as rated and complete and must NOT show in the app.
 */
function isRowRatedOrComplete(row) {
  const dateStr = (row[0] || "").toString().trim();
  const rater1 = (row[2] || "").toString().trim();
  const rater2 = (row[3] || "").toString().trim();
  const average = (row[4] || "").toString().trim();

  // Column E (Average): any number or "-" hyphen means rated and complete
  if (average !== "") {
    return true;
  }

  // Also treat as rated if Rater1 or Rater2 already has a score or "-"
  if (rater1 !== "" || rater2 !== "") {
    return true;
  }

  if (dateStr !== "" && rater1 !== "" && rater2 !== "") {
    return true;
  }

  return false;
}

// GET: Returns unrated meals by default, or full chronological meal history when ?view=history
function doGet(e) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const view = e && e.parameter && e.parameter.view
    ? String(e.parameter.view).trim().toLowerCase()
    : "";
  if (view === "history") {
    const forceRefresh = e.parameter.refresh === "1" || e.parameter.refresh === "true";
    return jsonResponse(getHistoryPayload(ss, forceRefresh));
  }

  const allUnratedMeals = [];
  let rater1Name = null;
  let rater2Name = null;

  for (const tabName of TABS) {
    const sheet = getSheetForTab(ss, tabName);
    if (!sheet) continue;

    const lastRow = sheet.getLastRow();
    const tabRaters = lastRow >= 1 ? getTabRaterNames(sheet) : { rater1Name: null, rater2Name: null };
    if (!rater1Name && tabRaters.rater1Name) rater1Name = tabRaters.rater1Name;
    if (!rater2Name && tabRaters.rater2Name) rater2Name = tabRaters.rater2Name;

    if (lastRow < 2) continue;

    const maxRows = lastRow - 1;
    // Read Columns A through E (5 columns: Date, Meal, Rater1, Rater2, Average)
    const values = sheet.getRange(2, 1, maxRows, 5).getDisplayValues();
    const richText = sheet.getRange(2, 2, maxRows, 1).getRichTextValues();
    const cellNotes = sheet.getRange(2, 2, maxRows, 1).getNotes();
    const imageUrlCol = findImageUrlColumn(sheet);
    const storedImageUrls = imageUrlCol > 0
      ? sheet.getRange(2, imageUrlCol, maxRows, 1).getDisplayValues()
      : null;

    for (let i = 0; i < values.length; i++) {
      const row = values[i];
      const mealName = (row[1] || "").toString().trim();
      if (!mealName) continue;

      // Skip any meal that has a number or "-" in Column E (Average)
      if (isRowRatedOrComplete(row)) {
        continue;
      }

      const linkUrl = richText[i][0] ? richText[i][0].getLinkUrl() : null;
      const rawCellNote = cellNotes[i][0] ? String(cellNotes[i][0]).trim() : "";
      const storedImageUrl = storedImageUrls && storedImageUrls[i]
        ? String(storedImageUrls[i][0] || "").trim()
        : "";
      const deliveryWeek =
        tabName === "HelloFresh" && rawCellNote
          ? formatDeliveryWeekLabel(rawCellNote)
          : null;
      const noteImageUrl =
        tabName === "HelloFresh" && rawCellNote
          ? extractImageUrlFromCellNote(rawCellNote)
          : null;
      const isDirectImageLink =
        Boolean(linkUrl) &&
        (/\.(?:jpe?g|png|webp|gif|avif)(?:[?#]|$)/i.test(linkUrl) ||
          /\/wp-content\/uploads\//i.test(linkUrl));
      const validStoredImage =
        storedImageUrl &&
        /^https?:\/\//i.test(storedImageUrl) &&
        (tabName !== "HelloFresh" || !isInvalidHelloFreshPlaceholderImage(storedImageUrl))
          ? storedImageUrl
          : null;
      const imageUrl = isDirectImageLink
        ? linkUrl
        : (validStoredImage || noteImageUrl || resolveMealImage(tabName, mealName, linkUrl));

      allUnratedMeals.push({
        tab: tabName,
        rowNumber: i + 2,
        meal: mealName,
        recipeUrl: isDirectImageLink ? null : (linkUrl || null),
        imageUrl: imageUrl,
        deliveryWeek: deliveryWeek,
        rater1Name: tabRaters.rater1Name,
        rater2Name: tabRaters.rater2Name,
        average: ""
      });
    }
  }

  return jsonResponse({
    rater1Name: rater1Name,
    rater2Name: rater2Name,
    meals: allUnratedMeals
  });
}

function getTabRaterNames(sheet) {
  const headers = sheet.getRange(1, 3, 1, 2).getDisplayValues()[0];
  const colC = (headers[0] || "").toString().trim();
  const colD = (headers[1] || "").toString().trim();
  return {
    rater1Name: colC || null,
    rater2Name: colD || null
  };
}

function formatDeliveryWeekLabel(rawNote) {
  if (!rawNote) return null;
  const firstLine = String(rawNote).split(/\r?\n/)[0].trim();
  if (!firstLine || /^image\s*:/i.test(firstLine)) return null;
  const isoMatch = firstLine.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const monthIdx = Number(isoMatch[2]) - 1;
    const day = Number(isoMatch[3]);
    if (monthIdx >= 0 && monthIdx <= 11 && day) {
      return "Week of " + months[monthIdx] + " " + day;
    }
  }
  return firstLine
    .replace(/^(?:delivery\s*week|delivery)\s*:\s*/i, "Week of ")
    .replace(/,\s*\d{4}$/, "")
    .trim() || null;
}

function extractImageUrlFromCellNote(rawNote) {
  if (!rawNote) return null;
  const match = String(rawNote).match(/^image\s*:\s*(https?:\/\/\S+)/im);
  if (match && match[1] && !isInvalidHelloFreshPlaceholderImage(match[1])) {
    return match[1].trim();
  }
  return null;
}

function isInvalidHelloFreshPlaceholderImage(url) {
  if (!url) return true;
  const lower = String(url).toLowerCase();
  return (
    lower.indexOf("hellofresh-logo") !== -1 ||
    lower.indexOf("hellofresh_box_") !== -1 ||
    lower.indexOf("/cms/raf/") !== -1 ||
    lower.indexOf("/cms/seo/campaign/") !== -1
  );
}

// POST: Writes Date (Col A), Rater1 (Col C), Rater2 (Col D), optional Notes, clears temp notes, & moves row below unrated
// Does NOT write to Column E (Average) — Average is calculated by the formula in the sheet.
function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const body = JSON.parse(e.postData.contents);
    if (body && body.action === "backfillHistoryAndImages") {
      const result = backfillHistoryAndImages(body.maxLookups || 300);
      return jsonResponse({ success: true, result: result });
    }
    if (body && body.action === "importFullHistory") {
      const result = importFullAccountHistory(body);
      return jsonResponse({ success: true, result: result });
    }
    const { tab, rowNumber, meal, date, rater1, rater2, notes } = body;

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = getSheetForTab(ss, tab || "HelloFresh");
    if (!sheet) {
      return jsonResponse({ error: "Tab not found: " + tab });
    }

    const targetRow = findMealRow(sheet, rowNumber, meal);
    if (!targetRow) {
      return jsonResponse({ error: "Meal row not found in " + tab });
    }

    // 1. Write Date (Col A), Rater1 (Col C), Rater2 (Col D) preserving Col B hyperlink & Col E formula
    sheet.getRange(targetRow, 1).setValue(date);

    const tabRaters = getTabRaterNames(sheet);
    const rater1Key = tabRaters.rater1Name ? tabRaters.rater1Name.toLowerCase().replace(/[^a-z0-9]/g, "") : "";
    const rater2Key = tabRaters.rater2Name ? tabRaters.rater2Name.toLowerCase().replace(/[^a-z0-9]/g, "") : "";
    const resolvedRater1 = (rater1 !== undefined && rater1 !== null)
      ? rater1
      : (rater1Key && body[rater1Key] !== undefined ? body[rater1Key] : "");
    const resolvedRater2 = (rater2 !== undefined && rater2 !== null)
      ? rater2
      : (rater2Key && body[rater2Key] !== undefined ? body[rater2Key] : "");

    const rater1Str = (resolvedRater1 !== undefined && resolvedRater1 !== null) ? String(resolvedRater1).trim() : "";
    const rater2Str = (resolvedRater2 !== undefined && resolvedRater2 !== null) ? String(resolvedRater2).trim() : "";
    const rater1Num = Number(rater1Str);
    const rater2Num = Number(rater2Str);
    const hasRater1Num = rater1Str !== "" && rater1Str !== "-" && !isNaN(rater1Num);
    const hasRater2Num = rater2Str !== "" && rater2Str !== "-" && !isNaN(rater2Num);

    sheet.getRange(targetRow, 3).setValue(hasRater1Num ? rater1Num : "-");
    sheet.getRange(targetRow, 4).setValue(hasRater2Num ? rater2Num : "-");

    const notesStr = (notes !== undefined && notes !== null) ? String(notes).trim() : "";
    if (notesStr !== "") {
      const notesCol = findNotesColumn(sheet);
      sheet.getRange(targetRow, notesCol).setValue(notesStr);
    }

    // Preserve any Image URL from the temporary Column B cell note before clearing it
    const existingColBNote = sheet.getRange(targetRow, 2).getNote();
    const noteImageUrl = extractImageUrlFromCellNote(existingColBNote);
    if (noteImageUrl) {
      const imgCol = findOrCreateImageUrlColumn(sheet);
      const currentImgVal = String(sheet.getRange(targetRow, imgCol).getDisplayValue() || "").trim();
      if (!currentImgVal) {
        sheet.getRange(targetRow, imgCol).setValue(noteImageUrl);
      }
    }
    const colBRichText = sheet.getRange(targetRow, 2).getRichTextValue();
    const colBLink = colBRichText ? colBRichText.getLinkUrl() : null;
    const actualMealName = sheet.getRange(targetRow, 2).getDisplayValue().trim() || String(meal || "").trim();

    // Clear temporary delivery week cell note so no residual week data remains after rating
    sheet.getRange(targetRow, 1, 1, 2).clearNote();

    // 2. Move newly rated row right below the remaining unrated rows in this tab
    const lastUnratedRow = findLastUnratedRow(sheet, targetRow);
    if (lastUnratedRow > targetRow) {
      const rowRange = sheet.getRange(targetRow, 1, 1, sheet.getLastColumn());
      sheet.insertRowAfter(lastUnratedRow);
      rowRange.copyTo(sheet.getRange(lastUnratedRow + 1, 1));
      sheet.deleteRow(targetRow);
    }

    // 3. Ensure this delivered/eaten meal is logged in History if sync hasn't logged a matching delivery yet
    try {
      const recipeKey = buildHistoryRecipeKey(sheet.getName(), actualMealName, colBLink);
      appendDeliveredHistoryEntries(
        ss,
        [{
          date: date,
          service: sheet.getName(),
          meal: actualMealName,
          deliveryId: "rated:" + formatHistoryIsoDate(date),
          recipeKey: recipeKey
        }],
        { matchNearbyDays: 7 }
      );
    } catch (historyErr) {
      Logger.log("Warning: failed to log rated meal to History: " + historyErr.message);
    }

    invalidateHistoryCache();
    return jsonResponse({ success: true });
  } catch (err) {
    return jsonResponse({ error: err.message });
  } finally {
    lock.releaseLock();
  }
}

function findNotesColumn(sheet) {
  const scanRows = Math.min(Math.max(sheet.getLastRow(), 1), 5);
  const scanCols = Math.max(sheet.getLastColumn(), 6);
  const values = sheet.getRange(1, 1, scanRows, scanCols).getDisplayValues();
  for (let r = 0; r < values.length; r++) {
    for (let c = 0; c < values[r].length; c++) {
      const header = (values[r][c] || "").toString().trim().toLowerCase();
      if (header === "notes" || header === "note") {
        return c + 1;
      }
    }
  }
  return 6;
}

function resolveMealImage(tabName, mealName, recipeUrl) {
  if (tabName === "YellowPicnic") {
    return null;
  }

  const cache = CacheService.getScriptCache();
  const cacheKey = "img_v2_" + tabName + "_" + Utilities.base64Encode(mealName).slice(0, 50);
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  let imageUrl = null;
  // Extract og:image from the linked HelloFresh recipe page only if it loads cleanly,
  // does not redirect to a different recipe ID, and is not a generic placeholder logo/box.
  if (recipeUrl) {
    try {
      const resp = UrlFetchApp.fetch(recipeUrl, { muteHttpExceptions: true });
      if (resp.getResponseCode() === 200) {
        const html = resp.getContentText();
        const expectedIdMatch = String(recipeUrl).match(/-([a-f0-9]{24})(?:[/?#]|$)/i);
        const canonicalMatch =
          html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i) ||
          html.match(/<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)["']/i);
        let redirectedToDifferentRecipe = false;
        if (expectedIdMatch && canonicalMatch && canonicalMatch[1]) {
          const canonicalIdMatch = canonicalMatch[1].match(/-([a-f0-9]{24})(?:[/?#]|$)/i);
          if (
            canonicalIdMatch &&
            canonicalIdMatch[1].toLowerCase() !== expectedIdMatch[1].toLowerCase()
          ) {
            redirectedToDifferentRecipe = true;
          }
        }

        if (!redirectedToDifferentRecipe) {
          const ogMatch =
            html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
            html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
          if (ogMatch && ogMatch[1] && !isInvalidHelloFreshPlaceholderImage(ogMatch[1])) {
            imageUrl = ogMatch[1].trim();
          }
        }
      }
    } catch (_) {}
  }

  if (imageUrl) {
    cache.put(cacheKey, imageUrl, 21600); // Cache 6 hours
  }
  return imageUrl;
}

function findMealRow(sheet, expectedRow, mealName) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return null;
  if (expectedRow >= 2 && expectedRow <= lastRow) {
    const currentMeal = sheet.getRange(expectedRow, 2).getDisplayValue().trim();
    if (currentMeal === mealName.trim()) return expectedRow;
  }
  const maxRows = lastRow - 1;
  const values = sheet.getRange(2, 1, maxRows, 5).getDisplayValues();
  // Prefer matching an unrated row first
  for (let i = 0; i < values.length; i++) {
    if (values[i][1].trim() === mealName.trim() && !isRowRatedOrComplete(values[i])) {
      return i + 2;
    }
  }
  for (let i = 0; i < values.length; i++) {
    if (values[i][1].trim() === mealName.trim()) return i + 2;
  }
  return null;
}

function findLastUnratedRow(sheet, justRatedRow) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return 1;
  const maxRows = lastRow - 1;
  const values = sheet.getRange(2, 1, maxRows, 5).getDisplayValues();
  let lastUnrated = 1;
  for (let i = 0; i < values.length; i++) {
    const rowNum = i + 2;
    if (rowNum === justRatedRow) continue;
    const row = values[i];
    const mealName = (row[1] || "").toString().trim();
    if (!mealName) continue;
    if (!isRowRatedOrComplete(row)) {
      lastUnrated = rowNum;
    } else {
      break;
    }
  }
  return lastUnrated;
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ============================================================================
// History Tab, Image URL Persistence, Backfill & Fast History Catalog Endpoint
// ============================================================================

function invalidateHistoryCache() {
  try {
    const cache = CacheService.getScriptCache();
    const keys = [HISTORY_CACHE_KEY, HISTORY_CACHE_KEY + "_meta"];
    for (let i = 0; i < 8; i++) {
      keys.push(HISTORY_CACHE_KEY + "_" + i);
    }
    cache.removeAll(keys);
  } catch (_) {}
}

function readChunkedHistoryCache(cache) {
  try {
    const metaRaw = cache.get(HISTORY_CACHE_KEY + "_meta");
    if (!metaRaw) return null;
    const chunkCount = Number(metaRaw);
    if (!chunkCount || chunkCount < 1 || chunkCount > 8) return null;
    const keys = [];
    for (let i = 0; i < chunkCount; i++) {
      keys.push(HISTORY_CACHE_KEY + "_" + i);
    }
    const map = cache.getAll(keys);
    let combined = "";
    for (let i = 0; i < chunkCount; i++) {
      const part = map[keys[i]];
      if (!part) return null;
      combined += part;
    }
    return JSON.parse(combined);
  } catch (_) {
    return null;
  }
}

function writeChunkedHistoryCache(cache, payload) {
  try {
    const serialized = JSON.stringify(payload);
    const chunkSize = 90000;
    const chunkCount = Math.ceil(serialized.length / chunkSize);
    if (chunkCount < 1 || chunkCount > 8) return;
    const entries = {};
    entries[HISTORY_CACHE_KEY + "_meta"] = String(chunkCount);
    for (let i = 0; i < chunkCount; i++) {
      entries[HISTORY_CACHE_KEY + "_" + i] = serialized.slice(i * chunkSize, (i + 1) * chunkSize);
    }
    cache.putAll(entries, 600);
  } catch (_) {}
}

function findImageUrlColumn(sheet) {
  const lastCol = Math.max(sheet.getLastColumn(), 6);
  const scanRows = Math.min(Math.max(sheet.getLastRow(), 1), 3);
  const headers = sheet.getRange(1, 1, scanRows, lastCol).getDisplayValues();
  for (let r = 0; r < headers.length; r++) {
    for (let c = 0; c < headers[r].length; c++) {
      const h = (headers[r][c] || "").toString().trim().toLowerCase().replace(/\s+/g, "");
      if (h === "imageurl" || h === "image" || h === "photourl") {
        return c + 1;
      }
    }
  }
  return -1;
}

function findOrCreateImageUrlColumn(sheet) {
  const existing = findImageUrlColumn(sheet);
  if (existing > 0) return existing;
  const notesCol = findNotesColumn(sheet);
  const targetCol = Math.max(sheet.getLastColumn() + 1, notesCol + 1, 7);
  sheet.getRange(1, targetCol).setValue("Image URL").setFontWeight("bold");
  try {
    sheet.hideColumns(targetCol);
  } catch (_) {}
  return targetCol;
}

function getOrCreateHistorySheet(ss) {
  let sheet = getSheetForTab(ss, HISTORY_TAB_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(HISTORY_TAB_NAME);
    const headers = ["Date", "Service", "Meal", "Delivery ID", "Recipe Key", "Image URL", "Recipe URL"];
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight("bold");
    sheet.setFrozenRows(1);
    try {
      sheet.hideColumns(6, 2);
    } catch (_) {}
    return sheet;
  }
  const existingCols = sheet.getLastColumn();
  if (existingCols < 7) {
    if (existingCols < 6 || !String(sheet.getRange(1, 6).getDisplayValue() || "").trim()) {
      sheet.getRange(1, 6).setValue("Image URL").setFontWeight("bold");
    }
    if (existingCols < 7 || !String(sheet.getRange(1, 7).getDisplayValue() || "").trim()) {
      sheet.getRange(1, 7).setValue("Recipe URL").setFontWeight("bold");
    }
    try {
      sheet.hideColumns(6, 2);
    } catch (_) {}
  }
  return sheet;
}

function normalizeHistoryService(service) {
  const clean = String(service || "").replace(/\s+/g, "").toLowerCase();
  if (clean === "hellofresh") return "HelloFresh";
  if (clean === "yellowpicnic") return "YellowPicnic";
  return String(service || "").trim() || "HelloFresh";
}

function normalizeHistoryMealText(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractHelloFreshRecipeId(url) {
  if (!url) return "";
  const m = String(url).match(/-([a-f0-9]{24})(?:-[a-f0-9]{6,12}\.pdf|[/?#]|$)/i);
  return m && m[1] ? m[1].toLowerCase() : "";
}

function buildHelloFreshCdnImageUrl(imagePathOrUrl) {
  const raw = String(imagePathOrUrl || "").trim();
  if (!raw || isInvalidHelloFreshPlaceholderImage(raw)) return null;
  if (/^https?:\/\//i.test(raw)) {
    const s3Match = raw.match(/https?:\/\/img\.hellofresh\.com\/hellofresh_s3(\/image\/.+)$/i);
    if (s3Match && s3Match[1]) {
      return "https://img.hellofresh.com/f_auto,fl_lossy,q_auto,w_800/hellofresh_s3" + s3Match[1];
    }
    if (/d3hvwccx09j84u\.cloudfront\.net/i.test(raw)) {
      const cfMatch = raw.match(/(\/image\/.+)$/i);
      if (cfMatch && cfMatch[1]) {
        return "https://img.hellofresh.com/f_auto,fl_lossy,q_auto,w_800/hellofresh_s3" + cfMatch[1];
      }
      return null;
    }
    return raw;
  }
  const cleanPath = raw.charAt(0) === "/" ? raw : "/" + raw;
  if (cleanPath.indexOf("/image/") === 0) {
    return "https://img.hellofresh.com/f_auto,fl_lossy,q_auto,w_800/hellofresh_s3" + cleanPath;
  }
  return "https://img.hellofresh.com/f_auto,fl_lossy,q_auto,w_800/hellofresh_s3/image" + cleanPath;
}

function getHelloFreshApiBearerToken() {
  try {
    if (typeof getHelloFreshAccessToken === "function") {
      const token = getHelloFreshAccessToken(PropertiesService.getScriptProperties());
      if (token) return token;
    }
  } catch (err) {
    Logger.log("HelloFresh refresh token unavailable, falling back to public guest token: " + err.message);
  }
  try {
    const resp = UrlFetchApp.fetch("https://www.hellofresh.com/recipes", {
      method: "get",
      muteHttpExceptions: true,
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
      }
    });
    if (resp.getResponseCode() === 200) {
      const html = resp.getContentText();
      const match = html.match(/"access_token"\s*:\s*"([^"]+)"/);
      if (match && match[1]) return match[1];
    }
  } catch (_) {}
  return null;
}

function normalizeAlnumWords(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/['’™®]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function pickBestHelloFreshSearchImage(mealName, items) {
  if (!items || items.length === 0) return null;
  const targetFull = normalizeAlnumWords(mealName);
  const targetBase = normalizeAlnumWords(String(mealName || "").split(/\s+(?:with|in\s+a|plus)\s+/i)[0]);
  const targetTokens = (targetBase || targetFull).split(" ").filter(function (w) { return w.length >= 3; });

  let bestItem = null;
  let bestScore = -1;

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it || (!it.imagePath && !it.image)) continue;
    const candName = normalizeAlnumWords(it.name || "");
    const candFull = normalizeAlnumWords((it.name || "") + " " + (it.headline || ""));
    let score = 0;
    if (candName === targetFull || candName === targetBase || candFull === targetFull) {
      score += 100;
    } else if (candName.indexOf(targetBase) !== -1 || targetBase.indexOf(candName) !== -1) {
      score += 50;
    }
    if (targetTokens.length > 0) {
      let hits = 0;
      for (let t = 0; t < targetTokens.length; t++) {
        if (candFull.indexOf(targetTokens[t]) !== -1) hits++;
      }
      score += Math.round((hits / targetTokens.length) * 40);
    }
    if (score > bestScore) {
      bestScore = score;
      bestItem = it;
    }
  }

  // Require a reasonable match (>= 18 points) or single strong first hit
  if (bestItem && bestScore >= 18) {
    return buildHelloFreshCdnImageUrl(bestItem.imagePath || bestItem.image);
  }
  return null;
}

function buildHistoryRecipeKey(service, mealName, recipeUrlOrId) {
  const normService = normalizeHistoryService(service).toLowerCase();
  const rawRef = String(recipeUrlOrId || "").trim();
  const hfId = /^[a-f0-9]{24}$/i.test(rawRef) ? rawRef.toLowerCase() : extractHelloFreshRecipeId(rawRef);
  if (normService === "hellofresh" && hfId) {
    return "hf:" + hfId;
  }
  return normService + ":" + normalizeHistoryMealText(mealName);
}

function getTodayIsoString() {
  return Utilities.formatDate(
    new Date(),
    Session.getScriptTimeZone() || "America/New_York",
    "yyyy-MM-dd"
  );
}

function parseDateToIsoAndDisplay(rawDate) {
  if (!rawDate) return { iso: "", display: "", sortKey: 0 };
  if (Object.prototype.toString.call(rawDate) === "[object Date]" && !isNaN(rawDate.getTime())) {
    const tz = Session.getScriptTimeZone() || "America/New_York";
    const iso = Utilities.formatDate(rawDate, tz, "yyyy-MM-dd");
    const display = Utilities.formatDate(rawDate, tz, "MM/dd/yyyy");
    return { iso: iso, display: display, sortKey: Number(iso.replace(/-/g, "")) || 0 };
  }
  const str = String(rawDate).trim();
  if (!str) return { iso: "", display: "", sortKey: 0 };

  let y = 0, m = 0, d = 0;
  const isoMatch = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    y = Number(isoMatch[1]);
    m = Number(isoMatch[2]);
    d = Number(isoMatch[3]);
  } else {
    const usMatch = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
    if (usMatch) {
      m = Number(usMatch[1]);
      d = Number(usMatch[2]);
      y = Number(usMatch[3]);
      if (y < 100) y += 2000;
    } else {
      const parsed = new Date(str);
      if (!isNaN(parsed.getTime())) {
        const tz = Session.getScriptTimeZone() || "America/New_York";
        const iso = Utilities.formatDate(parsed, tz, "yyyy-MM-dd");
        const display = Utilities.formatDate(parsed, tz, "MM/dd/yyyy");
        return { iso: iso, display: display, sortKey: Number(iso.replace(/-/g, "")) || 0 };
      }
      return { iso: "", display: str, sortKey: 0 };
    }
  }
  if (!y || m < 1 || m > 12 || d < 1 || d > 31) {
    return { iso: "", display: str, sortKey: 0 };
  }
  const mm = String(m).padStart(2, "0");
  const dd = String(d).padStart(2, "0");
  const iso = y + "-" + mm + "-" + dd;
  return {
    iso: iso,
    display: mm + "/" + dd + "/" + y,
    sortKey: y * 10000 + m * 100 + d
  };
}

function formatHistoryIsoDate(rawDate) {
  return parseDateToIsoAndDisplay(rawDate).iso;
}

function daysBetweenIsoDates(isoA, isoB) {
  if (!isoA || !isoB) return 9999;
  const a = new Date(isoA + "T00:00:00Z").getTime();
  const b = new Date(isoB + "T00:00:00Z").getTime();
  if (isNaN(a) || isNaN(b)) return 9999;
  return Math.abs(Math.round((a - b) / 86400000));
}

/**
 * Returns a Set of Delivery IDs (Column D) already recorded in the History tab
 * for a given service (or all services if serviceFilter is omitted).
 */
function getLoggedHistoryDeliveryIds(ss, serviceFilter) {
  const result = new Set();
  const historySheet = getSheetForTab(ss, HISTORY_TAB_NAME);
  if (!historySheet || historySheet.getLastRow() < 2) return result;
  const targetService = serviceFilter ? normalizeHistoryService(serviceFilter) : "";
  const rows = historySheet.getRange(2, 2, historySheet.getLastRow() - 1, 3).getDisplayValues();
  for (let i = 0; i < rows.length; i++) {
    const svc = normalizeHistoryService(rows[i][0]);
    const deliveryId = String(rows[i][2] || "").trim();
    if (!deliveryId) continue;
    if (!targetService || svc === targetService) {
      result.add(deliveryId);
    }
  }
  return result;
}

/**
 * Appends delivered meal occurrences to the History tab, ignoring future dates
 * and deduplicating by (Service, Delivery ID, Recipe Key) and (Service, Date, Recipe Key).
 * When options.replaceSyntheticWithinDays > 0, replaces matching synthetic backfill/rated
 * rows (including undated synthetic rows) with the real delivery row to avoid double counting.
 */
function appendDeliveredHistoryEntries(ss, entries, options) {
  if (!entries || entries.length === 0) return 0;
  const opts = options || {};
  const matchNearbyDays = Number(opts.matchNearbyDays) || 0;
  const replaceSyntheticWithinDays = Number(opts.replaceSyntheticWithinDays) || 0;
  const todayIso = getTodayIsoString();
  const historySheet = getOrCreateHistorySheet(ss);

  const existingByDeliveryKey = {}; // key -> rowIndex (0-based in existingRows)
  const existingByDateKey = new Set();
  const existingDatesByRecipe = {};
  const syntheticRowsByRecipe = {}; // key -> [{ rowNum, iso, deliveryId, used }]
  const rowReplacements = {}; // rowNum -> [date, service, meal, deliveryId, recipeKey, imageUrl, recipeUrl]

  const lastRow = historySheet.getLastRow();
  let existingMetaCols = null; // [ [imageUrl, recipeUrl], ... ]
  let metaDirty = false;
  if (lastRow >= 2) {
    const existingRows = historySheet.getRange(2, 1, lastRow - 1, 7).getDisplayValues();
    existingMetaCols = existingRows.map(function (r) {
      return [String(r[5] || "").trim(), String(r[6] || "").trim()];
    });
    for (let i = 0; i < existingRows.length; i++) {
      const row = existingRows[i];
      const rowNum = i + 2;
      const dateInfo = parseDateToIsoAndDisplay(row[0]);
      const service = normalizeHistoryService(row[1]);
      const meal = String(row[2] || "").trim();
      const deliveryId = String(row[3] || "").trim();
      const recipeKey = String(row[4] || "").trim() || buildHistoryRecipeKey(service, meal, "");
      const normNameKey = service.toLowerCase() + ":" + normalizeHistoryMealText(meal);
      const baseTitle = normalizeHistoryMealText(meal.split(/\s+(?:with|in\s+a|plus)\s+/i)[0]);
      const baseNameKey = baseTitle ? service.toLowerCase() + ":" + baseTitle : "";
      const isSynthetic = /^(?:backfill|rated):/i.test(deliveryId);

      if (deliveryId) {
        existingByDeliveryKey[service + "|" + deliveryId + "|" + recipeKey] = i;
        existingByDeliveryKey[service + "|" + deliveryId + "|" + normNameKey] = i;
      }
      if (dateInfo.iso && !isSynthetic) {
        existingByDateKey.add(service + "|" + dateInfo.iso + "|" + recipeKey);
        existingByDateKey.add(service + "|" + dateInfo.iso + "|" + normNameKey);
      } else if (dateInfo.iso && replaceSyntheticWithinDays === 0) {
        existingByDateKey.add(service + "|" + dateInfo.iso + "|" + recipeKey);
        existingByDateKey.add(service + "|" + dateInfo.iso + "|" + normNameKey);
      }

      if (dateInfo.iso) {
        if (!existingDatesByRecipe[recipeKey]) existingDatesByRecipe[recipeKey] = [];
        existingDatesByRecipe[recipeKey].push(dateInfo.iso);
        if (!existingDatesByRecipe[normNameKey]) existingDatesByRecipe[normNameKey] = [];
        existingDatesByRecipe[normNameKey].push(dateInfo.iso);
      }

      if (isSynthetic) {
        const synObj = { rowNum: rowNum, iso: dateInfo.iso, deliveryId: deliveryId, used: false };
        const synKeys = [recipeKey, normNameKey];
        if (baseNameKey) synKeys.push(baseNameKey);
        for (let k = 0; k < synKeys.length; k++) {
          if (!syntheticRowsByRecipe[synKeys[k]]) syntheticRowsByRecipe[synKeys[k]] = [];
          syntheticRowsByRecipe[synKeys[k]].push(synObj);
        }
      }
    }
  }

  const rowsToAppend = [];
  let replacedCount = 0;
  let metaUpdatedCount = 0;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || !entry.meal) continue;
    const service = normalizeHistoryService(entry.service);
    const meal = String(entry.meal).replace(/\s+/g, " ").trim();
    if (!meal) continue;

    const dateInfo = parseDateToIsoAndDisplay(entry.date);
    // Strictly exclude future undelivered entries
    if (dateInfo.iso && dateInfo.iso > todayIso) {
      continue;
    }

    const deliveryId = String(entry.deliveryId || "").trim();
    const recipeUrl = String(entry.recipeUrl || "").trim();
    const imageUrl = String(entry.imageUrl || "").trim();
    const recipeKey = String(entry.recipeKey || "").trim() || buildHistoryRecipeKey(service, meal, recipeUrl);
    const normNameKey = service.toLowerCase() + ":" + normalizeHistoryMealText(meal);
    const baseTitle = normalizeHistoryMealText(meal.split(/\s+(?:with|in\s+a|plus)\s+/i)[0]);
    const baseNameKey = baseTitle ? service.toLowerCase() + ":" + baseTitle : "";

    if (deliveryId) {
      const k1 = service + "|" + deliveryId + "|" + recipeKey;
      const k2 = service + "|" + deliveryId + "|" + normNameKey;
      const existingIdx = existingByDeliveryKey[k1] !== undefined
        ? existingByDeliveryKey[k1]
        : existingByDeliveryKey[k2];
      if (existingIdx !== undefined) {
        if (existingMetaCols && existingIdx >= 0 && existingIdx < existingMetaCols.length) {
          let rowChanged = false;
          if (imageUrl && !existingMetaCols[existingIdx][0]) {
            existingMetaCols[existingIdx][0] = imageUrl;
            rowChanged = true;
          }
          if (recipeUrl && !existingMetaCols[existingIdx][1]) {
            existingMetaCols[existingIdx][1] = recipeUrl;
            rowChanged = true;
          }
          if (rowChanged) {
            metaDirty = true;
            metaUpdatedCount++;
          }
        }
        continue;
      }
    }
    if (dateInfo.iso) {
      if (
        existingByDateKey.has(service + "|" + dateInfo.iso + "|" + recipeKey) ||
        existingByDateKey.has(service + "|" + dateInfo.iso + "|" + normNameKey)
      ) {
        continue;
      }
      if (matchNearbyDays > 0) {
        const candidates = [].concat(existingDatesByRecipe[recipeKey] || [], existingDatesByRecipe[normNameKey] || []);
        let matchedNearby = false;
        for (let c = 0; c < candidates.length; c++) {
          if (daysBetweenIsoDates(dateInfo.iso, candidates[c]) <= matchNearbyDays) {
            matchedNearby = true;
            break;
          }
        }
        if (matchedNearby) continue;
      }
    }

    if (deliveryId) {
      existingByDeliveryKey[service + "|" + deliveryId + "|" + recipeKey] = -1;
      existingByDeliveryKey[service + "|" + deliveryId + "|" + normNameKey] = -1;
    }
    if (dateInfo.iso) {
      existingByDateKey.add(service + "|" + dateInfo.iso + "|" + recipeKey);
      existingByDateKey.add(service + "|" + dateInfo.iso + "|" + normNameKey);
      if (!existingDatesByRecipe[recipeKey]) existingDatesByRecipe[recipeKey] = [];
      existingDatesByRecipe[recipeKey].push(dateInfo.iso);
    }

    const rowValues = [
      dateInfo.display || String(entry.date || ""),
      service,
      meal,
      deliveryId,
      recipeKey,
      imageUrl,
      recipeUrl
    ];

    // If this is a real delivery row, upgrade any matching synthetic backfill/rated row instead of duplicating it
    let upgradedSynthetic = false;
    if (replaceSyntheticWithinDays > 0 && !/^(?:backfill|rated):/i.test(deliveryId)) {
      const synCandidates = [].concat(
        syntheticRowsByRecipe[recipeKey] || [],
        syntheticRowsByRecipe[normNameKey] || [],
        baseNameKey ? (syntheticRowsByRecipe[baseNameKey] || []) : []
      );
      let bestSyn = null;
      let bestDist = 99999;
      for (let s = 0; s < synCandidates.length; s++) {
        const syn = synCandidates[s];
        if (!syn || syn.used) continue;
        if (!syn.iso) {
          // Undated synthetic row (e.g. "varies") — always replace with real delivery
          bestSyn = syn;
          bestDist = 0;
          break;
        }
        if (dateInfo.iso) {
          const dist = daysBetweenIsoDates(dateInfo.iso, syn.iso);
          if (dist <= replaceSyntheticWithinDays && dist < bestDist) {
            bestDist = dist;
            bestSyn = syn;
          }
        }
      }
      if (bestSyn) {
        bestSyn.used = true;
        rowReplacements[bestSyn.rowNum] = rowValues;
        upgradedSynthetic = true;
        replacedCount++;
      }
    }

    if (!upgradedSynthetic) {
      rowsToAppend.push(rowValues);
    }
  }

  if (metaDirty && existingMetaCols && existingMetaCols.length > 0) {
    historySheet.getRange(2, 6, existingMetaCols.length, 2).setValues(existingMetaCols);
  }

  const replacementRowNums = Object.keys(rowReplacements).map(Number);
  for (let i = 0; i < replacementRowNums.length; i++) {
    const rNum = replacementRowNums[i];
    historySheet.getRange(rNum, 1, 1, 7).setValues([rowReplacements[rNum]]);
  }

  if (rowsToAppend.length > 0) {
    historySheet.getRange(historySheet.getLastRow() + 1, 1, rowsToAppend.length, 7).setValues(rowsToAppend);
  }
  if (rowsToAppend.length > 0 || replacementRowNums.length > 0 || metaDirty) {
    invalidateHistoryCache();
  }
  return opts.returnDetails
    ? { added: rowsToAppend.length, replaced: replacedCount, metaUpdated: metaUpdatedCount }
    : rowsToAppend.length;
}

/**
 * Orchestrates full historical delivery import from HelloFresh and YellowPicnic accounts.
 * Resumable: skips delivery weeks / order IDs already recorded in the History tab.
 */
function importFullAccountHistory(options) {
  const opts = options || {};
  const service = String(opts.service || "all").toLowerCase();
  const maxHelloFreshWeeks = Math.max(1, Number(opts.maxHelloFreshWeeks) || 60);
  const maxYellowPicnicOrders = Math.max(1, Number(opts.maxYellowPicnicOrders) || 60);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  getOrCreateHistorySheet(ss);

  const summary = {};
  if (service === "all" || service === "hellofresh") {
    if (typeof importFullHelloFreshHistory === "function") {
      summary.helloFresh = importFullHelloFreshHistory(ss, maxHelloFreshWeeks);
    }
  }
  if (service === "all" || service === "yellowpicnic") {
    if (typeof importFullYellowPicnicHistory === "function") {
      summary.yellowPicnic = importFullYellowPicnicHistory(ss, maxYellowPicnicOrders);
    }
  }
  invalidateHistoryCache();
  return summary;
}

function getHistoryPayload(ss, forceRefresh) {
  const cache = CacheService.getScriptCache();
  if (!forceRefresh) {
    const cachedObj = readChunkedHistoryCache(cache);
    if (cachedObj) return cachedObj;
  }

  const todayIso = getTodayIsoString();
  const masterByKey = {};
  const masterByNameKey = {};
  const masterByBaseNameKey = {};
  const allRatedMasters = [];
  let topRater1Name = null;
  let topRater2Name = null;

  for (const tabName of TABS) {
    const sheet = getSheetForTab(ss, tabName);
    if (!sheet) continue;

    const lastRow = sheet.getLastRow();
    const tabRaters = lastRow >= 1 ? getTabRaterNames(sheet) : { rater1Name: null, rater2Name: null };
    if (!topRater1Name && tabRaters.rater1Name) topRater1Name = tabRaters.rater1Name;
    if (!topRater2Name && tabRaters.rater2Name) topRater2Name = tabRaters.rater2Name;
    if (lastRow < 2) continue;

    const notesCol = findNotesColumn(sheet);
    const imageUrlCol = findImageUrlColumn(sheet);
    const maxCol = Math.max(sheet.getLastColumn(), notesCol, imageUrlCol > 0 ? imageUrlCol : 6, 6);
    const maxRows = lastRow - 1;
    const values = sheet.getRange(2, 1, maxRows, maxCol).getDisplayValues();
    const richText = sheet.getRange(2, 2, maxRows, 1).getRichTextValues();

    for (let i = 0; i < values.length; i++) {
      const row = values[i];
      const mealName = String(row[1] || "").trim();
      if (!mealName || mealName.toLowerCase() === "meal" || mealName.toLowerCase() === "meals") continue;

      const linkUrl = richText[i][0] ? richText[i][0].getLinkUrl() : null;
      const isDirectImageLink =
        Boolean(linkUrl) &&
        (/\.(?:jpe?g|png|webp|gif|avif)(?:[?#]|$)/i.test(linkUrl) ||
          /\/wp-content\/uploads\//i.test(linkUrl));
      const storedImageUrl = imageUrlCol > 0 ? String(row[imageUrlCol - 1] || "").trim() : "";
      const validImageUrl = isDirectImageLink
        ? linkUrl
        : (storedImageUrl && /^https?:\/\//i.test(storedImageUrl) &&
            (tabName !== "HelloFresh" || !isInvalidHelloFreshPlaceholderImage(storedImageUrl))
            ? storedImageUrl
            : null);

      const recipeKey = buildHistoryRecipeKey(tabName, mealName, linkUrl);
      const nameKey = tabName.toLowerCase() + ":" + normalizeHistoryMealText(mealName);
      const baseTitle = normalizeHistoryMealText(mealName.split(/\s+(?:with|in\s+a|plus)\s+/i)[0]);
      const baseNameKey = baseTitle ? tabName.toLowerCase() + ":" + baseTitle : "";

      const master = {
        tab: tabName,
        meal: mealName,
        date: String(row[0] || "").trim(),
        rater1: String(row[2] || "").trim(),
        rater2: String(row[3] || "").trim(),
        average: String(row[4] || "").trim(),
        notes: notesCol > 0 ? String(row[notesCol - 1] || "").trim() : "",
        recipeUrl: isDirectImageLink ? null : (linkUrl || null),
        imageUrl: validImageUrl,
        rater1Name: tabRaters.rater1Name,
        rater2Name: tabRaters.rater2Name,
        recipeKey: recipeKey,
        nameKey: nameKey
      };

      if (!masterByKey[recipeKey]) masterByKey[recipeKey] = master;
      if (!masterByNameKey[nameKey]) masterByNameKey[nameKey] = master;
      if (baseNameKey && !masterByBaseNameKey[baseNameKey]) masterByBaseNameKey[baseNameKey] = master;

      if (isRowRatedOrComplete(row)) {
        allRatedMasters.push(master);
      }
    }
  }

  function findMaster(service, mealName, recipeKey) {
    const normService = normalizeHistoryService(service).toLowerCase();
    const nameKey = normService + ":" + normalizeHistoryMealText(mealName);
    const baseTitle = normalizeHistoryMealText(String(mealName || "").split(/\s+(?:with|in\s+a|plus)\s+/i)[0]);
    const baseNameKey = baseTitle ? normService + ":" + baseTitle : "";
    return (
      (recipeKey && masterByKey[recipeKey]) ||
      masterByNameKey[nameKey] ||
      (baseNameKey && masterByBaseNameKey[baseNameKey]) ||
      null
    );
  }

  const rawOccurrences = [];
  const seenRecipeKeysInHistory = new Set();
  const historySheet = getSheetForTab(ss, HISTORY_TAB_NAME);

  if (historySheet && historySheet.getLastRow() >= 2) {
    const hCols = Math.min(Math.max(historySheet.getLastColumn(), 5), 7);
    const hRows = historySheet.getRange(2, 1, historySheet.getLastRow() - 1, hCols).getDisplayValues();
    for (let i = 0; i < hRows.length; i++) {
      const row = hRows[i];
      const mealName = String(row[2] || "").trim();
      if (!mealName) continue;
      const service = normalizeHistoryService(row[1]);
      const dateInfo = parseDateToIsoAndDisplay(row[0]);
      if (dateInfo.iso && dateInfo.iso > todayIso) continue;

      const rawRecipeKey = String(row[4] || "").trim() || buildHistoryRecipeKey(service, mealName, "");
      const rowImg = hCols >= 6 ? String(row[5] || "").trim() : "";
      const rowRecipeUrl = hCols >= 7 ? String(row[6] || "").trim() : "";
      const master = findMaster(service, mealName, rawRecipeKey);
      const canonicalKey = master ? master.recipeKey : rawRecipeKey;

      seenRecipeKeysInHistory.add(canonicalKey);
      seenRecipeKeysInHistory.add(service.toLowerCase() + ":" + normalizeHistoryMealText(mealName));

      rawOccurrences.push({
        id: "h_" + (i + 2) + "_" + canonicalKey,
        tab: master ? master.tab : service,
        meal: master ? master.meal : mealName,
        date: dateInfo.display,
        dateSortKey: dateInfo.sortKey,
        canonicalKey: canonicalKey,
        imageUrl: rowImg || null,
        recipeUrl: rowRecipeUrl || null,
        master: master
      });
    }
  }

  // Fallback: include any rated master rows not yet recorded in the History tab
  for (let i = 0; i < allRatedMasters.length; i++) {
    const master = allRatedMasters[i];
    if (seenRecipeKeysInHistory.has(master.recipeKey) || seenRecipeKeysInHistory.has(master.nameKey)) {
      continue;
    }
    const dateInfo = parseDateToIsoAndDisplay(master.date);
    if (dateInfo.iso && dateInfo.iso > todayIso) continue;

    rawOccurrences.push({
      id: "m_" + i + "_" + master.recipeKey,
      tab: master.tab,
      meal: master.meal,
      date: dateInfo.display,
      dateSortKey: dateInfo.sortKey,
      canonicalKey: master.recipeKey,
      master: master
    });
  }

  // Sort occurrences chronologically (newest first)
  rawOccurrences.sort(function (a, b) {
    if (b.dateSortKey !== a.dateSortKey) return b.dateSortKey - a.dateSortKey;
    return a.meal.localeCompare(b.meal);
  });

  // Aggregate per-recipe counts and ordered date lists
  const countByRecipe = {};
  const datesByRecipe = {};
  for (let i = 0; i < rawOccurrences.length; i++) {
    const occ = rawOccurrences[i];
    const key = occ.canonicalKey;
    countByRecipe[key] = (countByRecipe[key] || 0) + 1;
    if (!datesByRecipe[key]) datesByRecipe[key] = [];
    if (occ.date) datesByRecipe[key].push(occ.date);
  }

  const entries = rawOccurrences.map(function (occ) {
    const master = occ.master;
    const count = countByRecipe[occ.canonicalKey] || 1;
    const item = {
      id: occ.id,
      tab: occ.tab,
      meal: occ.meal,
      date: occ.date,
      dateSortKey: occ.dateSortKey,
      rater1: master ? master.rater1 : "",
      rater2: master ? master.rater2 : "",
      average: master ? master.average : "",
      count: count
    };
    if (master && master.notes) item.notes = master.notes;
    if (count > 1 && datesByRecipe[occ.canonicalKey] && datesByRecipe[occ.canonicalKey].length > 1) {
      item.allDates = datesByRecipe[occ.canonicalKey];
    }
    const resolvedRecipeUrl = (master && master.recipeUrl) || occ.recipeUrl || null;
    const resolvedImageUrl = (master && master.imageUrl) || occ.imageUrl || null;
    if (resolvedRecipeUrl) item.recipeUrl = resolvedRecipeUrl;
    if (resolvedImageUrl) item.imageUrl = resolvedImageUrl;
    if (master && master.rater1Name && master.rater1Name !== topRater1Name) {
      item.rater1Name = master.rater1Name;
    }
    if (master && master.rater2Name && master.rater2Name !== topRater2Name) {
      item.rater2Name = master.rater2Name;
    }
    return item;
  });

  const payload = {
    rater1Name: topRater1Name,
    rater2Name: topRater2Name,
    totalMeals: entries.length,
    uniqueRecipes: Object.keys(countByRecipe).length,
    entries: entries
  };

  writeChunkedHistoryCache(cache, payload);
  return payload;
}

/**
 * One-time (and safely re-runnable) helper to:
 * 1. Create the History tab and backfill all already-rated meals from HelloFresh & YellowPicnic.
 * 2. Backfill the hidden Image URL column on HelloFresh & YellowPicnic tabs using HelloFresh's
 *    Gateway API (parallel batched fetch by recipe ID + search fallback) and YellowPicnic's catalog.
 */
function backfillHistoryAndImages(maxHelloFreshImageLookups) {
  const imageLimit = Math.max(0, Number(maxHelloFreshImageLookups) || 300);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  getOrCreateHistorySheet(ss);

  const historySeedEntries = [];
  let imagesBackfilled = 0;
  let hfIdHits = 0;
  let hfSearchHits = 0;
  let ypCatalogHits = 0;

  const hfUa = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

  for (const tabName of TABS) {
    const sheet = getSheetForTab(ss, tabName);
    if (!sheet || sheet.getLastRow() < 2) continue;

    const imageCol = findOrCreateImageUrlColumn(sheet);
    const maxRows = sheet.getLastRow() - 1;
    const values = sheet.getRange(2, 1, maxRows, 5).getDisplayValues();
    const richText = sheet.getRange(2, 2, maxRows, 1).getRichTextValues();
    const cellNotes = sheet.getRange(2, 2, maxRows, 1).getNotes();
    const existingImages = sheet.getRange(2, imageCol, maxRows, 1).getDisplayValues();
    const updatedImages = existingImages.map(function (r) { return [String(r[0] || "").trim()]; });
    let sheetDirty = false;

    const hfByIdQueue = [];
    const hfSearchQueue = [];
    let ypCatalogMap = null;

    if (tabName === "YellowPicnic" && typeof fetchYellowPicnicAllMealsCatalogImageMap === "function") {
      const rawMap = fetchYellowPicnicAllMealsCatalogImageMap();
      ypCatalogMap = {};
      for (const k of Object.keys(rawMap)) {
        ypCatalogMap[k] = rawMap[k];
        ypCatalogMap[normalizeAlnumWords(k)] = rawMap[k];
      }
    }

    for (let i = 0; i < values.length; i++) {
      const row = values[i];
      const mealName = String(row[1] || "").trim();
      if (!mealName || mealName.toLowerCase() === "meal" || mealName.toLowerCase() === "meals") continue;

      const linkUrl = richText[i][0] ? richText[i][0].getLinkUrl() : null;
      const isDirectImageLink =
        Boolean(linkUrl) &&
        (/\.(?:jpe?g|png|webp|gif|avif)(?:[?#]|$)/i.test(linkUrl) ||
          /\/wp-content\/uploads\//i.test(linkUrl));

      if (isRowRatedOrComplete(row)) {
        const dateStr = String(row[0] || "").trim();
        const iso = formatHistoryIsoDate(dateStr);
        historySeedEntries.push({
          date: dateStr,
          service: tabName,
          meal: mealName,
          deliveryId: "backfill:" + (iso || ("row-" + (i + 2))),
          recipeKey: buildHistoryRecipeKey(tabName, mealName, linkUrl)
        });
      }

      const currentImg = updatedImages[i][0];
      if (currentImg && tabName === "HelloFresh") {
        const optimized = buildHelloFreshCdnImageUrl(currentImg);
        if (optimized && optimized !== currentImg) {
          updatedImages[i][0] = optimized;
          sheetDirty = true;
        }
        continue;
      }
      if (currentImg || isDirectImageLink) continue;

      if (tabName === "HelloFresh") {
        const noteImg = buildHelloFreshCdnImageUrl(extractImageUrlFromCellNote(cellNotes[i][0]));
        if (noteImg) {
          updatedImages[i][0] = noteImg;
          sheetDirty = true;
          imagesBackfilled++;
          continue;
        }
        const recipeId = extractHelloFreshRecipeId(linkUrl);
        if (recipeId) {
          hfByIdQueue.push({ idx: i, mealName: mealName, recipeId: recipeId });
        } else {
          hfSearchQueue.push({ idx: i, mealName: mealName });
        }
      } else if (tabName === "YellowPicnic" && ypCatalogMap) {
        const ypImg =
          ypCatalogMap[normalizeHistoryMealText(mealName)] ||
          ypCatalogMap[normalizeAlnumWords(mealName)] ||
          null;
        if (ypImg) {
          updatedImages[i][0] = ypImg;
          sheetDirty = true;
          imagesBackfilled++;
          ypCatalogHits++;
        }
      }
    }

    if (tabName === "HelloFresh" && (hfByIdQueue.length > 0 || hfSearchQueue.length > 0)) {
      const bearerToken = getHelloFreshApiBearerToken();
      if (bearerToken) {
        const apiHeaders = {
          "User-Agent": hfUa,
          "Authorization": "Bearer " + bearerToken,
          "Accept": "application/json"
        };

        // Batch-fetch HelloFresh recipes by 24-hex ID (25 concurrent requests per batch)
        let lookupsDone = 0;
        const batchSize = 25;
        for (let start = 0; start < hfByIdQueue.length && lookupsDone < imageLimit; start += batchSize) {
          const slice = hfByIdQueue.slice(start, Math.min(start + batchSize, start + (imageLimit - lookupsDone)));
          const reqs = slice.map(function (entry) {
            return {
              url: "https://www.hellofresh.com/gw/recipes/recipes/" + entry.recipeId + "?country=US&locale=en-US",
              method: "get",
              muteHttpExceptions: true,
              headers: apiHeaders
            };
          });
          lookupsDone += slice.length;
          try {
            const resps = UrlFetchApp.fetchAll(reqs);
            for (let r = 0; r < resps.length; r++) {
              const entry = slice[r];
              const resp = resps[r];
              let imgUrl = null;
              if (resp && resp.getResponseCode() === 200) {
                try {
                  const data = JSON.parse(resp.getContentText());
                  imgUrl = buildHelloFreshCdnImageUrl(data.imagePath || data.image);
                } catch (_) {}
              }
              if (imgUrl) {
                updatedImages[entry.idx][0] = imgUrl;
                sheetDirty = true;
                imagesBackfilled++;
                hfIdHits++;
              } else {
                // Fall back to search by meal title if ID didn't return an image
                hfSearchQueue.push({ idx: entry.idx, mealName: entry.mealName });
              }
            }
          } catch (batchErr) {
            Logger.log("Warning: HelloFresh ID batch failed: " + batchErr.message);
          }
        }

        // Batch-search remaining HelloFresh meals by base title
        for (let start = 0; start < hfSearchQueue.length && lookupsDone < imageLimit; start += batchSize) {
          const slice = hfSearchQueue.slice(start, Math.min(start + batchSize, start + (imageLimit - lookupsDone)));
          const reqs = slice.map(function (entry) {
            const baseQuery = String(entry.mealName || "")
              .split(/\s+(?:with|in\s+a|plus)\s+/i)[0]
              .replace(/[™®“”"]/g, "")
              .trim() || entry.mealName;
            return {
              url: "https://www.hellofresh.com/gw/recipes/recipes/search?country=US&locale=en-US&take=5&q=" +
                encodeURIComponent(baseQuery),
              method: "get",
              muteHttpExceptions: true,
              headers: apiHeaders
            };
          });
          lookupsDone += slice.length;
          try {
            const resps = UrlFetchApp.fetchAll(reqs);
            for (let r = 0; r < resps.length; r++) {
              const entry = slice[r];
              const resp = resps[r];
              if (resp && resp.getResponseCode() === 200) {
                try {
                  const data = JSON.parse(resp.getContentText());
                  const imgUrl = pickBestHelloFreshSearchImage(entry.mealName, data.items || []);
                  if (imgUrl) {
                    updatedImages[entry.idx][0] = imgUrl;
                    sheetDirty = true;
                    imagesBackfilled++;
                    hfSearchHits++;
                  }
                } catch (_) {}
              }
            }
          } catch (searchErr) {
            Logger.log("Warning: HelloFresh search batch failed: " + searchErr.message);
          }
        }
      }
    }

    if (sheetDirty) {
      sheet.getRange(2, imageCol, maxRows, 1).setValues(updatedImages);
    }
  }

  const historyAdded = appendDeliveredHistoryEntries(ss, historySeedEntries, { matchNearbyDays: 7 });
  invalidateHistoryCache();
  const summary = {
    historyAdded: historyAdded,
    imagesBackfilled: imagesBackfilled,
    hfIdHits: hfIdHits,
    hfSearchHits: hfSearchHits,
    ypCatalogHits: ypCatalogHits
  };
  Logger.log("Backfill complete: " + JSON.stringify(summary));
  return summary;
}
