/**
 * Google Apps Script Backend for Today's Table (HelloFresh + YellowPicnic)
 * Spreadsheet ID: YOUR_SPREADSHEET_ID
 */
const TABS = ["HelloFresh", "YellowPicnic"];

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

// GET: Returns a single unified list of unrated meals across HelloFresh & YellowPicnic
// along with the dynamic rater names from Row 1 Columns C & D.
function doGet(e) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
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
      const imageUrl = isDirectImageLink
        ? linkUrl
        : (noteImageUrl || resolveMealImage(tabName, mealName, linkUrl));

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
