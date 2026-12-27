/**
 * YellowPicnic Upcoming Meals Sync
 * Logs into https://yellowpicnic.com/account/, reads the meals selected under "Next Delivery",
 * checks all meal names against the YellowPicnic tab in the Google Sheet, and adds any new
 * unique meal names to the top of the YellowPicnic sheet.
 */
const YELLOW_PICNIC_ACCOUNT_URL = "https://yellowpicnic.com/account/";
const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function syncYellowPicnicUpcomingMeals(maxOrders) {
  const orderCount = Math.max(1, Number(maxOrders) || 1);
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = getSheetForTab(ss, "YellowPicnic");
    if (!sheet) {
      throw new Error("YellowPicnic sheet tab not found.");
    }

    const lastRow = sheet.getLastRow();
    const existingMealRowByNormalizedName = {};

    if (lastRow >= 1) {
      const colBValues = sheet.getRange(1, 2, lastRow, 1).getDisplayValues();
      const colBRichText = sheet.getRange(1, 2, lastRow, 1).getRichTextValues();
      for (let i = 0; i < colBValues.length; i++) {
        const name = normalizeMealName(colBValues[i][0]);
        if (name && name !== "meal" && name !== "meals") {
          const rowNum = i + 1;
          const existingLink = colBRichText[i][0] ? colBRichText[i][0].getLinkUrl() : null;
          if (!existingMealRowByNormalizedName[name]) {
            existingMealRowByNormalizedName[name] = {
              row: rowNum,
              displayText: colBValues[i][0],
              hasLink: Boolean(existingLink)
            };
          }
        }
      }
    }

    // Backfill any unrated top rows on the sheet from the public /all-meals/ catalog if they lack a link
    const catalogMap = fetchYellowPicnicAllMealsCatalogImageMap();
    for (const normKey of Object.keys(existingMealRowByNormalizedName)) {
      const entry = existingMealRowByNormalizedName[normKey];
      if (entry && entry.row > 0 && !entry.hasLink && catalogMap[normKey]) {
        const richText = SpreadsheetApp.newRichTextValue()
          .setText(entry.displayText)
          .setLinkUrl(catalogMap[normKey])
          .build();
        sheet.getRange(entry.row, 2).setRichTextValue(richText);
        entry.hasLink = true;
      }
    }

    const fetchResult = fetchYellowPicnicMealsAndOrders(orderCount);
    const upcomingMeals = fetchResult.upcomingMeals;
    const deliveredHistoryEntries = fetchResult.deliveredHistoryEntries;
    Logger.log("Upcoming meals on YellowPicnic account: " + JSON.stringify(upcomingMeals));

    let historyLogged = 0;
    if (deliveredHistoryEntries && deliveredHistoryEntries.length > 0 && typeof appendDeliveredHistoryEntries === "function") {
      historyLogged = appendDeliveredHistoryEntries(ss, deliveredHistoryEntries);
      Logger.log("Logged " + historyLogged + " delivered YellowPicnic meal(s) to History.");
    }

    if (!upcomingMeals || upcomingMeals.length === 0) {
      Logger.log("No upcoming meals found on YellowPicnic account page.");
      return { synced: 0, historyLogged: historyLogged, addedMeals: [], upcomingMeals: [] };
    }

    // Deduplicate upcoming meals, backfill missing image links on existing rows, and collect new unique meals
    const newUniqueMeals = [];
    for (const item of upcomingMeals) {
      const rawName = typeof item === "string" ? item : item && item.name;
      const imageUrl = typeof item === "object" && item ? item.imageUrl || catalogMap[normalizeMealName(rawName)] || null : null;
      const cleanName = (rawName || "").replace(/\s+/g, " ").trim();
      const norm = normalizeMealName(cleanName);
      if (!norm) continue;

      const existingEntry = existingMealRowByNormalizedName[norm];
      if (existingEntry) {
        if (imageUrl && !existingEntry.hasLink) {
          const richText = SpreadsheetApp.newRichTextValue()
            .setText(existingEntry.displayText || cleanName)
            .setLinkUrl(imageUrl)
            .build();
          sheet.getRange(existingEntry.row, 2).setRichTextValue(richText);
          existingEntry.hasLink = true;
        }
        continue;
      }

      existingMealRowByNormalizedName[norm] = {
        row: -1,
        displayText: cleanName,
        hasLink: Boolean(imageUrl)
      };
      newUniqueMeals.push({ name: cleanName, imageUrl: imageUrl });
    }

    if (newUniqueMeals.length === 0) {
      Logger.log("All upcoming YellowPicnic meals are already on the sheet.");
      return { synced: 0, historyLogged: historyLogged, addedMeals: [], upcomingMeals: upcomingMeals };
    }

    const topMealRow = findFirstMealRow(sheet);
    const maxCols = Math.max(sheet.getLastColumn(), 5);

    // Insert in reverse order at topMealRow so the final top-to-bottom order matches the delivery carousel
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

      // Set Meal Name (+ Image URL hyperlink if available) in Column B; leave Date (Col A), Rater1 (Col C), Rater2 (Col D) empty
      sheet.getRange(topMealRow, 1).clearContent();
      const mealCell = sheet.getRange(topMealRow, 2);
      if (mealItem.imageUrl) {
        const richText = SpreadsheetApp.newRichTextValue()
          .setText(mealItem.name)
          .setLinkUrl(mealItem.imageUrl)
          .build();
        mealCell.setRichTextValue(richText);
      } else {
        mealCell.setValue(mealItem.name);
      }
      sheet.getRange(topMealRow, 3).clearContent();
      sheet.getRange(topMealRow, 4).clearContent();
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
        " new YellowPicnic meal(s) to top of sheet (row " +
        topMealRow +
        "): " +
        JSON.stringify(addedNames)
    );
    return { synced: addedNames.length, historyLogged: historyLogged, addedMeals: addedNames, upcomingMeals: upcomingMeals };
  } finally {
    lock.releaseLock();
  }
}

function fetchYellowPicnicUpcomingMeals(maxOrders) {
  return fetchYellowPicnicMealsAndOrders(maxOrders).upcomingMeals;
}

function fetchYellowPicnicMealsAndOrders(maxOrders) {
  const orderCount = Math.max(1, Number(maxOrders) || 1);
  const scriptProps = PropertiesService.getScriptProperties();
  let username = (scriptProps.getProperty("YELLOW_PICNIC_USERNAME") || "").trim();
  let password = (scriptProps.getProperty("YELLOW_PICNIC_PASSWORD") || "").trim();
  if (!username || !password) {
    throw new Error("Missing YELLOW_PICNIC_USERNAME or YELLOW_PICNIC_PASSWORD in Script Properties.");
  }

  const cookieJar = {};

  // 1. GET https://yellowpicnic.com/account/ to obtain initial cookies and woocommerce-login-nonce
  const getResp = UrlFetchApp.fetch(YELLOW_PICNIC_ACCOUNT_URL, {
    method: "get",
    followRedirects: true,
    muteHttpExceptions: true,
    headers: {
      "User-Agent": BROWSER_USER_AGENT,
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9"
    }
  });

  mergeSetCookies(cookieJar, getResp.getAllHeaders());
  const loginPageHtml = getResp.getContentText();

  const nonceMatch =
    loginPageHtml.match(/name=["']woocommerce-login-nonce["'][^>]*value=["']([^"']+)["']/i) ||
    loginPageHtml.match(/id=["']woocommerce-login-nonce["'][^>]*value=["']([^"']+)["']/i) ||
    loginPageHtml.match(/value=["']([^"']+)["'][^>]*name=["']woocommerce-login-nonce["']/i);

  if (!nonceMatch || !nonceMatch[1]) {
    throw new Error("Could not find woocommerce-login-nonce on YellowPicnic login page.");
  }
  const loginNonce = nonceMatch[1];

  // 2. POST credentials with followRedirects: false so we capture the 302 Set-Cookie headers
  const postPayload = {
    "username": username,
    "password": password,
    "rememberme": "forever",
    "woocommerce-login-nonce": loginNonce,
    "_wp_http_referer": "/account/",
    "login": "Log in"
  };

  const postResp = UrlFetchApp.fetch(YELLOW_PICNIC_ACCOUNT_URL, {
    method: "post",
    payload: postPayload,
    followRedirects: false,
    muteHttpExceptions: true,
    headers: {
      "User-Agent": BROWSER_USER_AGENT,
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Cookie": formatCookieHeader(cookieJar),
      "Origin": "https://yellowpicnic.com",
      "Referer": YELLOW_PICNIC_ACCOUNT_URL
    }
  });

  mergeSetCookies(cookieJar, postResp.getAllHeaders());

  // 3. Fetch the authenticated /account/ dashboard page using the logged-in cookies
  let accountHtml = "";
  const postStatus = postResp.getResponseCode();
  if (postStatus >= 300 && postStatus < 400) {
    const authGetResp = UrlFetchApp.fetch(YELLOW_PICNIC_ACCOUNT_URL, {
      method: "get",
      followRedirects: true,
      muteHttpExceptions: true,
      headers: {
        "User-Agent": BROWSER_USER_AGENT,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Cookie": formatCookieHeader(cookieJar),
        "Referer": YELLOW_PICNIC_ACCOUNT_URL
      }
    });
    mergeSetCookies(cookieJar, authGetResp.getAllHeaders());
    accountHtml = authGetResp.getContentText();
  } else {
    accountHtml = postResp.getContentText();
  }

  // Fail loudly if WooCommerce returned a login error or kept us on the login page
  if (/name=["']woocommerce-login-nonce["']/i.test(accountHtml)) {
    const errMatch = accountHtml.match(
      /<ul[^>]*class=["'][^"']*woocommerce-error[^"']*["'][^>]*>([\s\S]*?)<\/ul>/i
    );
    const errText = errMatch
      ? decodeHtmlEntities(errMatch[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim()
      : "Unknown login error (still on login form).";
    throw new Error("YellowPicnic login failed: " + errText);
  }

  // Build an image map from all meal cards currently rendered on /account/ (selected meals or weekly menu)
  const accountImageMap = extractYellowPicnicImageMap(accountHtml);

  const combinedMeals = [];
  const seenNames = new Set();

  function addMealIfUnique(name, imageUrl) {
    const cleanName = (name || "").replace(/\s+/g, " ").trim();
    const norm = normalizeMealName(cleanName);
    if (!norm || seenNames.has(norm)) return;
    seenNames.add(norm);
    combinedMeals.push({
      name: cleanName,
      imageUrl: imageUrl || accountImageMap[norm] || null
    });
  }

  // 4a. Check the latest locked-in Recent Order(s) (/account/view-order/<id>/)
  const latestOrders = fetchLatestYellowPicnicOrders(accountHtml, cookieJar, orderCount);
  const deliveredHistoryEntries = [];
  for (let o = 0; o < latestOrders.length; o++) {
    const order = latestOrders[o];
    for (let m = 0; m < order.meals.length; m++) {
      addMealIfUnique(order.meals[m], null);
      if (order.isDelivered) {
        deliveredHistoryEntries.push({
          date: order.orderDate,
          service: "YellowPicnic",
          meal: order.meals[m],
          deliveryId: "yp:order-" + order.orderId,
          recipeKey: typeof buildHistoryRecipeKey === "function"
            ? buildHistoryRecipeKey("YellowPicnic", order.meals[m], "")
            : ""
        });
      }
    }
  }

  // 4b. Also check Next Delivery carousel ONLY if it shows user-selected meals (not the 20-item unselected menu)
  const selectedDeliveryMeals = parseYellowPicnicNextDeliveryMeals(accountHtml);
  for (const item of selectedDeliveryMeals) {
    addMealIfUnique(item.name, item.imageUrl);
  }

  return {
    upcomingMeals: combinedMeals,
    deliveredHistoryEntries: deliveredHistoryEntries
  };
}

function fetchLatestYellowPicnicOrderMeals(accountHtml, cookieJar, maxOrders) {
  const orders = fetchLatestYellowPicnicOrders(accountHtml, cookieJar, maxOrders);
  const meals = [];
  for (let i = 0; i < orders.length; i++) {
    for (let j = 0; j < orders[i].meals.length; j++) {
      meals.push(orders[i].meals[j]);
    }
  }
  return meals;
}

function fetchLatestYellowPicnicOrders(accountHtml, cookieJar, maxOrders) {
  if (!accountHtml) return [];
  const limit = Math.max(1, Number(maxOrders) || 1);
  let searchHtml = accountHtml;

  if (limit > 1) {
    try {
      const ordersResp = UrlFetchApp.fetch(YELLOW_PICNIC_ACCOUNT_URL + "orders/", {
        method: "get",
        followRedirects: true,
        muteHttpExceptions: true,
        headers: {
          "User-Agent": BROWSER_USER_AGENT,
          "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Cookie": formatCookieHeader(cookieJar),
          "Referer": YELLOW_PICNIC_ACCOUNT_URL
        }
      });
      if (ordersResp.getResponseCode() === 200) {
        searchHtml = ordersResp.getContentText();
      }
    } catch (_) {}
  } else {
    const ordersSectionMatch = accountHtml.match(
      /<section[^>]*class=["'][^"']*ycwc-panel--orders[^"']*["'][^>]*>([\s\S]*?)<\/section>/i
    );
    if (ordersSectionMatch) {
      searchHtml = ordersSectionMatch[1];
    }
  }

  const orderUrls = [];
  const seenOrders = new Set();
  const orderLinkRegex = /https?:\/\/yellowpicnic\.com\/account\/view-order\/(\d+)\/?/gi;
  let linkMatch;
  while ((linkMatch = orderLinkRegex.exec(searchHtml)) !== null && orderUrls.length < limit) {
    const orderId = linkMatch[1];
    if (!seenOrders.has(orderId)) {
      seenOrders.add(orderId);
      orderUrls.push(linkMatch[0]);
    }
  }

  const orders = [];
  const todayIso = typeof getTodayIsoString === "function"
    ? getTodayIsoString()
    : Utilities.formatDate(new Date(), Session.getScriptTimeZone() || "America/New_York", "yyyy-MM-dd");

  for (let i = 0; i < orderUrls.length; i++) {
    const orderUrl = orderUrls[i];
    const idMatch = orderUrl.match(/view-order\/(\d+)/i);
    const orderId = idMatch ? idMatch[1] : String(i);
    const orderResp = UrlFetchApp.fetch(orderUrl, {
      method: "get",
      followRedirects: true,
      muteHttpExceptions: true,
      headers: {
        "User-Agent": BROWSER_USER_AGENT,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Cookie": formatCookieHeader(cookieJar),
        "Referer": YELLOW_PICNIC_ACCOUNT_URL
      }
    });
    if (orderResp.getResponseCode() !== 200) {
      Logger.log("Warning: failed to fetch YellowPicnic order " + orderUrl + " (HTTP " + orderResp.getResponseCode() + ")");
      continue;
    }

    const orderHtml = orderResp.getContentText();
    const statusMatch = orderHtml.match(/<mark[^>]*class=["'][^"']*order-status[^"']*["'][^>]*>([\s\S]*?)<\/mark>/i);
    const statusText = statusMatch
      ? decodeHtmlEntities(statusMatch[1].replace(/<[^>]+>/g, "")).trim().toLowerCase()
      : "";
    const isCancelled = /cancel|refund|fail|pending|trash/.test(statusText);

    const dateMatch =
      orderHtml.match(/<mark[^>]*class=["'][^"']*order-date[^"']*["'][^>]*>([\s\S]*?)<\/mark>/i) ||
      orderHtml.match(/<time[^>]+datetime=["']([^"']+)["']/i);
    const rawOrderDate = dateMatch
      ? decodeHtmlEntities(dateMatch[1].replace(/<[^>]+>/g, "")).trim()
      : "";
    const parsedOrderDate = typeof parseDateToIsoAndDisplay === "function"
      ? parseDateToIsoAndDisplay(rawOrderDate)
      : { iso: "", display: rawOrderDate };
    const isDelivered =
      !isCancelled &&
      (/completed|delivered/.test(statusText) ||
        (Boolean(parsedOrderDate.iso) && parsedOrderDate.iso <= todayIso));

    const orderMeals = [];
    const labelRegex = /<span[^>]*class=["'][^"']*ycwc-order-item-label[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi;
    let m;
    while ((m = labelRegex.exec(orderHtml)) !== null) {
      const rawText = m[1].replace(/<[^>]+>/g, "");
      const decoded = decodeHtmlEntities(rawText)
        .replace(/\s+x\s+\d+\s*$/i, "")
        .replace(/\s+/g, " ")
        .trim();
      if (decoded) {
        orderMeals.push(decoded);
      }
    }
    Logger.log(
      "Parsed " +
        orderMeals.length +
        " meal(s) from YellowPicnic order #" +
        orderId +
        " (status=" +
        (statusText || "unknown") +
        ", date=" +
        (parsedOrderDate.display || rawOrderDate || "unknown") +
        ", delivered=" +
        isDelivered +
        "): " +
        JSON.stringify(orderMeals)
    );
    orders.push({
      orderId: orderId,
      orderDate: parsedOrderDate.display || rawOrderDate || "",
      status: statusText,
      isDelivered: isDelivered,
      meals: orderMeals
    });
  }

  return orders;
}

function extractYellowPicnicImageMap(html) {
  const map = {};
  if (!html) return map;
  const cardRegex = /<li[^>]*class=["'][^"']*ycwc-meals__card[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi;
  let cardMatch;
  while ((cardMatch = cardRegex.exec(html)) !== null) {
    const cardHtml = cardMatch[1];
    const nameMatch = cardHtml.match(
      /<span[^>]*class=["'][^"']*ycwc-meals__name[^"']*["'][^>]*>([\s\S]*?)<\/span>/i
    );
    if (!nameMatch) continue;
    const decodedName = decodeHtmlEntities(nameMatch[1].replace(/<[^>]+>/g, ""))
      .replace(/\s+/g, " ")
      .trim();
    const norm = normalizeMealName(decodedName);
    if (!norm || map[norm]) continue;

    const imageUrl = extractCardImageUrl(cardHtml);
    if (imageUrl) {
      map[norm] = imageUrl;
    }
  }
  return map;
}

function extractCardImageUrl(cardHtml) {
  const dataSrcMatch = cardHtml.match(/<img[^>]+data-src=["'](https?:\/\/[^"']+)["']/i);
  if (dataSrcMatch && dataSrcMatch[1]) {
    return decodeHtmlEntities(dataSrcMatch[1]).trim();
  }
  const srcMatches = cardHtml.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/gi);
  if (srcMatches && srcMatches.length > 0) {
    const urlMatch = srcMatches[0].match(/src=["'](https?:\/\/[^"']+)["']/i);
    if (urlMatch && urlMatch[1]) {
      return decodeHtmlEntities(urlMatch[1]).trim();
    }
  }
  return null;
}

function parseYellowPicnicNextDeliveryMeals(accountHtml) {
  if (!accountHtml) return [];

  const deliverySectionMatch = accountHtml.match(
    /<section[^>]*class=["'][^"']*ycwc-card--delivery[^"']*["'][^>]*>([\s\S]*?)<\/section>/i
  );
  if (!deliverySectionMatch) return [];
  const targetHtml = deliverySectionMatch[1];

  // When a delivery is locked in and the next week hasn't been customized yet,
  // YellowPicnic renders the full 20-item unselected menu ("Choose this week's meals" / aria-label="This week's menu").
  // Skip scraping the delivery carousel in that state so we don't insert all 20 unselected menu items.
  if (
    /ycwc-choose-head/i.test(targetHtml) ||
    /aria-label=["']This week['’]s menu["']/i.test(targetHtml)
  ) {
    Logger.log("Next Delivery carousel is currently showing the full unselected menu; skipping carousel cards.");
    return [];
  }

  const meals = [];
  const cardRegex = /<li[^>]*class=["'][^"']*ycwc-meals__card[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi;
  let cardMatch;
  while ((cardMatch = cardRegex.exec(targetHtml)) !== null) {
    const cardHtml = cardMatch[1];
    const nameMatch = cardHtml.match(
      /<span[^>]*class=["'][^"']*ycwc-meals__name[^"']*["'][^>]*>([\s\S]*?)<\/span>/i
    );
    if (!nameMatch) continue;

    const rawText = nameMatch[1].replace(/<[^>]+>/g, "");
    const decodedName = decodeHtmlEntities(rawText).replace(/\s+/g, " ").trim();
    if (!decodedName) continue;

    meals.push({
      name: decodedName,
      imageUrl: extractCardImageUrl(cardHtml)
    });
  }

  return meals;
}

function fetchYellowPicnicAllMealsCatalogImageMap() {
  const map = {};
  try {
    const resp = UrlFetchApp.fetch("https://yellowpicnic.com/all-meals/", {
      method: "get",
      followRedirects: true,
      muteHttpExceptions: true,
      headers: {
        "User-Agent": BROWSER_USER_AGENT
      }
    });
    const html = resp.getContentText();
    const imgRegex = /alt=["']([^"']+)["'][^>]+data-src=["'](https:\/\/yellowpicnic\.com\/wp-content\/uploads\/[^"']+)["']/gi;
    let m;
    while ((m = imgRegex.exec(html)) !== null) {
      const name = normalizeMealName(decodeHtmlEntities(m[1]));
      const url = decodeHtmlEntities(m[2]).trim();
      if (name && url && !map[name]) {
        map[name] = url;
      }
    }
  } catch (_) {}
  return map;
}

function mergeSetCookies(cookieJar, allHeaders) {
  if (!allHeaders) return;
  let setCookieHeader = null;
  if (typeof allHeaders === "object" && !Array.isArray(allHeaders)) {
    for (const k of Object.keys(allHeaders)) {
      if (String(k).toLowerCase() === "set-cookie") {
        setCookieHeader = allHeaders[k];
        break;
      }
    }
  } else {
    setCookieHeader = allHeaders;
  }
  if (!setCookieHeader) return;
  const rawList = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const cookieStr of rawList) {
    const raw = String(cookieStr);
    // Skip deletion/expired cookies and admin-only path cookies
    if (/;\s*max-age\s*=\s*0(?:;|$)/i.test(raw)) continue;
    const pathMatch = raw.match(/;\s*path\s*=\s*([^;]+)/i);
    if (pathMatch) {
      const cookiePath = pathMatch[1].trim();
      if (cookiePath.indexOf("/wp-admin") === 0 || cookiePath.indexOf("/wp-content") === 0) {
        continue;
      }
    }
    const firstPair = raw.split(";")[0].trim();
    const eqIdx = firstPair.indexOf("=");
    if (eqIdx > 0) {
      const name = firstPair.substring(0, eqIdx).trim();
      const value = firstPair.substring(eqIdx + 1).trim();
      if (value && value !== "deleted" && value !== "%20") {
        cookieJar[name] = value;
      }
    }
  }
}

function formatCookieHeader(cookieJar) {
  return Object.keys(cookieJar)
    .map(function (k) {
      return k + "=" + cookieJar[k];
    })
    .join("; ");
}

function decodeHtmlEntities(str) {
  if (!str) return "";
  return String(str)
    .replace(/&#(\d+);/g, function (_, dec) {
      return String.fromCharCode(Number(dec));
    })
    .replace(/&#x([0-9a-fA-F]+);/g, function (_, hex) {
      return String.fromCharCode(parseInt(hex, 16));
    })
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ");
}

function normalizeMealName(name) {
  return (name || "")
    .toString()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function findFirstMealRow(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return 3;

  const scanCount = Math.min(lastRow, 15);
  const values = sheet.getRange(1, 1, scanCount, 2).getDisplayValues();
  let headerRow = 1;

  for (let i = 0; i < values.length; i++) {
    const colA = normalizeMealName(values[i][0]);
    const colB = normalizeMealName(values[i][1]);
    if (colA === "date" || colB === "meal" || colB === "meals") {
      headerRow = i + 1;
    }
  }

  for (let r = headerRow + 1; r <= scanCount; r++) {
    const colB = normalizeMealName(values[r - 1][1]);
    if (colB && colB !== "meal" && colB !== "meals") {
      return r;
    }
  }

  return Math.max(headerRow + 1, 3);
}

/**
 * Logs into YellowPicnic, crawls all paginated /account/orders/<page>/ pages as far back
 * as available, skips order IDs already recorded in History, batch-fetches order pages via
 * UrlFetchApp.fetchAll, and logs all delivered meals into the History tab.
 */
function importFullYellowPicnicHistory(ss, maxOrdersPerRun) {
  const spreadsheet = ss || SpreadsheetApp.getActiveSpreadsheet();
  const limitOrders = Math.max(1, Number(maxOrdersPerRun) || 60);
  const scriptProps = PropertiesService.getScriptProperties();
  const username = (scriptProps.getProperty("YELLOW_PICNIC_USERNAME") || "").trim();
  const password = (scriptProps.getProperty("YELLOW_PICNIC_PASSWORD") || "").trim();
  if (!username || !password) {
    throw new Error("Missing YELLOW_PICNIC_USERNAME or YELLOW_PICNIC_PASSWORD in Script Properties.");
  }

  const cookieJar = {};
  const getResp = UrlFetchApp.fetch(YELLOW_PICNIC_ACCOUNT_URL, {
    method: "get",
    followRedirects: true,
    muteHttpExceptions: true,
    headers: {
      "User-Agent": BROWSER_USER_AGENT,
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9"
    }
  });
  mergeSetCookies(cookieJar, getResp.getAllHeaders());
  const loginPageHtml = getResp.getContentText();
  const nonceMatch =
    loginPageHtml.match(/name=["']woocommerce-login-nonce["'][^>]*value=["']([^"']+)["']/i) ||
    loginPageHtml.match(/id=["']woocommerce-login-nonce["'][^>]*value=["']([^"']+)["']/i) ||
    loginPageHtml.match(/value=["']([^"']+)["'][^>]*name=["']woocommerce-login-nonce["']/i);
  if (!nonceMatch || !nonceMatch[1]) {
    throw new Error("Could not find woocommerce-login-nonce on YellowPicnic login page.");
  }

  const postResp = UrlFetchApp.fetch(YELLOW_PICNIC_ACCOUNT_URL, {
    method: "post",
    payload: {
      "username": username,
      "password": password,
      "rememberme": "forever",
      "woocommerce-login-nonce": nonceMatch[1],
      "_wp_http_referer": "/account/",
      "login": "Log in"
    },
    followRedirects: false,
    muteHttpExceptions: true,
    headers: {
      "User-Agent": BROWSER_USER_AGENT,
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Cookie": formatCookieHeader(cookieJar),
      "Origin": "https://yellowpicnic.com",
      "Referer": YELLOW_PICNIC_ACCOUNT_URL
    }
  });
  mergeSetCookies(cookieJar, postResp.getAllHeaders());

  const authHeaders = {
    "User-Agent": BROWSER_USER_AGENT,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Cookie": formatCookieHeader(cookieJar),
    "Referer": YELLOW_PICNIC_ACCOUNT_URL
  };

  // Crawl paginated WooCommerce orders list: /account/orders/, /account/orders/2/, /account/orders/3/, ...
  const allOrderEntries = []; // [{ orderId, orderUrl }]
  const seenOrderIds = new Set();
  let pagesCrawled = 0;

  for (let page = 1; page <= 50; page++) {
    const pageUrl = page === 1
      ? YELLOW_PICNIC_ACCOUNT_URL + "orders/"
      : YELLOW_PICNIC_ACCOUNT_URL + "orders/" + page + "/";
    const resp = UrlFetchApp.fetch(pageUrl, {
      method: "get",
      followRedirects: true,
      muteHttpExceptions: true,
      headers: authHeaders
    });
    if (resp.getResponseCode() !== 200) break;
    const html = resp.getContentText();
    if (page === 1 && /name=["']woocommerce-login-nonce["']/i.test(html)) {
      throw new Error("YellowPicnic login failed while fetching order history.");
    }
    pagesCrawled++;

    const orderLinkRegex = /https?:\/\/yellowpicnic\.com\/account\/view-order\/(\d+)\/?/gi;
    let m;
    let foundNewOnPage = 0;
    while ((m = orderLinkRegex.exec(html)) !== null) {
      const orderId = m[1];
      if (!seenOrderIds.has(orderId)) {
        seenOrderIds.add(orderId);
        allOrderEntries.push({ orderId: orderId, orderUrl: m[0] });
        foundNewOnPage++;
      }
    }
    if (foundNewOnPage === 0) break;
  }

  const loggedDeliveryIds = typeof getLoggedHistoryDeliveryIds === "function"
    ? getLoggedHistoryDeliveryIds(spreadsheet, "YellowPicnic")
    : new Set();

  const unloggedOrders = allOrderEntries.filter(function (o) {
    return !loggedDeliveryIds.has("yp:order-" + o.orderId);
  });

  const targetOrders = unloggedOrders.slice(0, limitOrders);
  const todayIso = typeof getTodayIsoString === "function"
    ? getTodayIsoString()
    : Utilities.formatDate(new Date(), Session.getScriptTimeZone() || "America/New_York", "yyyy-MM-dd");

  const historyEntries = [];
  const parsedDates = [];
  let deliveredOrdersCount = 0;
  let skippedOrdersCount = 0;
  const batchSize = 15;

  for (let start = 0; start < targetOrders.length; start += batchSize) {
    const slice = targetOrders.slice(start, start + batchSize);
    const reqs = slice.map(function (o) {
      return {
        url: o.orderUrl,
        method: "get",
        followRedirects: true,
        muteHttpExceptions: true,
        headers: authHeaders
      };
    });
    const resps = UrlFetchApp.fetchAll(reqs);
    for (let r = 0; r < resps.length; r++) {
      const orderMeta = slice[r];
      const resp = resps[r];
      if (!resp || resp.getResponseCode() !== 200) {
        skippedOrdersCount++;
        continue;
      }
      const orderHtml = resp.getContentText();
      const statusMatch = orderHtml.match(/<mark[^>]*class=["'][^"']*order-status[^"']*["'][^>]*>([\s\S]*?)<\/mark>/i);
      const statusText = statusMatch
        ? decodeHtmlEntities(statusMatch[1].replace(/<[^>]+>/g, "")).trim().toLowerCase()
        : "";
      const isCancelled = /cancel|refund|fail|pending|trash/.test(statusText);

      const dateMatch =
        orderHtml.match(/<mark[^>]*class=["'][^"']*order-date[^"']*["'][^>]*>([\s\S]*?)<\/mark>/i) ||
        orderHtml.match(/<time[^>]+datetime=["']([^"']+)["']/i);
      const rawOrderDate = dateMatch
        ? decodeHtmlEntities(dateMatch[1].replace(/<[^>]+>/g, "")).trim()
        : "";
      const parsedOrderDate = typeof parseDateToIsoAndDisplay === "function"
        ? parseDateToIsoAndDisplay(rawOrderDate)
        : { iso: "", display: rawOrderDate };
      const isDelivered =
        !isCancelled &&
        (/completed|delivered/.test(statusText) ||
          (Boolean(parsedOrderDate.iso) && parsedOrderDate.iso <= todayIso));

      if (!isDelivered) {
        skippedOrdersCount++;
        continue;
      }
      deliveredOrdersCount++;
      if (parsedOrderDate.iso) parsedDates.push(parsedOrderDate.iso);

      const labelRegex = /<span[^>]*class=["'][^"']*ycwc-order-item-label[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi;
      let m;
      while ((m = labelRegex.exec(orderHtml)) !== null) {
        const rawText = m[1].replace(/<[^>]+>/g, "");
        const decoded = decodeHtmlEntities(rawText)
          .replace(/\s+x\s+\d+\s*$/i, "")
          .replace(/\s+/g, " ")
          .trim();
        if (decoded) {
          historyEntries.push({
            date: parsedOrderDate.display || rawOrderDate || "",
            service: "YellowPicnic",
            meal: decoded,
            deliveryId: "yp:order-" + orderMeta.orderId,
            recipeKey: typeof buildHistoryRecipeKey === "function"
              ? buildHistoryRecipeKey("YellowPicnic", decoded, "")
              : ""
          });
        }
      }
    }
  }

  const writeRes = typeof appendDeliveredHistoryEntries === "function"
    ? appendDeliveredHistoryEntries(spreadsheet, historyEntries, {
        replaceSyntheticWithinDays: 14,
        returnDetails: true
      })
    : { added: 0, replaced: 0 };

  parsedDates.sort();
  return {
    pagesCrawled: pagesCrawled,
    totalOrdersFound: allOrderEntries.length,
    alreadyLoggedOrders: allOrderEntries.length - unloggedOrders.length,
    ordersProcessedThisRun: targetOrders.length,
    deliveredOrdersThisRun: deliveredOrdersCount,
    skippedOrdersThisRun: skippedOrdersCount,
    remainingOrders: Math.max(0, unloggedOrders.length - targetOrders.length),
    mealsFoundThisRun: historyEntries.length,
    historyRowsAdded: writeRes.added,
    syntheticRowsReplaced: writeRes.replaced,
    oldestOrderDate: parsedDates.length > 0 ? parsedDates[0] : null,
    newestOrderDate: parsedDates.length > 0 ? parsedDates[parsedDates.length - 1] : null
  };
}
