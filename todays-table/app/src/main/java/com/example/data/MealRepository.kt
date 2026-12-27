package com.example.data

import android.content.Context
import coil.annotation.ExperimentalCoilApi
import coil.imageLoader
import coil.memory.MemoryCache
import com.example.BuildConfig
import com.example.model.HistoryCatalog
import com.example.model.HistoryMealEntry
import com.example.model.MealImageState
import com.example.model.RateMealRequest
import com.example.model.RaterNames
import com.example.model.UnratedMeal
import java.io.File
import java.io.IOException
import java.net.URLEncoder
import java.util.Locale
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

class MealRepository(private val context: Context) {

    companion object {
        val DEFAULT_WEB_APP_URL: String
            get() = BuildConfig.DEFAULT_WEB_APP_URL
        val DEFAULT_GOOGLE_SHEET_URL: String
            get() = BuildConfig.DEFAULT_GOOGLE_SHEET_URL
        val DEFAULT_RATER1_NAME: String
            get() = BuildConfig.DEFAULT_RATER1_NAME.trim().ifBlank { "Rater 1" }
        val DEFAULT_RATER2_NAME: String
            get() = BuildConfig.DEFAULT_RATER2_NAME.trim().ifBlank { "Rater 2" }

        private const val PREFS_NAME = "meal_rater_prefs"
        private const val KEY_WEB_APP_URL = "web_app_url"
        private const val KEY_GOOGLE_SHEET_URL = "google_sheet_url"
        private const val KEY_CACHED_MEALS_JSON = "cached_unrated_meals_v7"
        private const val KEY_CACHED_RATER1_NAME = "cached_rater1_name_v1"
        private const val KEY_CACHED_RATER2_NAME = "cached_rater2_name_v1"
        private const val KEY_URL_CACHE_PREFIX = "hf_img_url_v6_"
        private const val KEY_LOCALLY_COMPLETED_MEALS = "locally_completed_meals_v1"
        private const val HISTORY_CACHE_FILE_NAME = "meal_history_v1.json"

        private val AVERAGE_KEYS = setOf(
            "average", "avg", "columne", "cole", "col_e", "e", "average_rating", "mealaverage"
        )
        private val RATING_KEYS = setOf(
            "rater1", "rater2", "columnc", "colc", "col_c", "columnd", "cold", "col_d"
        )

        internal data class PendingSubmission(
            val id: Long,
            val meal: UnratedMeal
        )

        private val backgroundSubmissionScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        private val submissionMutex = Mutex()
        private val pendingIdCounter = AtomicLong(0L)
        private val mutationGeneration = AtomicLong(0L)
        private val _pendingSubmissions = MutableStateFlow<List<PendingSubmission>>(emptyList())
    }

    private val prefs by lazy {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    }

    private val httpClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(30, TimeUnit.SECONDS)
            .readTimeout(45, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .followRedirects(true)
            .followSslRedirects(true)
            .build()
    }

    private val postNoRedirectClient: OkHttpClient by lazy {
        httpClient.newBuilder()
            .followRedirects(false)
            .followSslRedirects(false)
            .build()
    }

    @Volatile
    var lastAppsScriptIncludedColumnE: Boolean = false
        private set

    fun getCachedRaterNames(): RaterNames {
        val rater1 = prefs.getString(KEY_CACHED_RATER1_NAME, null)
            ?.trim()
            ?.takeIf { it.isNotBlank() }
            ?: DEFAULT_RATER1_NAME
        val rater2 = prefs.getString(KEY_CACHED_RATER2_NAME, null)
            ?.trim()
            ?.takeIf { it.isNotBlank() }
            ?: DEFAULT_RATER2_NAME
        return RaterNames(rater1 = rater1, rater2 = rater2)
    }

    private fun saveRaterNames(rater1: String?, rater2: String?) {
        val clean1 = rater1?.trim()?.takeIf { it.isNotBlank() }
        val clean2 = rater2?.trim()?.takeIf { it.isNotBlank() }
        if (clean1 == null && clean2 == null) return
        val editor = prefs.edit()
        if (clean1 != null) editor.putString(KEY_CACHED_RATER1_NAME, clean1)
        if (clean2 != null) editor.putString(KEY_CACHED_RATER2_NAME, clean2)
        editor.apply()
    }

    fun getSavedWebAppUrl(): String {
        return prefs.getString(KEY_WEB_APP_URL, DEFAULT_WEB_APP_URL)
            ?.takeIf { it.isNotBlank() }
            ?: DEFAULT_WEB_APP_URL
    }

    fun saveWebAppUrl(url: String) {
        val trimmed = url.trim()
        if (extractSpreadsheetId(trimmed) != null && !trimmed.contains("script.google.com")) {
            saveGoogleSheetUrl(trimmed)
            return
        }
        prefs.edit()
            .putString(KEY_WEB_APP_URL, trimmed.ifBlank { DEFAULT_WEB_APP_URL })
            .remove(KEY_CACHED_MEALS_JSON)
            .remove(KEY_CACHED_RATER1_NAME)
            .remove(KEY_CACHED_RATER2_NAME)
            .apply()
        clearHistoryCache()
    }

    fun getSavedGoogleSheetUrl(): String {
        return prefs.getString(KEY_GOOGLE_SHEET_URL, DEFAULT_GOOGLE_SHEET_URL)
            ?.trim()
            ?.takeIf { it.isNotBlank() }
            ?: DEFAULT_GOOGLE_SHEET_URL
    }

    fun saveGoogleSheetUrl(url: String) {
        prefs.edit()
            .putString(KEY_GOOGLE_SHEET_URL, url.trim())
            .remove(KEY_CACHED_MEALS_JSON)
            .remove(KEY_CACHED_RATER1_NAME)
            .remove(KEY_CACHED_RATER2_NAME)
            .apply()
        clearHistoryCache()
    }

    fun clearLocallyCompletedMeals() {
        prefs.edit().remove(KEY_LOCALLY_COMPLETED_MEALS).apply()
    }

    internal fun normalizeTabMealKey(tab: String, mealName: String): String {
        val cleanTab = tab.replace(" ", "").lowercase(Locale.US)
        val cleanMeal = mealName.trim().lowercase(Locale.US).replace(Regex("\\s+"), " ")
        return "${cleanTab}::$cleanMeal"
    }

    internal val pendingSubmissions: StateFlow<List<PendingSubmission>>
        get() = _pendingSubmissions.asStateFlow()

    fun hasPendingSubmissions(): Boolean = _pendingSubmissions.value.isNotEmpty()

    fun currentMutationGeneration(): Long = mutationGeneration.get()

    fun isMealPending(meal: UnratedMeal): Boolean {
        return _pendingSubmissions.value.any { p ->
            p.meal.tab.equals(meal.tab, ignoreCase = true) &&
                p.meal.rowNumber == meal.rowNumber &&
                p.meal.meal.trim().equals(meal.meal.trim(), ignoreCase = true)
        }
    }

    internal fun excludePendingMeals(
        meals: List<UnratedMeal>,
        pending: List<PendingSubmission> = _pendingSubmissions.value
    ): List<UnratedMeal> {
        if (pending.isEmpty()) return meals
        val remainingPending = pending.toMutableList()
        val result = mutableListOf<UnratedMeal>()
        for (meal in meals) {
            var matchIdx = remainingPending.indexOfFirst { p ->
                p.meal.tab.equals(meal.tab, ignoreCase = true) &&
                    p.meal.rowNumber == meal.rowNumber &&
                    p.meal.meal.trim().equals(meal.meal.trim(), ignoreCase = true)
            }
            if (matchIdx < 0) {
                val normKey = normalizeTabMealKey(meal.tab, meal.meal)
                matchIdx = remainingPending.indexOfFirst { p ->
                    normalizeTabMealKey(p.meal.tab, p.meal.meal) == normKey
                }
            }
            if (matchIdx >= 0) {
                remainingPending.removeAt(matchIdx)
            } else {
                result.add(meal)
            }
        }
        return result
    }

    fun enqueueRatingSubmission(
        webAppUrl: String,
        meal: UnratedMeal,
        ratingRequest: RateMealRequest
    ): Deferred<Result<Unit>> {
        val entryId = pendingIdCounter.incrementAndGet()
        _pendingSubmissions.update { it + PendingSubmission(id = entryId, meal = meal) }
        mutationGeneration.incrementAndGet()

        return backgroundSubmissionScope.async {
            submissionMutex.withLock {
                try {
                    submitRating(webAppUrl, ratingRequest)
                    invalidateCacheAfterRating(meal)
                    Result.success(Unit)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    Result.failure(e)
                } finally {
                    _pendingSubmissions.update { list -> list.filterNot { it.id == entryId } }
                    mutationGeneration.incrementAndGet()
                }
            }
        }
    }

    fun getCachedUnratedMeals(): List<UnratedMeal>? {
        val rawJson = prefs.getString(KEY_CACHED_MEALS_JSON, null) ?: return null
        return runCatching {
            val arr = JSONArray(rawJson)
            val list = mutableListOf<UnratedMeal>()
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val mealName = obj.optString("meal", "").trim()
                if (mealName.isBlank()) continue
                if (isMealCompletedInJsonItem(obj)) continue
                val tab = obj.optString("tab", "HelloFresh")
                val isYellowPicnic = tab.replace(" ", "").equals("YellowPicnic", ignoreCase = true)
                val rawImageUrl = obj.optString("imageUrl", "").trim().takeIf { it.isNotBlank() }
                val rawRecipeUrl = obj.optString("recipeUrl", "").trim().takeIf { it.isNotBlank() }
                val deliveryWeek = obj.optString("deliveryWeek", "").trim().takeIf { it.isNotBlank() }
                val rater1Name = obj.optString("rater1Name", "").trim().takeIf { it.isNotBlank() }
                val rater2Name = obj.optString("rater2Name", "").trim().takeIf { it.isNotBlank() }
                val resolvedImageUrl = if (isYellowPicnic) {
                    rawImageUrl?.takeIf { isYellowPicnicProductImageUrl(it) }
                        ?: rawRecipeUrl?.takeIf { isYellowPicnicProductImageUrl(it) }
                } else {
                    rawImageUrl
                }
                list.add(
                    UnratedMeal(
                        tab = tab,
                        rowNumber = obj.optInt("rowNumber", i + 2),
                        meal = mealName,
                        recipeUrl = rawRecipeUrl?.takeUnless { isYellowPicnic && isYellowPicnicProductImageUrl(it) },
                        imageUrl = resolvedImageUrl,
                        deliveryWeek = deliveryWeek,
                        rater1Name = rater1Name,
                        rater2Name = rater2Name
                    )
                )
            }
            excludePendingMeals(list)
        }.getOrNull()
    }

    fun saveCachedUnratedMeals(meals: List<UnratedMeal>) {
        runCatching {
            val arr = JSONArray()
            meals.forEach { meal ->
                arr.put(
                    JSONObject().apply {
                        put("tab", meal.tab)
                        put("rowNumber", meal.rowNumber)
                        put("meal", meal.meal)
                        put("recipeUrl", meal.recipeUrl.orEmpty())
                        put(
                            "imageUrl",
                            if (meal.isYellowPicnic) {
                                meal.imageUrl?.takeIf { isYellowPicnicProductImageUrl(it) }.orEmpty()
                            } else {
                                meal.imageUrl.orEmpty()
                            }
                        )
                        put("deliveryWeek", meal.deliveryWeek.orEmpty())
                        put("rater1Name", meal.rater1Name.orEmpty())
                        put("rater2Name", meal.rater2Name.orEmpty())
                    }
                )
            }
            prefs.edit().putString(KEY_CACHED_MEALS_JSON, arr.toString()).apply()
            pruneStaleImageCaches(meals)
        }
    }

    fun invalidateCacheAfterRating(ratedMeal: UnratedMeal) {
        val key = ratedMeal.imageCacheKey
        val cachedUrl = prefs.getString("$KEY_URL_CACHE_PREFIX$key", null)
        val remainingCached = getCachedUnratedMeals()?.filterNot {
            it.tab == ratedMeal.tab && it.rowNumber == ratedMeal.rowNumber && it.meal == ratedMeal.meal
        }
        val editor = prefs.edit()
            .remove(KEY_LOCALLY_COMPLETED_MEALS)
            .remove("$KEY_URL_CACHE_PREFIX$key")
        if (remainingCached == null) {
            editor.remove(KEY_CACHED_MEALS_JSON)
        }
        editor.apply()

        if (remainingCached != null) {
            saveCachedUnratedMeals(remainingCached)
        }

        evictUrlFromCoilCache(cachedUrl)
        evictUrlFromCoilCache(ratedMeal.imageUrl)
    }

    fun pruneStaleImageCaches(activeUnratedMeals: List<UnratedMeal>) {
        val activeKeys = activeUnratedMeals.map { it.imageCacheKey }.toSet()

        runCatching {
            val allPrefs = prefs.all
            val stalePrefKeys = mutableListOf<String>()
            val urlsToEvict = mutableListOf<String>()
            for ((prefKey, value) in allPrefs) {
                if (prefKey.startsWith(KEY_URL_CACHE_PREFIX)) {
                    val mealKey = prefKey.removePrefix(KEY_URL_CACHE_PREFIX)
                    if (mealKey !in activeKeys) {
                        stalePrefKeys.add(prefKey)
                        (value as? String)?.takeIf { it.isNotBlank() }?.let { urlsToEvict.add(it) }
                    }
                }
            }
            if (stalePrefKeys.isNotEmpty()) {
                val editor = prefs.edit()
                stalePrefKeys.forEach { editor.remove(it) }
                editor.apply()
            }
            urlsToEvict.forEach { evictUrlFromCoilCache(it) }
        }
    }

    @OptIn(ExperimentalCoilApi::class)
    private fun evictUrlFromCoilCache(url: String?) {
        if (url.isNullOrBlank()) return
        runCatching {
            val loader = context.imageLoader
            loader.memoryCache?.remove(MemoryCache.Key(url))
            loader.diskCache?.remove(url)
        }
    }

    internal fun isYellowPicnicProductImageUrl(url: String?): Boolean {
        if (url.isNullOrBlank()) return false
        val trimmed = url.trim()
        if (!trimmed.startsWith("http", ignoreCase = true)) return false
        if (trimmed.contains("yellowpicnic.com/wp-content/uploads/", ignoreCase = true)) {
            return true
        }
        return Regex("""\.(?:jpe?g|png|webp|gif|avif)(?:[?#]|$)""", RegexOption.IGNORE_CASE)
            .containsMatchIn(trimmed)
    }

    internal fun isValidHelloFreshMealImageUrl(url: String?): Boolean {
        if (url.isNullOrBlank()) return false
        val trimmed = url.trim()
        if (!trimmed.startsWith("http", ignoreCase = true)) return false
        val lower = trimmed.lowercase(Locale.US)
        if (lower.contains("hellofresh-logo") ||
            lower.contains("hellofresh_box_") ||
            lower.contains("/cms/raf/") ||
            lower.contains("/cms/seo/campaign/")
        ) {
            return false
        }
        return true
    }

    fun getImmediateCachedImageState(meal: UnratedMeal): MealImageState? {
        if (meal.isYellowPicnic && isYellowPicnicProductImageUrl(meal.imageUrl)) {
            val directUrl = meal.imageUrl!!.trim()
            prefs.edit().putString("$KEY_URL_CACHE_PREFIX${meal.imageCacheKey}", directUrl).apply()
            return MealImageState.OnlineImage(directUrl)
        }
        if (meal.isHelloFresh && isValidHelloFreshMealImageUrl(meal.imageUrl)) {
            val directUrl = meal.imageUrl!!.trim()
            prefs.edit().putString("$KEY_URL_CACHE_PREFIX${meal.imageCacheKey}", directUrl).apply()
            return MealImageState.OnlineImage(directUrl)
        }
        val key = meal.imageCacheKey
        val cachedUrl = prefs.getString("$KEY_URL_CACHE_PREFIX$key", null)
        if (!cachedUrl.isNullOrBlank() && cachedUrl.startsWith("http") &&
            (!meal.isHelloFresh || isValidHelloFreshMealImageUrl(cachedUrl))
        ) {
            return MealImageState.OnlineImage(cachedUrl)
        }
        if (!meal.isHelloFresh && !meal.imageUrl.isNullOrBlank() && meal.imageUrl.startsWith("http")) {
            return MealImageState.OnlineImage(meal.imageUrl)
        }
        return null
    }

    fun clearHistoryCache() {
        runCatching {
            File(context.cacheDir, HISTORY_CACHE_FILE_NAME).delete()
        }
    }

    fun getCachedHistoryCatalog(): HistoryCatalog? {
        return runCatching {
            val file = File(context.cacheDir, HISTORY_CACHE_FILE_NAME)
            if (!file.exists()) return null
            parseHistoryResponse(file.readText(), saveRaters = false)
        }.getOrNull()
    }

    suspend fun fetchMealHistory(
        webAppUrl: String,
        forceRefresh: Boolean = false
    ): HistoryCatalog = withContext(Dispatchers.IO) {
        val baseUrl = webAppUrl.trim()
        val separator = if (baseUrl.contains("?")) "&" else "?"
        val refreshParam = if (forceRefresh) "&refresh=1" else ""
        val requestUrl = "${baseUrl}${separator}view=history${refreshParam}&_ts=${System.currentTimeMillis()}"

        val request = Request.Builder()
            .url(requestUrl)
            .header("Accept", "application/json")
            .header("Cache-Control", "no-cache, no-store, must-revalidate")
            .header("Pragma", "no-cache")
            .get()
            .build()

        val bodyString = httpClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                throw IOException("Server returned HTTP ${response.code}: ${response.message}")
            }
            response.body?.string()
                ?: throw IOException("Empty response from Google Sheet Web App.")
        }

        val catalog = parseHistoryResponse(bodyString, saveRaters = true)
        runCatching {
            File(context.cacheDir, HISTORY_CACHE_FILE_NAME).writeText(bodyString)
        }
        catalog
    }

    internal fun parseHistoryResponse(
        jsonString: String,
        saveRaters: Boolean
    ): HistoryCatalog {
        val trimmedBody = jsonString.trim()
        if (trimmedBody.startsWith("<!DOCTYPE", ignoreCase = true) || trimmedBody.startsWith("<html", ignoreCase = true)) {
            throw IOException("Apps Script returned an HTML error page instead of JSON.")
        }
        val root = JSONObject(trimmedBody)
        if (root.has("error") && !root.isNull("error")) {
            val err = root.optString("error")
            if (err.isNotBlank()) throw IOException(err)
        }
        if (!root.has("entries")) {
            throw IOException(
                "History endpoint is not active on your deployed Apps Script yet. Redeploy Rating App.js to enable Meal History."
            )
        }

        val topRater1 = extractOptionalJsonString(root, "rater1Name")
        val topRater2 = extractOptionalJsonString(root, "rater2Name")
        if (saveRaters) {
            saveRaterNames(topRater1, topRater2)
        }

        val entriesArray = root.optJSONArray("entries")
        val entries = mutableListOf<HistoryMealEntry>()
        if (entriesArray != null) {
            for (i in 0 until entriesArray.length()) {
                val item = entriesArray.optJSONObject(i) ?: continue
                val mealName = item.optString("meal", "").trim()
                if (mealName.isBlank()) continue
                val tab = item.optString("tab", "HelloFresh").trim().ifBlank { "HelloFresh" }
                val isYellowPicnic = tab.replace(" ", "").equals("YellowPicnic", ignoreCase = true)
                val rawRecipeUrl = extractOptionalJsonString(item, "recipeUrl")
                val rawImageUrl = extractOptionalJsonString(item, "imageUrl")
                val imageUrl = if (isYellowPicnic) {
                    rawImageUrl?.takeIf { isYellowPicnicProductImageUrl(it) }
                        ?: rawRecipeUrl?.takeIf { isYellowPicnicProductImageUrl(it) }
                } else {
                    rawImageUrl?.takeIf { isValidHelloFreshMealImageUrl(it) }
                }
                val recipeUrl = rawRecipeUrl?.takeUnless { isYellowPicnic && isYellowPicnicProductImageUrl(it) }

                val datesJson = item.optJSONArray("allDates")
                val allDates = buildList {
                    if (datesJson != null) {
                        for (d in 0 until datesJson.length()) {
                            val dateVal = datesJson.optString(d, "").trim()
                            if (dateVal.isNotEmpty()) add(dateVal)
                        }
                    }
                }

                entries.add(
                    HistoryMealEntry(
                        id = item.optString("id", "h_${i}_${mealName.hashCode()}"),
                        tab = tab,
                        meal = mealName,
                        date = item.optString("date", "").trim(),
                        dateSortKey = item.optInt("dateSortKey", 0),
                        rater1 = item.optString("rater1", "").trim(),
                        rater2 = item.optString("rater2", "").trim(),
                        average = item.optString("average", "").trim(),
                        notes = item.optString("notes", "").trim(),
                        count = item.optInt("count", 1).coerceAtLeast(1),
                        allDates = allDates,
                        recipeUrl = recipeUrl,
                        imageUrl = imageUrl,
                        rater1Name = extractOptionalJsonString(item, "rater1Name") ?: topRater1,
                        rater2Name = extractOptionalJsonString(item, "rater2Name") ?: topRater2
                    )
                )
            }
        }

        val totalMeals = root.optInt("totalMeals", entries.size)
        val uniqueRecipes = root.optInt("uniqueRecipes", entries.size)
        return HistoryCatalog(
            entries = entries,
            totalMeals = totalMeals,
            uniqueRecipes = uniqueRecipes
        )
    }

    suspend fun fetchUnratedMeals(webAppUrl: String): List<UnratedMeal> =
        withContext(Dispatchers.IO) {
            val fetchStartGen = mutationGeneration.get()
            val baseUrl = webAppUrl.trim()
            val separator = if (baseUrl.contains("?")) "&" else "?"
            val requestUrl = "${baseUrl}${separator}_ts=${System.currentTimeMillis()}"

            val request = Request.Builder()
                .url(requestUrl)
                .header("Accept", "application/json")
                .header("Cache-Control", "no-cache, no-store, must-revalidate")
                .header("Pragma", "no-cache")
                .get()
                .build()

            val appsScriptMeals = httpClient.newCall(request).execute().use { response ->
                if (!response.isSuccessful) {
                    throw IOException("Server returned HTTP ${response.code}: ${response.message}")
                }
                val bodyString = response.body?.string()
                    ?: throw IOException("Empty response from Google Sheet Web App.")

                parseMealsResponse(bodyString)
            }

            // Google Sheet is the single source of truth; clear any legacy local blocklist
            clearLocallyCompletedMeals()

            val sheetUrl = getSavedGoogleSheetUrl()
            val spreadsheetId = extractSpreadsheetId(sheetUrl)
                ?: extractSpreadsheetId(baseUrl)

            val finalMeals = if (!spreadsheetId.isNullOrBlank()) {
                filterMealsUsingDirectSheetColumnE(spreadsheetId, appsScriptMeals)
            } else {
                appsScriptMeals
            }

            val visibleMeals = excludePendingMeals(finalMeals)
            if (mutationGeneration.get() == fetchStartGen) {
                saveCachedUnratedMeals(visibleMeals)
            }
            visibleMeals
        }

    internal fun extractSpreadsheetId(urlOrId: String): String? {
        val trimmed = urlOrId.trim()
        if (trimmed.isBlank()) return null
        val match = Regex("""/spreadsheets/d/([a-zA-Z0-9-_]+)""").find(trimmed)
        if (match != null) {
            return match.groupValues[1]
        }
        if (!trimmed.startsWith("http") && trimmed.length in 25..64 &&
            trimmed.all { it.isLetterOrDigit() || it == '-' || it == '_' }
        ) {
            return trimmed
        }
        return null
    }

    private fun filterMealsUsingDirectSheetColumnE(
        spreadsheetId: String,
        candidates: List<UnratedMeal>
    ): List<UnratedMeal> {
        if (candidates.isEmpty()) return candidates
        val tabs = candidates.map { it.tab }.distinct()
        val gidByTab = fetchSheetTabGids(spreadsheetId)

        val csvRowsByTab = mutableMapOf<String, List<List<String>>>()
        for (tab in tabs) {
            val normTab = tab.replace(" ", "").lowercase(Locale.US)
            val gid = gidByTab[normTab]
            val csvText = fetchTabCsv(spreadsheetId, tab, gid)
            if (!csvText.isNullOrBlank()) {
                val parsedRows = parseCsv(csvText)
                csvRowsByTab[normTab] = parsedRows
                val headerRow = parsedRows.firstOrNull()
                if (headerRow != null) {
                    val colC = headerRow.getOrNull(2)?.trim()?.takeIf { it.isNotBlank() }
                    val colD = headerRow.getOrNull(3)?.trim()?.takeIf { it.isNotBlank() }
                    saveRaterNames(colC, colD)
                }
            }
        }

        if (csvRowsByTab.isEmpty()) return candidates

        return candidates.mapNotNull { meal ->
            val normTab = meal.tab.replace(" ", "").lowercase(Locale.US)
            val rows = csvRowsByTab[normTab] ?: return@mapNotNull meal
            if (isMealCompletedInCsvRows(rows, meal.rowNumber, meal.meal)) {
                null
            } else {
                val headerRow = rows.firstOrNull()
                val csvRater1 = headerRow?.getOrNull(2)?.trim()?.takeIf { it.isNotBlank() }
                val csvRater2 = headerRow?.getOrNull(3)?.trim()?.takeIf { it.isNotBlank() }
                if (meal.rater1Name.isNullOrBlank() && csvRater1 != null ||
                    meal.rater2Name.isNullOrBlank() && csvRater2 != null
                ) {
                    meal.copy(
                        rater1Name = meal.rater1Name ?: csvRater1,
                        rater2Name = meal.rater2Name ?: csvRater2
                    )
                } else {
                    meal
                }
            }
        }
    }

    internal fun isMealCompletedInCsvRows(
        rows: List<List<String>>,
        rowNumber: Int,
        mealName: String
    ): Boolean {
        val targetMealNorm = mealName.trim().lowercase(Locale.US).replace(Regex("\\s+"), " ")

        val exactRow = rows.getOrNull(rowNumber - 1)
        if (exactRow != null) {
            val rowMeal = exactRow.getOrNull(1)?.trim().orEmpty()
                .lowercase(Locale.US).replace(Regex("\\s+"), " ")
            if (rowMeal.isNotEmpty() && targetMealNorm.isNotEmpty() &&
                (rowMeal == targetMealNorm || rowMeal.contains(targetMealNorm) || targetMealNorm.contains(rowMeal))
            ) {
                return isCsvRowRatedOrHasAverage(exactRow)
            }
        }

        val matchingRows = rows.filter { row ->
            val colB = row.getOrNull(1)?.trim().orEmpty()
                .lowercase(Locale.US).replace(Regex("\\s+"), " ")
            colB.isNotEmpty() && colB != "meal" && colB == targetMealNorm
        }

        if (matchingRows.isNotEmpty()) {
            return matchingRows.first().let { isCsvRowRatedOrHasAverage(it) }
        }

        return false
    }

    internal fun isCsvRowRatedOrHasAverage(row: List<String>): Boolean {
        val colCRater1 = row.getOrNull(2)?.trim().orEmpty()
        val colDRater2 = row.getOrNull(3)?.trim().orEmpty()
        val colEAverage = row.getOrNull(4)?.trim().orEmpty()

        if (hasAnyCellContent(colEAverage)) return true
        if (hasAnyCellContent(colCRater1)) return true
        if (hasAnyCellContent(colDRater2)) return true
        return false
    }

    private fun fetchSheetTabGids(spreadsheetId: String): Map<String, String> {
        return runCatching {
            val url = "https://docs.google.com/spreadsheets/d/$spreadsheetId/htmlview"
            val req = Request.Builder().url(url).get().build()
            httpClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return emptyMap()
                val html = resp.body?.string() ?: return emptyMap()
                val result = mutableMapOf<String, String>()
                val regex1 = Regex("""name\s*:\s*["']([^"']+)["'][^}]{0,200}?gid\s*:\s*["']?(\d+)["']?""")
                regex1.findAll(html).forEach { m ->
                    val name = m.groupValues[1].replace(" ", "").lowercase(Locale.US)
                    val gid = m.groupValues[2]
                    result[name] = gid
                }
                result
            }
        }.getOrDefault(emptyMap())
    }

    private fun fetchTabCsv(spreadsheetId: String, tabName: String, gid: String?): String? {
        if (!gid.isNullOrBlank()) {
            val exportUrl =
                "https://docs.google.com/spreadsheets/d/$spreadsheetId/export?format=csv&gid=$gid&_ts=${System.currentTimeMillis()}"
            val csv = runCatching {
                val req = Request.Builder().url(exportUrl).get().build()
                httpClient.newCall(req).execute().use { resp ->
                    if (resp.isSuccessful) resp.body?.string() else null
                }
            }.getOrNull()
            if (!csv.isNullOrBlank() && !csv.trimStart().startsWith("<!DOCTYPE", ignoreCase = true)) {
                return csv
            }
        }

        val encodedSheet = URLEncoder.encode(tabName, "UTF-8")
        val gvizUrl =
            "https://docs.google.com/spreadsheets/d/$spreadsheetId/gviz/tq?tqx=out:csv&sheet=$encodedSheet&_ts=${System.currentTimeMillis()}"
        return runCatching {
            val req = Request.Builder().url(gvizUrl).get().build()
            httpClient.newCall(req).execute().use { resp ->
                if (resp.isSuccessful) resp.body?.string() else null
            }
        }.getOrNull()?.takeIf { !it.trimStart().startsWith("<!DOCTYPE", ignoreCase = true) }
    }

    internal fun parseCsv(csvText: String): List<List<String>> {
        val rows = mutableListOf<List<String>>()
        var currentRow = mutableListOf<String>()
        val currentField = StringBuilder()
        var inQuotes = false
        var i = 0
        val len = csvText.length

        while (i < len) {
            val ch = csvText[i]
            if (inQuotes) {
                if (ch == '"') {
                    if (i + 1 < len && csvText[i + 1] == '"') {
                        currentField.append('"')
                        i += 2
                        continue
                    } else {
                        inQuotes = false
                    }
                } else {
                    currentField.append(ch)
                }
            } else {
                when (ch) {
                    '"' -> inQuotes = true
                    ',' -> {
                        currentRow.add(currentField.toString())
                        currentField.setLength(0)
                    }
                    '\r' -> {
                        if (i + 1 < len && csvText[i + 1] == '\n') {
                            i++
                        }
                        currentRow.add(currentField.toString())
                        currentField.setLength(0)
                        rows.add(currentRow)
                        currentRow = mutableListOf()
                    }
                    '\n' -> {
                        currentRow.add(currentField.toString())
                        currentField.setLength(0)
                        rows.add(currentRow)
                        currentRow = mutableListOf()
                    }
                    else -> currentField.append(ch)
                }
            }
            i++
        }
        if (currentField.isNotEmpty() || currentRow.isNotEmpty()) {
            currentRow.add(currentField.toString())
            rows.add(currentRow)
        }
        return rows
    }

    internal fun parseMealsResponse(jsonString: String): List<UnratedMeal> {
        val trimmedBody = jsonString.trim()
        if (trimmedBody.startsWith("<!DOCTYPE", ignoreCase = true) || trimmedBody.startsWith("<html", ignoreCase = true)) {
            val scriptErr = Regex("""(?:Script function not found:[^<]+|Exception:[^<]+|ReferenceError:[^<]+|SyntaxError:[^<]+|TypeError:[^<]+)""", RegexOption.IGNORE_CASE)
                .find(trimmedBody)?.value?.trim()
            val detail = scriptErr ?: if (trimmedBody.contains("accounts.google.com") || trimmedBody.contains("Sign in")) {
                "Apps Script deployment requires 'Who has access: Anyone'."
            } else {
                "Apps Script returned an HTML error page instead of JSON. Make sure the full Code.gs (including doGet) is pasted and deployed."
            }
            throw IOException(detail)
        }
        val root = JSONObject(trimmedBody)
        if (root.has("error") && !root.isNull("error")) {
            val err = root.optString("error")
            if (err.isNotBlank()) {
                throw IOException(err)
            }
        }

        val topRater1 = extractOptionalJsonString(root, "rater1Name")
            ?: root.optJSONArray("raters")?.optString(0)?.trim()?.takeIf { it.isNotBlank() && !it.equals("null", ignoreCase = true) }
        val topRater2 = extractOptionalJsonString(root, "rater2Name")
            ?: root.optJSONArray("raters")?.optString(1)?.trim()?.takeIf { it.isNotBlank() && !it.equals("null", ignoreCase = true) }
        var resolvedTopRater1 = topRater1
        var resolvedTopRater2 = topRater2

        val mealsArray = root.optJSONArray("meals") ?: run {
            saveRaterNames(resolvedTopRater1, resolvedTopRater2)
            return emptyList()
        }
        val result = mutableListOf<UnratedMeal>()
        var sawColumnEField = false

        for (i in 0 until mealsArray.length()) {
            val item = mealsArray.optJSONObject(i) ?: continue
            val mealName = item.optString("meal", "").trim()
            if (mealName.isBlank()) continue

            if (jsonItemContainsColumnEKey(item)) {
                sawColumnEField = true
            }

            if (isMealCompletedInJsonItem(item)) {
                continue
            }

            val tab = item.optString("tab", "HelloFresh").trim().ifBlank { "HelloFresh" }
            val isYellowPicnic = tab.replace(" ", "").equals("YellowPicnic", ignoreCase = true)
            val rowNumber = item.optInt("rowNumber", i + 2)
            val rawRecipeUrl = extractOptionalJsonString(item, "recipeUrl")
            val rawImageUrl = extractOptionalJsonString(item, "imageUrl")
            val deliveryWeek = extractOptionalJsonString(item, "deliveryWeek")
            val itemRater1 = extractOptionalJsonString(item, "rater1Name") ?: topRater1
            val itemRater2 = extractOptionalJsonString(item, "rater2Name") ?: topRater2
            if (resolvedTopRater1 == null && itemRater1 != null) resolvedTopRater1 = itemRater1
            if (resolvedTopRater2 == null && itemRater2 != null) resolvedTopRater2 = itemRater2

            val imageUrl = if (isYellowPicnic) {
                rawImageUrl?.takeIf { isYellowPicnicProductImageUrl(it) }
                    ?: rawRecipeUrl?.takeIf { isYellowPicnicProductImageUrl(it) }
            } else {
                rawImageUrl
            }
            val recipeUrl = rawRecipeUrl?.takeUnless { isYellowPicnic && isYellowPicnicProductImageUrl(it) }

            result.add(
                UnratedMeal(
                    tab = tab,
                    rowNumber = rowNumber,
                    meal = mealName,
                    recipeUrl = recipeUrl,
                    imageUrl = imageUrl,
                    deliveryWeek = deliveryWeek,
                    rater1Name = itemRater1,
                    rater2Name = itemRater2
                )
            )
        }

        saveRaterNames(resolvedTopRater1, resolvedTopRater2)
        lastAppsScriptIncludedColumnE = sawColumnEField
        return result
    }

    private fun extractOptionalJsonString(obj: JSONObject, key: String): String? {
        if (!obj.has(key) || obj.isNull(key)) return null
        return obj.optString(key, "").trim()
            .takeIf { it.isNotBlank() && !it.equals("null", ignoreCase = true) }
    }

    private fun jsonItemContainsColumnEKey(item: JSONObject): Boolean {
        val keys = item.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            val norm = k.trim().lowercase(Locale.US).replace(" ", "")
            if (norm in AVERAGE_KEYS || norm == "row" || norm == "values" || norm == "cells") {
                return true
            }
        }
        return false
    }

    internal fun isMealCompletedInJsonItem(item: JSONObject): Boolean {
        val keys = item.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            if (item.isNull(key)) continue
            val normKey = key.trim().lowercase(Locale.US).replace(" ", "")

            if (normKey in AVERAGE_KEYS || normKey in RATING_KEYS) {
                val rawVal = item.opt(key)?.toString()?.trim().orEmpty()
                if (hasAnyCellContent(rawVal)) {
                    return true
                }
            }

            if (normKey == "row" || normKey == "values" || normKey == "cells") {
                val arr = item.optJSONArray(key)
                if (arr != null) {
                    for (colIdx in listOf(2, 3, 4)) {
                        if (colIdx < arr.length() && !arr.isNull(colIdx)) {
                            val cellStr = arr.opt(colIdx)?.toString()?.trim().orEmpty()
                            if (hasAnyCellContent(cellStr)) {
                                return true
                            }
                        }
                    }
                }
            }
        }
        return false
    }

    private fun hasAnyCellContent(raw: String): Boolean {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return false
        if (trimmed.equals("null", ignoreCase = true)) return false
        if (trimmed.equals("undefined", ignoreCase = true)) return false
        return true
    }

    suspend fun submitRating(webAppUrl: String, ratingRequest: RateMealRequest) =
        withContext(Dispatchers.IO) {
            val rater1Int = ratingRequest.rater1.trim().toIntOrNull()
            val rater2Int = ratingRequest.rater2.trim().toIntOrNull()

            val rater1Value: Any = rater1Int ?: ratingRequest.rater1.trim().ifBlank { "-" }
            val rater2Value: Any = rater2Int ?: ratingRequest.rater2.trim().ifBlank { "-" }
            val reservedKeys = setOf("tab", "rownumber", "meal", "date", "rater1", "rater2", "notes")

            val payload = JSONObject().apply {
                put("tab", ratingRequest.tab)
                put("rowNumber", ratingRequest.rowNumber)
                put("meal", ratingRequest.meal)
                put("date", ratingRequest.date)
                put("rater1", rater1Value)
                put("rater2", rater2Value)

                val rater1Alias = ratingRequest.rater1Name.trim().lowercase(Locale.US).replace(Regex("[^a-z0-9]"), "")
                val rater2Alias = ratingRequest.rater2Name.trim().lowercase(Locale.US).replace(Regex("[^a-z0-9]"), "")
                if (rater1Alias.isNotEmpty() && rater1Alias !in reservedKeys) {
                    put(rater1Alias, rater1Value)
                }
                if (rater2Alias.isNotEmpty() && rater2Alias !in reservedKeys && rater2Alias != rater1Alias) {
                    put(rater2Alias, rater2Value)
                }

                val trimmedNotes = ratingRequest.notes.trim()
                if (trimmedNotes.isNotEmpty()) {
                    put("notes", trimmedNotes)
                }
            }

            val mediaType = "application/json; charset=utf-8".toMediaType()
            val requestBody = payload.toString().toRequestBody(mediaType)

            val postReq = Request.Builder()
                .url(webAppUrl.trim())
                .post(requestBody)
                .build()

            postNoRedirectClient.newCall(postReq).execute().use { initialResponse ->
                if (initialResponse.code in 300..399) {
                    val redirectUrl = initialResponse.header("Location")
                    if (!redirectUrl.isNullOrBlank()) {
                        val getRedirectReq = Request.Builder()
                            .url(redirectUrl)
                            .get()
                            .build()
                        httpClient.newCall(getRedirectReq).execute().use { redirectedResponse ->
                            validatePostResponse(
                                redirectedResponse.code,
                                redirectedResponse.isSuccessful,
                                redirectedResponse.body?.string()
                            )
                        }
                        return@withContext
                    }
                }
                validatePostResponse(
                    initialResponse.code,
                    initialResponse.isSuccessful,
                    initialResponse.body?.string()
                )
            }
        }

    private fun validatePostResponse(code: Int, isSuccessful: Boolean, body: String?) {
        if (!isSuccessful && code !in 200..399) {
            throw IOException("Failed to save rating (HTTP $code).")
        }
        if (!body.isNullOrBlank() && body.trim().startsWith("{")) {
            val json = runCatching { JSONObject(body) }.getOrNull()
            if (json != null) {
                val status = json.optString("status", "")
                val error = json.optString("error", "")
                if (status.equals("error", ignoreCase = true) || error.isNotBlank()) {
                    throw IOException(error.ifBlank { "Apps Script returned an error while saving." })
                }
            }
        }
    }

    suspend fun resolveHelloFreshImage(meal: UnratedMeal): MealImageState =
        withContext(Dispatchers.IO) {
            if (isValidHelloFreshMealImageUrl(meal.imageUrl)) {
                val validUrl = meal.imageUrl!!.trim()
                prefs.edit().putString("$KEY_URL_CACHE_PREFIX${meal.imageCacheKey}", validUrl).apply()
                return@withContext MealImageState.OnlineImage(validUrl)
            }

            val cachedUrl = prefs.getString("$KEY_URL_CACHE_PREFIX${meal.imageCacheKey}", null)
            if (isValidHelloFreshMealImageUrl(cachedUrl)) {
                return@withContext MealImageState.OnlineImage(cachedUrl!!.trim())
            }

            if (!meal.recipeUrl.isNullOrBlank() && meal.recipeUrl.startsWith("http")) {
                val ogImage = fetchOpenGraphImage(meal.recipeUrl)
                if (isValidHelloFreshMealImageUrl(ogImage)) {
                    val validOg = ogImage!!.trim()
                    prefs.edit().putString("$KEY_URL_CACHE_PREFIX${meal.imageCacheKey}", validOg).apply()
                    return@withContext MealImageState.OnlineImage(validOg)
                }
            }

            MealImageState.GenericPlated
        }

    private fun fetchOpenGraphImage(url: String): String? {
        return runCatching {
            val req = Request.Builder()
                .url(url)
                .header(
                    "User-Agent",
                    "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
                )
                .get()
                .build()

            httpClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return null
                // Reject redirects to a completely different HelloFresh recipe ID
                val expectedId = Regex("""-([a-f0-9]{24})(?:[/?#]|$)""", RegexOption.IGNORE_CASE)
                    .find(url)?.groupValues?.getOrNull(1)
                val finalUrl = resp.request.url.toString()
                val finalId = Regex("""-([a-f0-9]{24})(?:[/?#]|$)""", RegexOption.IGNORE_CASE)
                    .find(finalUrl)?.groupValues?.getOrNull(1)
                if (expectedId != null && finalId != null && !expectedId.equals(finalId, ignoreCase = true)) {
                    return null
                }

                val html = resp.body?.string() ?: return null
                val ogRegex = Regex(
                    """<meta[^>]+(?:property|name)=["'](?:og:image|twitter:image)["'][^>]+content=["']([^"']+)["']""",
                    RegexOption.IGNORE_CASE
                )
                val reverseOgRegex = Regex(
                    """<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:image|twitter:image)["']""",
                    RegexOption.IGNORE_CASE
                )
                val match = ogRegex.find(html)?.groupValues?.getOrNull(1)
                    ?: reverseOgRegex.find(html)?.groupValues?.getOrNull(1)
                match?.replace("&amp;", "&")?.takeIf { isValidHelloFreshMealImageUrl(it) }
            }
        }.getOrNull()
    }
}
